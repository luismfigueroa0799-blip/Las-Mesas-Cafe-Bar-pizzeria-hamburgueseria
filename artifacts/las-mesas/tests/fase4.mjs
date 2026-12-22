import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {avisarComanda} from '../api/_aviso-comanda.ts';

// Cada archivo se ejecuta en su propio proceso de node --test.
const hooks=registerHooks({resolve(s,c,next){
  if(s==='@vercel/queue') return {shortCircuit:true,url:'data:text/javascript,export const send=(...args)=>globalThis.colaPrueba.push(args)'};
  if(s==='../_admin-auth.js') return {shortCircuit:true,url:'data:text/javascript,export const origenDelMismoSitio=()=>true,usuarioDeSolicitud=r=>r.usuario,rolDeUsuario=u=>u.rol'};
  return next(/^\.\.?\/_/.test(s)?s.replace(/\.js$/,'.ts'):s,c);
}});
const {avisar}=await import('../api/_avisos-reserva.ts');
const {default:subir}=await import('../api/admin/upload.ts');

test('F4.1 reserva: separar la incidencia del cliente y reintentar con la misma referencia',async t=>{
  Object.assign(process.env,{VERCEL_ENV:'production',N8N_WEBHOOK_SOLICITUD_RESERVA_URL:'https://demo.invalid/reservas',
    TELEGRAM_ALERT_BOT_TOKEN:'simulado',TELEGRAM_ALERT_CHAT_ID:'incidencias'});
  globalThis.colaPrueba=[];
  const r={codigo:'RES-ABCDEF012345',fecha:'2027-01-15',hora:'20:00',nombre:'Nombre privado',contacto:'privado@example.invalid',comentarios:'Nota privada',numeroPersonas:4};
  const envios=[], cambios=[];
  t.mock.method(globalThis,'fetch',async(url,op)=>{
    envios.push({url,headers:op.headers,body:JSON.parse(op.body)});
    return Response.json({ok:true,alertaEnviada:envios.length===3});
  });
  const db={query:async(sql,v)=>cambios.push(v)};
  assert.equal(await avisar(db,r,0,false,2),false);
  assert.equal(await avisar(db,r,1,true,3),true);
  assert.equal(envios.length,3);
  for(const i of [0,2]){
    assert.equal(envios[i].url,process.env.N8N_WEBHOOK_SOLICITUD_RESERVA_URL);
    assert.equal(envios[i].headers['Idempotency-Key'],r.codigo);
    assert.equal(envios[i].body.idempotency_key,r.codigo);
    assert.equal(envios[i].body.fechaHora,'2027-01-15T20:00:00+00:00');
  }
  assert.equal(envios[1].body.chat_id,'incidencias');
  assert.ok(envios[1].body.text.includes(r.codigo));
  for(const dato of [r.nombre,r.contacto,r.comentarios])assert.ok(!JSON.stringify(envios[1].body).includes(dato));
  assert.deepEqual(globalThis.colaPrueba,[['cobros-mesa',{tipo:'reserva',codigo:r.codigo},{delaySeconds:65,idempotencyKey:r.codigo+'-2'}]]);
  assert.deepEqual(cambios,[[r.codigo,false,true,60,2],[r.codigo,true,true,null,3]]);
});

test('F4.2 push: barra y cocina reciben su propio enlace',async()=>{
  const recibidos=[];
  const db={query:async(sql,[destinos])=>({rows:destinos.map(panel=>({panel,subscription:{panel}}))})};
  const transporte=()=>({sendNotification:async(s,p)=>recibidos.push([s.panel,JSON.parse(p).url])});
  await avisarComanda(db,{id:'prueba',mesa:6,destinos:['barra','cocina','barra']},transporte,
    {VAPID_SUBJECT:'mailto:test@example.invalid',VAPID_PUBLIC_KEY:'demo',VAPID_PRIVATE_KEY:'demo'});
  assert.deepEqual(recibidos,[['barra','/admin/barra#comandas-camarero'],['cocina','/admin/cocina#comandas-camarero']]);
});

test('F4.3 Cloudinary: solo admin solicita la subida y recibe el enlace de la foto',async t=>{
  process.env.CLOUDINARY_URL='cloudinary://demo:simulado@prueba';
  const foto='https://res.cloudinary.com/prueba/image/upload/productos/demo.png';
  const llamadas=t.mock.method(globalThis,'fetch',async()=>Response.json({secure_url:foto}));
  const contenido='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  for(const rol of ['barra','cocina','camarero','repartidor','admin']){
    const res={setHeader(){},status(n){this.code=n;return this},json(b){this.body=b},end(){}};
    await subir({method:'POST',usuario:{rol},headers:{host:'www.lasmesasbarcafet.com',origin:'https://www.lasmesasbarcafet.com','content-type':'application/json'},body:{nombre:'demo.png',contenido}},res);
    assert.equal(res.code,rol==='admin'?200:403);
    assert.equal(llamadas.mock.callCount(),rol==='admin'?1:0);
    if(rol==='admin')assert.equal(res.body.url,foto);
  }
  assert.equal(llamadas.mock.calls[0].arguments[1].redirect,'error');
  assert.equal(llamadas.mock.calls[0].arguments[0],'https://api.cloudinary.com/v1_1/prueba/image/upload');
});
