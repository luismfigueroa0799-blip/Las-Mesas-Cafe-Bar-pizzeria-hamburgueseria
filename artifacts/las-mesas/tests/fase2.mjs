delete process.env.RATE_LIMIT_SECRET;
delete process.env.TURNSTILE_SECRET_KEY;
delete process.env.VITE_TURNSTILE_SITE_KEY;
delete process.env.TELEGRAM_ALERT_BOT_TOKEN;
process.env.VERCEL_ENV='preview';
import {test,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import {entrada} from '../api/_entrada.ts';
process.env.DATABASE_URL='postgres://demo.invalid/db';
process.env.N8N_WEBHOOK_SOLICITUD_RESERVA_URL='https://demo.invalid/reserva';
process.env.N8N_WEBHOOK_SOLICITUD_CELEBRACION='https://demo.invalid/evento';
let inserts, calls, status, result, queries;
beforeEach(()=>{reserva.contacto='demo'+(++secuencia)+'@example.invalid';inserts=[]; calls=0; status=200; result={ok:true,alertaEnviada:true};queries=0});
globalThis.PoolDemo=class {
  async query(sql,args){
    queries++;
    if(sql.includes('insert into public.solicitudes_reserva')) inserts.push({sql,args});
    return {rows:[]};
  }
};
registerHooks({resolve(s,c,next){
  if(s==='pg') return {shortCircuit:true,url:'data:text/javascript,export const Pool=globalThis.PoolDemo'};
  return next((s.startsWith('./_') || s.startsWith('../_'))?s.replace(/\.js$/,'.ts'):s,c);
}});
globalThis.fetch=async()=>{calls++;if(status===0) throw Error('demo');return Response.json(result,{status})};
const {default:handler}=await import('../api/solicitud-celebracion.ts');
let secuencia=0;
const reserva={tipoSolicitud:'reserva',nombre:"O'Neil",contacto:'demo@example.invalid',fecha:'2099-12-24',hora:'18:00',numeroPersonas:3,comentarios:'Mesa <junto a ventana> & terraza'};
const evento={nombre:'Grupo',contacto:'+34 600 000 000',tipoEvento:'Cena',fechaAproximada:'2099-12-24',numeroPersonas:40};
const headers={host:'lasmesasbarcafet.com',origin:'https://lasmesasbarcafet.com'};
function res(){return {status(n){this.code=n;return this},setHeader(){},json(b){this.body=b}}}
async function send(body,extra={}){
  const r=res();await handler({method:'POST',headers,body,...extra},r);return r;
}
test('Antispam: el campo oculto debe quedar vacío en ambos formularios',async()=>{
  for(const form of [reserva,evento]){
    assert.equal((await send({...form,sitioWeb:'ejemplo.invalid'})).code,400);
  }
  assert.equal(queries+calls,0);
});
test('Antispam: control en servidor, fallo de proveedor y validación por acción',async t=>{
  process.env.TURNSTILE_SECRET_KEY='solo-prueba';
  t.after(()=>{delete process.env.TURNSTILE_SECRET_KEY;delete process.env.VITE_TURNSTILE_SITE_KEY});
  assert.equal((await send(reserva)).code,503);
  process.env.VITE_TURNSTILE_SITE_KEY='publica-demo';
  for(const token of [null,'','a'.repeat(2049),{}]){
    assert.equal((await send({...reserva,verificacion:token})).code,403);
  }
  assert.equal(calls,0);
  const solicitud={...reserva,verificacion:'token-ficticio',sitioWeb:''};
  const valido={success:true,hostname:'www.lasmesasbarcafet.com',action:'reserva'};
  for(const respuesta of [{success:false},{...valido,hostname:'otro.invalid'},{...valido,action:'celebracion'}]){
    result=respuesta;
    assert.equal((await send(solicitud)).code,403);
  }
  status=0;
  assert.equal((await send(solicitud)).code,503);
  assert.equal(queries,0);
  status=200;
  result={...valido,ok:true,alertaEnviada:true};
  assert.equal((await send(solicitud)).code,201);
  assert.equal(inserts.length,1);
  assert.doesNotMatch(JSON.stringify(inserts),/token-ficticio|solo-prueba/);
  result={...result,action:'celebracion'};
  assert.equal((await send({...evento,contacto:'evento@example.invalid',verificacion:'otra'})).code,200);
});
test('Antispam: cuatro envíos compartidos entre formularios y prefijos españoles',async()=>{
  const contactos=['611222333','+34 611222333','0034 611222333','611 222 333'];
  for(const [i,contacto] of contactos.entries())assert.equal((await send({...(i%2?evento:reserva),contacto})).code,i%2?200:201);
  const quinto=await send({...reserva,contacto:'+34611222333'});
  assert.equal(quinto.code,429);
  assert.equal(calls,4);
});
test('S1 contrato de reserva antes de Neon o n8n',async()=>{
  for(const patch of [{tipoSolicitud:'otro'},{nombre:[]},{nombre:'a'.repeat(121)},{contacto:42},{contacto:'no'},{fecha:'2099-02-29'},{fecha:'2000-01-01'},{hora:'25:00'},{hora:'18:00:00'},{numeroPersonas:'2'},{numeroPersonas:0},{numeroPersonas:21},{numeroPersonas:1.5},{comentarios:{}},{comentarios:'a'.repeat(1001)},{extra:true}])
    assert.equal((await send({...reserva,contacto:'d'+(++secuencia)+'@example.invalid',...patch})).code,400);
  for(const b of [null,'null','{',[]]) assert.equal((await send(b)).code,400);
  assert.equal(queries+calls,0);
});
test('S2 SQL parametrizado y respuesta sin datos personales',async()=>{
  const r=await send(JSON.stringify(reserva));
  assert.equal(r.code,201);assert.equal(r.body.alertaEnviada,true);
  assert.equal(inserts.length,1);assert.equal(calls,1);
  assert.match(inserts[0].sql,/\$1, \$2, \$3, \$4, \$5, \$6, \$7/);
  assert.equal(inserts[0].args[6],reserva.comentarios);
  for(const v of [reserva.nombre,reserva.contacto,reserva.comentarios]){
    assert.ok(!inserts[0].sql.includes(v));assert.ok(!JSON.stringify(r.body).includes(v));
  }
});
test('S3 reserva guardada con aviso no confirmado',async()=>{
  for(const [code,out] of [[503,{}],[0,{}],[200,{alertaEnviada:false}],[200,{ok:false}]]){
    status=code;result=out;
    const r=await send(reserva);
    assert.equal(r.code,201);assert.equal(r.body.alertaEnviada,false);
    assert.equal(r.body.codigo,inserts.at(-1).args[0]);
  }
  assert.equal(inserts.length,4);assert.equal(calls,4);
});
test('S4 celebración compatible y errores externos genéricos',async()=>{
  assert.equal((await send(evento)).code,200);
  assert.equal((await send({...evento,tipoSolicitud:'celebracion'})).code,200);
  assert.equal((await send({...evento,numeroPersonas:101})).code,400);
  status=502;result={error:'MARCADOR_PRIVADO'};
  const r=await send(evento);assert.equal(r.code,502);assert.ok(!JSON.stringify(r.body).includes(result.error));
});
test('S5 métodos, origen y tamaño',async()=>{
  for(const method of ['POST','PUT','PATCH','DELETE']){
    const r=res();assert.equal(entrada({method,headers:{...headers,origin:'https://otra.invalid'}},r,method),false);
    assert.equal(r.code,403);
  }
  assert.equal((await send(reserva,{method:'PUT'})).code,405);
  assert.equal((await send({...reserva,comentarios:'a'.repeat(17000)})).code,413);
  assert.equal(queries+calls,0);
});
test('S6 contrato de presentación de React y aviso',()=>{
  const src=f=>readFileSync(new URL('../src/'+f,import.meta.url),'utf8');
  const panel=src('admin/ReservasAdmin.tsx');
  assert.match(panel,/\{reserva\.comentarios\}/);assert.match(panel,/\{reserva\.nombre\}/);
  assert.doesNotMatch(panel,/dangerouslySetInnerHTML|\.innerHTML/);
  assert.match(src('App.tsx'),/alertaEnviada === false/);
});
test('S7 decisiones por recurso sin datos reales',async()=>{
  process.env.SUPABASE_URL='https://auth.invalid';
  process.env.SUPABASE_SECRET_KEY='demo';
  process.env.VERCEL='1';
  process.env.STRIPE_SECRET_KEY='sk_test_demo';
  process.env.VERCEL_ENV='preview';
  const {default:panel}=await import('../api/admin-productos.ts');
  const {default:login}=await import('../api/admin-login.ts');
  const {default:pedido}=await import('../api/pedido.ts');
  const invoke=async(fn,query,body)=>{
    const r=res();
    await fn({method:'POST',headers:{...headers,cookie:'__Host-lm_access=demo'},query,body},r);
    return r;
  };
  result={id:'demo',email:'demo@example.invalid',app_metadata:{role:'barra'}};
  assert.equal((await invoke(panel,{}, {accion:'actualizar_reserva',id:1,estado:'confirmada'})).code,403);
  assert.equal((await invoke(panel,{vista:'repartidor'},{accion:'ver'})).code,403);
  assert.equal((await invoke(login,{}, {action:'revocar_dispositivo',device_id:'demo'})).code,403);
  result={id:'cs_test_Otro',status:'open'};
  assert.equal((await invoke(pedido,{}, {session_id:'cs_test_Demo'})).code,503);
  assert.equal(queries,0);
});
test('S8 cobertura de los manejadores de API',async()=>{
  for(const name of ['admin-login','admin-opciones','admin-productos','admin/upload','admin/toggle-availability','checkout','checkout-mesa','diagnostico','pedido','productos','solicitud-celebracion']){
    const {default:fn}=await import('../api/'+name+'.ts');
    const r=res();
    await fn({method:'POST',headers,body:[]},r);
    assert.equal(r.code,400,name);
  }
  const {POST}=await import('../api/webhook.ts');
  process.env.STRIPE_WEBHOOK_SECRET='demo';
  const response=await POST(new Request('https://demo.invalid/',{method:'POST',body:'{}'}));
  assert.equal(response.status,400);
  assert.equal(queries+calls,0);
});
test('Canarias: hoy 00:30 y ayer 23:30 con el servidor todavía en el día UTC anterior',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-07-14T23:10:00Z')});
  assert.equal((await send({...reserva,fecha:'2026-07-15',hora:'00:30'})).code,201);
  assert.equal((await send({...reserva,fecha:'2026-07-14',hora:'23:30'})).code,400);
  assert.equal(inserts.length,1);
  assert.equal(calls,1);
  assert.equal((await send({...evento,fechaAproximada:'2026-07-14'})).code,400);
});
test('Canarias: el día no se adelanta a medianoche de Madrid',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-01-14T23:10:00Z')});
  assert.equal((await send({...reserva,fecha:'2026-01-14',hora:'23:30'})).code,201);
});
test('Canarias: marzo salta de 00:59 a 02:00',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-03-29T00:05:00Z')});
  for(const [hora,code] of [['00:30',201],['00:59',201],['01:00',400],['01:30',400],['01:59',400],['02:00',201]]){
    assert.equal((await send({...reserva,contacto:'test'+hora.replace(':','')+'@example.invalid',fecha:'2026-03-29',hora})).code,code,hora);
  }
  assert.equal(inserts.length,3);
  assert.equal(calls,3);
});
test('Canarias: octubre admite 01:30 en ambas vueltas del reloj',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-25T00:10:00Z')});
  for(const utc of ['2026-10-25T00:10:00Z','2026-10-25T01:10:00Z']){
    t.mock.timers.setTime(Date.parse(utc));
    assert.equal((await send({...reserva,fecha:'2026-10-25',hora:'01:30'})).code,201);
    assert.deepEqual(inserts.at(-1).args.slice(3,5),['2026-10-25','01:30']);
  }
  assert.equal(inserts.length,2);
});
test('Canarias: las 20:00 se conservan en Neon y n8n en invierno y verano',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-01-01T00:00:00Z')});
  const webhook=t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true}));
  for(const fecha of ['2026-01-14','2026-07-14']){
    assert.equal((await send({...reserva,fecha,hora:'20:00'})).code,201);
    assert.deepEqual(inserts.at(-1).args.slice(3,5),[fecha,'20:00']);
    const payload=JSON.parse(webhook.mock.calls.at(-1).arguments[1].body);
    assert.equal(payload.fechaHora,fecha+'T20:00:00'+(fecha.includes('-07-')?'+01:00':'+00:00'));
    assert.equal(payload.hora,'20:00');
    assert.equal(payload.fecha,fecha);
  }
});
