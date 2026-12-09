import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { operarComandas, estacion, lineasValidas } from '../api/_comandas.js';
import { crearCookieDispositivo } from '../api/_staff-devices.js';
const pglite = process.env.PGLITE_ENTRY;
if(!pglite)throw new Error('PGLITE_ENTRY debe apuntar al módulo PGlite para usar una base temporal, nunca Neon real.');
const {PGlite}=await import(pathToFileURL(pglite).href);const db=new PGlite();
const source=readFileSync(new URL('../api/_staff-devices.ts',import.meta.url),'utf8');
for(const def of source.matchAll(/await cx.query\(`(create table if not exists public\.camarero_[\s\S]*?)`\)/g))await db.exec(def[1]);
await db.exec(`create table products(id text primary key,name text,price numeric,category_id integer,is_available boolean);
insert into products values ('pizza','Margarita',8.9,9,true),('beer','Cerveza',2.5,12,true),('agotado','Agotado',1,12,false);
insert into camarero_devices(device_id,panel,device_name,secret_hash,created_by) values('waiter1','camarero','Prueba','fake-1','fixture'),('waiter2','camarero','Otra prueba','fake-2','fixture');`);
const devices={phone1:['camarero','waiter1'],phone2:['camarero','waiter2'],kitchen:['cocina','k'],bar:['barra','b']} as const;
const deps={
 usuario:async (req:any)=>req.actor==='owner'?{email:'lasmesascafeteriabar@gmail.com'}:null,
 dispositivo:async (req:any,panel:string)=>{const device=devices[req.actor as keyof typeof devices];return device?.[0]===panel?device[1]:null;},
 base:async()=>db,
};
async function action(actor:string,panel:string,body?:any,query={},origen='https://local.test'){
 let status=0,payload:any;
 const res={setHeader(){},status(s:number){status=s;return this;},json(x:any){payload=x;}};
 await operarComandas({actor,method:body?'POST':'GET',headers:{host:'local.test',origin:origen},query:{panel,...query},body},res,deps);
 return {status,payload};
}
assert.equal(estacion(null,'Café con leche'),'barra');
assert.equal(estacion(2,'Pollo con salsa de cerveza'),'cocina');
assert.equal(lineasValidas([{id:'x',cantidad:2},{id:'x',cantidad:1}]),null);
assert.match(crearCookieDispositivo('test','camarero'),/lm_camarero_device=/);
assert.doesNotMatch(crearCookieDispositivo('test','barra'),/lm_camarero_device=/);
const id=randomUUID(), pizza={id:'pizza',cantidad:1}, beer={id:'beer',cantidad:2};
const r={accion:'enviar',id,mesa:9,lineas:[pizza,beer]};
assert.equal((await action('anonymous','camarero',r)).status,403);
for(const panel of ['cocina','barra','admin'])assert.ok([401,403].includes((await action('phone1',panel)).status));
assert.equal((await action('phone1','camarero',r,{},'https://externo.test')).status,403);
assert.equal((await action('phone1','camarero',{...r,mesa:10})).status,400);
assert.equal((await action('phone1','camarero',{...r,lineas:[{id:'agotado',cantidad:1}]})).status,409);
assert.equal((await action('phone1','camarero',r)).status,200);
assert.equal((await action('phone1','camarero',r)).status,200);
assert.equal((await action('phone2','camarero',r)).status,409);
assert.deepEqual((await action('phone2','camarero')).payload.comandas,[]);
assert.equal((await action('phone2','camarero',{accion:'servir',id})).status,409);
assert.deepEqual((await action('kitchen','cocina')).payload.comandas[0].lineas,[{nombre:'Margarita',cantidad:1}]);
assert.deepEqual((await action('bar','barra')).payload.comandas[0].lineas,[{nombre:'Cerveza',cantidad:2}]);
assert.equal((await action('owner','admin')).payload.comandas[0].total_cent,1390);
assert.equal((await action('owner','admin')).payload.comandas.length,1);
assert.equal((await action('phone1','camarero',{accion:'servir',id})).status,409);
assert.equal((await action('bar','barra',{accion:'listo',id})).status,200);
assert.equal((await action('kitchen','cocina',{accion:'listo',id})).status,200);
assert.equal((await action('phone1','camarero',{accion:'servir',id})).status,200);
assert.ok((await action('owner','admin')).payload.comandas[0].servida_en);
await db.close();
console.log('Permisos, nueve mesas, origen, catálogo, reparto, no duplicación y servido: OK.');
