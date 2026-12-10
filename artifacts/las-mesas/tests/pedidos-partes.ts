import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { prepararPartes,repartirPedidos } from '../api/_pedido-partes.js';
import { accionCocina,estadoPedido,etiquetaEstado,etiquetaTipo,tipoPedido } from '../src/lib/pedido-operativo.js';
const env=process.env.PGLITE_ENTRY;
if(!env)throw Error('Use an isolated PGlite database for this test');
const {PGlite}=await import(pathToFileURL(env).href);
const db=new PGlite();
await db.exec(`create table public.pedidos(id integer,estado text,productos jsonb,tipo_entrega text,mesa_id int);
create table public.products(id integer,name text,category_id integer);
insert into public.products values(1,'Pollo con salsa de cerveza',2),(2,'Rioja de la casa',null);
insert into pedidos values
(1,'paid','[{"id":"1","name":"Pizza"},{"id":"2","name":"Bebida de la casa"}]','recogida',null),
(2,'paid','[{"id":"1","name":"Pollo con salsa de cerveza"}]','domicilio',null),
(3,'pagado','[{"id":"2","name":"Refresco"}]','mesa',4),
(4,'pendiente','[{"id":"2","name":"Refresco"}]','recogida',null);`);
await prepararPartes(db);
let sql=await db.query('select * from public.pedidos order by id');
const leerCategorias=async()=>new Map([['rioja de la casa','vinos'],['pollo con salsa de cerveza','comida']]);
const [mix,comida,bebida]=await repartirPedidos(db,sql.rows,leerCategorias);
assert.deepEqual(mix.productos.map((x:any)=>x.estacion),['cocina','barra']);
assert.equal(comida.requiereBarra,false);
assert.equal(bebida.requiereCocina,false);
assert.equal(accionCocina({...bebida,tipoEntrega:'mesa'}),null);
assert.equal(accionCocina({...mix,tipoEntrega:'recogida',estadoCocina:'preparando'})?.texto,'Marcar comida lista');
assert.equal(accionCocina({...mix,tipoEntrega:'recogida',estadoCocina:'listo'}),null);
assert.equal(estadoPedido({...mix,estadoCocina:'listo'}),'preparando');
const api=readFileSync(new URL('../api/admin-productos.ts',import.meta.url),'utf8');
const barraSql=api.match(/\x60(update public.pedidos set barra_listo=true[\s\S]*?returning id)\x60/)?.[1];
assert.ok(barraSql);
assert.equal((await db.query(barraSql,[4])).rows.length,0);
assert.equal((await db.query(barraSql,[1])).rows.length,1);
sql=await db.query('select * from public.pedidos where id=1');
const [listo]=await repartirPedidos(db,sql.rows,leerCategorias);
assert.equal(listo.estado_cocina,'pendiente');
assert.equal(listo.estado,'paid');
assert.equal(estadoPedido({...listo,estadoCocina:'listo'}),'listo');
assert.equal(accionCocina({...listo,tipoEntrega:'recogida',estadoCocina:'listo'})?.texto,'Marcar recogido');
assert.equal(accionCocina({...comida,tipoEntrega:'domicilio',estadoCocina:'listo'})?.estado,'en_reparto');
assert.equal(accionCocina({...bebida,barraLista:true,tipoEntrega:'mesa'})?.estado,'servido');
assert.equal(etiquetaEstado('entregado',{tipoEntrega:'recogida'}),'Recogido');
assert.equal(tipoPedido({tipoEntrega:'recogida',mesa:'0'}),'recogida');
assert.equal(etiquetaTipo({tipoEntrega:'mesa',mesa:'Mesa 04'}),'Mesa 4');
assert.equal(tipoPedido({tipoEntrega:'',mesa:'0'}),'sin-tipo');
await db.close();
console.log('Tres tipos, estados por estación y conservación de pagos: OK.');
