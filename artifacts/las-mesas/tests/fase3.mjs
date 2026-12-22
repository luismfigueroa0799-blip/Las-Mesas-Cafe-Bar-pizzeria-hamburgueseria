import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import {entrada,proteger} from '../api/_entrada.ts';
import {instanteCanario} from '../api/_hora-canaria.ts';
registerHooks({resolve(s,c,next){return next(s.startsWith('./_')?s.replace(/\.js$/,'.ts'):s,c)}});
const {limitar}=await import('../api/_limites.ts');
const {avisar,reintentar,cronAutorizado}=await import('../api/_avisos-reserva.ts');
Object.assign(process.env,{VERCEL_ENV:'preview',VERCEL:'1',N8N_WEBHOOK_SOLICITUD_RESERVA_URL:'https://demo.invalid/reservas',
  TELEGRAM_ALERT_BOT_TOKEN:'test-only',TELEGRAM_ALERT_CHAT_ID:'pruebas',CRON_SECRET:'solo-para-prueba-0000'});
delete process.env.RATE_LIMIT_SECRET;
const res=()=>({headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.code=n;return this},json(b){this.body=b},end(){}});
const r={codigo:'RES-123456ABCDEF',fecha:'2027-06-15',hora:'20:00',nombre:'PRIVADO',contacto:'privado@example.invalid',comentarios:'detalle privado',numeroPersonas:3};
test('F3.1 ICU, horario y mensaje de octubre',()=>{
  assert.equal(process.config.variables.icu_small,false);
  assert.equal(new Intl.DateTimeFormat('es',{month:'long',timeZone:'Atlantic/Canary'}).format(new Date('2027-01-15T12:00Z')),'enero');
  assert.equal(instanteCanario(r.fecha,r.hora).fechaHora,'2027-06-15T20:00:00+01:00');
  const oct=instanteCanario('2027-10-31','01:30');
  assert.equal(oct.fechaHora,'2027-10-31T01:30:00+00:00');assert.match(oct.avisoHorario,/segunda vez/);
  assert.equal(instanteCanario('2027-03-28','01:30'),null);
});
test('F3.2 CORS y preflight',()=>{
  for(const [origen,entorno,codigo] of [['https://lasmesasbarcafet.com','production',204],['https://otro.invalid','production',403],['http://localhost:5173','production',403],['http://localhost:5173','development',204],['null','production',403]]){
    process.env.VERCEL_ENV=entorno;process.env.NODE_ENV=entorno;
    const out=res();
    entrada({headers:{origin:origen,'access-control-request-method':'POST'},method:'OPTIONS'},out,'POST');
    assert.equal(out.code,codigo);
    assert.equal(out.headers['Access-Control-Allow-Origin'],codigo===204?origen:undefined);
  }
  process.env.VERCEL_ENV='preview';
  const out=res();
  assert.ok(entrada({method:'POST',headers:{host:'www.lasmesasbarcafet.com',origin:'https://www.lasmesasbarcafet.com'}},out,'POST'));
  assert.equal(out.headers['Access-Control-Allow-Origin'],undefined);
});
test('F3.3 NAT y ventanas por persona',async()=>{
  const req={headers:{'x-vercel-forwarded-for':'192.0.2.1'}};
  const out=res();
  for(let i=0;i<30;i++)assert.ok(await limitar(req,out,'reserva',i+'@example.invalid',1000));
  for(let i=0;i<4;i++)assert.ok(await limitar(req,out,'reserva','600 000 000',1000));
  assert.equal(await limitar(req,out,'reserva','600-000-000',1000),false);
  assert.equal(out.code,429);assert.equal(out.headers['Retry-After'],'599');
  assert.ok(await limitar(req,out,'reserva','600000000',601000));
  for(let i=0;i<8;i++)assert.ok(await limitar(req,out,'login',r.contacto,601000));
  assert.equal(await limitar(req,out,'login',r.contacto,601000),false);
  assert.ok(await limitar(req,out,'codigo',r.contacto,601000));
});
test('Antispam: alias de Gmail comparten cuota y se respetan otros proveedores',async()=>{
  for(const correo of ['prueba@gmail.com','PRUEBA+uno@gmail.com','pr.ueba@gmail.com','prueba@googlemail.com'])
    assert.ok(await limitar({},res(),'reserva',correo,601000));
  const out=res();
  assert.equal(await limitar({},out,'reserva','prueba+dos@gmail.com',601000),false);
  assert.equal(out.code,429);
  assert.equal(out.headers['Retry-After'],'599');
  assert.ok(await limitar({},res(),'reserva','prueba@otro.invalid',601000));
});
test('F3.4 contadores opacos y fallback local',async()=>{
  const args=[];
  const db={async query(sql,v){assert.match(sql,/on conflict/);args.push(v);return {rows:[{total:1}]}}};
  assert.ok(await limitar({socket:{remoteAddress:'192.0.2.2'}},res(),'login',r.contacto,602000,db));
  assert.equal(args.length,2);assert.doesNotMatch(JSON.stringify(args),/privado|192\.0\.2/);
  assert.ok(await limitar({},res(),'login','demo',602000,{query(){throw Error('SQL')}}));
});
test('F3.5 errores privados y plantilla sin valores',async t=>{
  const log=t.mock.method(console,'error',()=>{});
  for(const fallo of [true,false]){
    const out=res();
    await proteger({},out,'prueba',async()=>{
      if(fallo)throw Error('SQL_PRIVADO');
      out.status(503).json({error:'SQL_PRIVADO',stack:'PRIVADO'});
    });
    assert.ok(out.code>=500);assert.doesNotMatch(JSON.stringify(out.body),/PRIVADO|stack/);
  }
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map(x=>x.arguments)),/PRIVADO/);
  const env=readFileSync(new URL('../.env.example',import.meta.url),'utf8');
  assert.doesNotMatch(env,/^\w+=.+$/m);
});
test('F3.6 guardar el fallo, escalar una vez, reintentar sin insertar',async t=>{
  const envios=[],updates=[];
  const db={async query(sql,args){
    if(sql.includes('skip locked')){
      assert.match(sql,/aviso_proximo<=now/);assert.equal(args[0],r.codigo);
      return {rows:[{...r,numero_personas:3,aviso_version:1,aviso_intentos:1,aviso_escalado:true}]};
    }
    assert.match(sql,/update public.solicitudes_reserva/); updates.push(args);return {rows:[]};
  }};
  t.mock.method(globalThis,'fetch',async(url,opt)=>{
    envios.push([url,JSON.parse(opt.body)]);
    return Response.json({ok:true,alertaEnviada:envios.length>1});
  });
  assert.equal(await avisar(db,r),false);
  assert.deepEqual(updates[0],[r.codigo,false,true,60,0]);
  assert.match(envios[1][0],/api.telegram.org/);assert.equal(envios[1][1].chat_id,'pruebas');
  assert.doesNotMatch(JSON.stringify(envios[1][1]),/privado/i);
  assert.equal(await reintentar(db,r.codigo),1);
  assert.deepEqual(updates[1],[r.codigo,true,true,null,1]);
  assert.equal(envios.length,3);assert.equal(envios[2][1].fechaHora,'2027-06-15T20:00:00+01:00');
});
test('F3.7 límite de intentos y tarea autenticada',async t=>{
  assert.equal(cronAutorizado({}),false);
  assert.equal(cronAutorizado({headers:{authorization:'Bearer '+process.env.CRON_SECRET}}),true);
  t.mock.method(globalThis,'fetch',async()=>Response.json({ok:false}));
  const tiempos=[];
  for(let i=0;i<5;i++)await avisar({async query(_,args){tiempos.push(args[3])}},r,i,true,i);
  assert.deepEqual(tiempos,[60,300,900,3600,null]);
});
test('F3.8 propuesta de firewall y configuración de la cola',()=>{
  const reglas=JSON.parse(readFileSync(new URL('../docs/Firewall-Fase-3.json',import.meta.url),'utf8'));
  const soloReservas=JSON.parse(readFileSync(new URL('../docs/Firewall-Reservas.json',import.meta.url),'utf8'));
  assert.deepEqual(soloReservas,{...reglas[1],name:'Rate limit /api/solicitud-celebracion POST'});
  assert.deepEqual(reglas.map(r=>r.conditionGroup[0].conditions[0].value),['/api/admin-login','/api/solicitud-celebracion']);
  for(const regla of reglas){
    assert.equal(regla.conditionGroup[0].conditions[1].value,'POST');
    assert.equal(regla.action.mitigate.rateLimit.window,600);
    assert.equal(regla.action.mitigate.rateLimit.limit,regla===reglas[0]?90:180);
  }
  const v=JSON.parse(readFileSync(new URL('../vercel.json',import.meta.url),'utf8'));
  assert.deepEqual(v.functions['api/webhook.ts'].experimentalTriggers,[{type:'queue/v2beta',topic:'cobros-mesa'}]);
  const emisor=readFileSync(new URL('../api/_avisos-reserva.ts',import.meta.url),'utf8');
  assert.ok(emisor.includes("send('cobros-mesa',{tipo:'reserva',codigo:r.codigo}"));
  assert.equal(v.crons[0].path,'/api/solicitud-celebracion');
});
test('F3.9 diagnóstico restringido sin llamar a servicios',async()=>{
  const {default:diagnostico}=await import('../api/diagnostico.ts');
  const out=res();
  await diagnostico({method:'GET',headers:{},query:{vista:'runtime'}},out);
  assert.equal(out.code,403);assert.deepEqual(Object.keys(out.body),['error']);
});
test('F3.10 pico de cien contactos bajo la misma NAT y margen hasta 150',async()=>{
  const req={headers:{'x-vercel-forwarded-for':'192.0.2.120'}};
  const enviar=async i=>{const out=res();const ok=await limitar(req,out,'reserva','pico'+i+'@example.invalid',1801000);return {ok,out}};
  const pico=await Promise.all(Array.from({length:100},(_,i)=>enviar(i)));
  assert.equal(pico.filter(x=>x.ok).length,100);
  for(let i=100;i<150;i++)assert.ok((await enviar(i)).ok);
  const x=await enviar(150);
  assert.equal(x.out.code,429);assert.equal(x.out.headers['Retry-After'],'599');
});
test('F3.11 secretos sintéticos ausentes de entradas SQL, logs y respuestas',async t=>{
  const marca='MARCA_SINTETICA_NO_PUBLICAR_76543210';
  process.env.RATE_LIMIT_SECRET=marca+'a';process.env.CRON_SECRET=marca+'b';
  const eventos=[];
  for(const nivel of ['warn','log','error','info'])t.mock.method(console,nivel,(...args)=>eventos.push(args));
  const db={async query(sql,args){eventos.push(args);return {rows:[{total:1}]}}};
  const {default:api}=await import('../api/solicitud-celebracion.ts');
  try{
    await limitar({},res(),'reserva',r.contacto,5000,db);
    await limitar({},res(),'reserva',r.contacto,5000,{async query(){throw Error(marca)}});
    const out=res();await api({method:'GET',headers:{authorization:'Bearer '+marca}},out);
    assert.equal(out.code,401);
    assert.equal(cronAutorizado({headers:{authorization:'Bearer '+marca+'b'}}),true);
    assert.equal(JSON.stringify([eventos,out]).includes(marca),false);
  } finally {delete process.env.RATE_LIMIT_SECRET;delete process.env.CRON_SECRET;}
});
test('F3.12 reintentos con una única clave de idempotencia',async t=>{
  const claves=[];
  t.mock.method(globalThis,'fetch',async(_,opt)=>{
    claves.push([opt.headers['Idempotency-Key'],JSON.parse(opt.body).idempotency_key]);
    return Response.json({ok:true,alertaEnviada:true});
  });
  const db={async query(){return {rows:[]}}};
  await avisar(db,r,0,false,0);await avisar(db,r,1,true,1);
  assert.deepEqual(claves,[[r.codigo,r.codigo],[r.codigo,r.codigo]]);
});
