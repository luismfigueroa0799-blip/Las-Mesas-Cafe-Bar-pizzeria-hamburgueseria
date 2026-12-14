import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
process.env.VERCEL_ENV='preview';
process.env.DATABASE_URL='postgres://mock.invalid';
registerHooks({
load(url,c,next){if(url==='mock:pg')return {format:'commonjs',source:'module.exports={Pool:globalThis.PoolPrueba}',shortCircuit:true};return next(url,c)},
resolve(s,c,next){if(s==='pg')return {url:'mock:pg',shortCircuit:true};
if(s==='@vercel/queue')return {url:'data:text/javascript,export async function send(){globalThis.cola++}',shortCircuit:true};return next(s.startsWith('./_')?s.replace(/\.js$/,'.ts'):s,c)}});
const {PGlite}=await import(pathToFileURL(process.env.PGLITE_ENTRY).href);
const {registrarEfectivo,cobrarEfectivo,recordar,tablaCaja}=await import('../api/_efectivo.ts');
const {SQL_JORNADA}=await import('../api/_jornada-migracion.ts');
const {payloadComanda}=await import('../api/_aviso-comanda.ts');
const db=new PGlite();
const pool={query:async(...a)=>{const r=await db.query(...a);return {...r,rowCount:r.affectedRows||r.rows.length}},connect:async()=>({...pool,release(){}})};
await db.exec(`create table public.pedidos(id serial primary key,id_pedido text,fecha timestamptz not null,total numeric not null,
tipo_entrega text,estado text,estado_cocina text default 'pendiente',barra_listo boolean default false,cliente_nombre varchar(120),cliente_telefono text,direccion text,productos jsonb);
create table public.camarero_comandas(id uuid primary key,mesa int,creada_en timestamptz not null,total_cent int,cocina_listo boolean,barra_listo boolean,servida_en timestamptz);`);
await db.exec(SQL_JORNADA);
const d={clave:crypto.randomUUID(),mesa:1,centimos:1370,codigo:'MES-1-A',productos:[{id:73,qty:1}],premios:[]};
const p=await registrarEfectivo(pool,d);
assert.ok(p.nuevo);
assert.equal((await registrarEfectivo(pool,d)).nuevo,false);
await assert.rejects(registrarEfectivo(pool,{...d,mesa:2}));
const rows=async(sql)=>(await db.query(sql)).rows;
assert.equal((await rows('select * from public.pedidos')).length,1);
assert.equal((await rows('select * from public.jornada_cobros')).length,0);
const src=readFileSync('api/admin-productos.ts','utf8');
const consulta=src.slice(src.indexOf('select p.id, p.id_pedido, p.cliente_nombre'),src.indexOf('limit ${esVistaBarra')+5).replace('${tablaCaja}',tablaCaja).replace(/\$\{esVistaBarra[^}]+\}/,'3 days')+' 150';
assert.equal((await rows(consulta))[0].mesa,'1');
await recordar(pool,p.id);
const alertas=()=>rows('select * from '+tablaCaja+' where avisado is not null');
assert.equal((await alertas()).length,0);
await db.exec("update "+tablaCaja+" set creado=now()-interval '5 minutes'");
assert.equal((await rows(consulta))[0].vencido,true);
await recordar(pool,p.id);
assert.equal((await alertas()).length,1);
const t=(await alertas())[0].avisado;
await recordar(pool);
assert.deepEqual((await alertas())[0].avisado,t);
assert.equal(await cobrarEfectivo(pool,p.id,1300,'Barra'),false);
for(let i=0;i<2;i++)assert.equal(await cobrarEfectivo(pool,p.id,1370,'Barra'),true);
const cobros=await rows('select * from public.jornada_cobros');
assert.equal(cobros.length,1);assert.equal(cobros[0].metodo,'efectivo');assert.equal(Number(cobros[0].importe_cent),1370);
const otro=await registrarEfectivo(pool,{...d,clave:crypto.randomUUID(),codigo:'MES-1-B'});
await cobrarEfectivo(pool,otro.id,1370,'Barra');
await db.exec("update "+tablaCaja+" set creado=now()-interval '6 minutes'");
await recordar(pool,otro.id);
assert.equal((await alertas()).length,1);
for(const panel of ['barra','cocina'])assert.equal(payloadComanda({id:'1',efectivo:'cobrar',mesa:1},panel).url,'/admin/'+panel+'#cobros');
globalThis.cola=0;
globalThis.PoolPrueba=class {
  async connect(){return pool.connect()}
  async query(sql,args){
    if(sql.includes('business_hours')) return {rows:[{config:{semanal:Array(7).fill([{inicio:'00:00',fin:'24:00'}])}}]};
    if(sql.includes('lm_servicios')) return {rows:[{reparto:true,wifi:null}]};
    if(sql.includes('from products'))return {rows:[{id:73,name:'Pizza',price:10.1,is_available:true}]};
    if(sql.includes('product_options'))return {rows:[]};
    return pool.query(sql,args);
  }
};
const {default:checkout}=await import('../api/checkout.ts');
const body={tipoEntrega:'mesa',mesa:'6',metodoPago:'efectivo',solicitud:crypto.randomUUID(),total:'10.10',items:[{id:73,name:'Pizza',quantity:1,price:10.1,optionIds:[]}]};
let codigo;
for(let i=0;i<2;i++){
  let status,data;
  await checkout({method:'POST',headers:{host:'prueba.invalid'},body},{setHeader(){},status(s){status=s;return this},json(d){data=d},end(){}});
  assert.equal(status,200,JSON.stringify(data));
  assert.ok(data.efectivo && data.codigo);
  if(i)assert.equal(data.codigo,codigo);
  codigo=data.codigo;
}
assert.equal(globalThis.cola,1);
assert.equal((await rows(consulta)).filter(r=>String(r.mesa)==='6').length,1);
await db.close();
console.log('OK efectivo, repetición, vencimiento, cobro anticipado, alertas y caja');
