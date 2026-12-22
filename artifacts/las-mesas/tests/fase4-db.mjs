import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';

process.env.VERCEL_ENV='preview';
process.env.DATABASE_URL='postgres://mock.invalid/test';
process.env.STRIPE_SECRET_KEY='sk_test_simulacion';
registerHooks({resolve(s,c,next){
  if(s==='pg')return {url:'data:text/javascript,export class Pool {constructor(){return globalThis.dbLocal}}',shortCircuit:true};
  if(s==='./_staff-devices.js' && c.parentURL.endsWith('/admin-productos.ts'))
    return {url:'data:text/javascript,export const autorizarDispositivo=(req,p)=>req.panel===p,idDispositivoAutorizado=()=>null',shortCircuit:true};
  return next(s.startsWith('./_')?s.replace(/\.js$/,'.ts'):s,c);
}});
const {PGlite}=await import(pathToFileURL(process.env.PGLITE_ENTRY).href);
const {confirmar}=await import('../api/_pagos.ts');
const {default:admin}=await import('../api/admin-productos.ts');

test('F4.4 PostgreSQL local: pago repetido, ruta activa y entrega sin direccion',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  globalThis.dbLocal=db;
  const permiso='a'.repeat(64);
  await db.exec(`create table pedidos(id bigint primary key,id_pedido text,estado text,total numeric,
    direccion text,estado_cocina text,reparto_token_hash text,reparto_expira timestamptz);
    create table lm_checkout_preview(sesion text primary key,pedido bigint,centimos int,confirmado timestamptz,evento text,siguiente timestamptz);
    insert into lm_checkout_preview values ('cs_test_local',9,1200,null,null,null);`);
  await db.query("insert into pedidos values(9,'PED-9','pendiente',12,'Destino ficticio','en_reparto',$1,now()+interval '1 hour')",[createHash('sha256').update(permiso).digest('hex')]);
  const pool={connect:async()=>({query:db.query.bind(db),release(){}})};
  const sesion={id:'cs_test_local',mode:'payment',status:'complete',payment_status:'paid',livemode:false,amount_total:1200,currency:'eur',metadata:{pedido_id:'9'}};
  for(const id of ['evt_1','evt_2'])assert.equal(await confirmar(sesion,id,pool),'PED-9');
  assert.deepEqual((await db.query('select estado,evento from pedidos cross join lm_checkout_preview')).rows,[{estado:'pagado',evento:'evt_1'}]);
  const pedir=async accion=>{
    const res={setHeader(){},status(s){this.code=s;return this},json(b){this.data=b},end(){}};
    await admin({method:'POST',panel:'repartidor',query:{vista:'repartidor'},body:{accion,permiso},headers:{host:'www.lasmesasbarcafet.com',origin:'https://www.lasmesasbarcafet.com','content-type':'application/json'}},res);
    assert.equal(res.code,200);
    return res.data.pedido;
  };
  assert.equal((await pedir('ver')).direccion,'Destino ficticio');
  for(const accion of ['entregar','ver']){
    assert.deepEqual(await pedir(accion),{codigo:'PED-9',direccion:null,estado:'entregado'});
  }
  assert.equal((await db.query('select direccion from pedidos')).rows[0].direccion,'Destino ficticio');
});

test('F4.5 GPS puntual del carrito y permisos de Vercel',()=>{
  const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
  const policy=JSON.parse(read('vercel.json')).headers.flatMap(r=>r.headers).find(h=>h.key==='Permissions-Policy');
  assert.equal(policy.value,'camera=(), microphone=(), geolocation=(self)');
  const src=read('src/CartSidebar.tsx');
  assert.match(src,/onClick=\{calcularEnvio\}/);
  assert.match(src,/function calcularEnvio\(\)[\s\S]*?tipoEntregaActiva !== 'domicilio'[\s\S]*?navigator.geolocation.getCurrentPosition/);
  assert.doesNotMatch(src,/watchPosition/);
  assert.match(src,/distanciaKm: tipoEntregaActiva === 'domicilio' && distanciaValida/);
});
