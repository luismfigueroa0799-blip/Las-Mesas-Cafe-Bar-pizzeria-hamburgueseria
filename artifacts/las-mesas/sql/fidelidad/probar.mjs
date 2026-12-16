import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = process.env.PGLITE_MODULE ? await import(process.env.PGLITE_MODULE) : await import('@electric-sql/pglite');
const db = new PGlite();
await db.exec(`
create table public.pedidos(id bigint primary key, estado text not null);
create table public.jornada_cobros(origen text, referencia text, cobrado_en timestamptz, importe_cent integer, primary key(origen,referencia));
create table public.products(id bigint primary key, name text, is_available boolean);
`);
const sql=await readFile(new URL('./001-fidelidad.sql',import.meta.url),'utf8');
await db.exec(sql);await db.exec(sql);
const t='00000000-0000-0000-0000-000000000001', u='00000000-0000-0000-0000-000000000002', token='00000000-0000-0000-0000-000000000003', oferta='00000000-0000-0000-0000-000000000004';
const q=async (sql, params=[]) => (await db.query(sql,params)).rows[0]?.resultado;
for(const [id,c,o] of [[t,'LM-DEMO0001',false],[u,'LM-DEMO0002',true]]) {
 await db.query("insert into lm_fidelidad.tarjetas(id,codigo,token_hash,alta,acepta_avisos) values ($1,$2,$3,now()-interval '2 hours',$4)",[id,c,id.endsWith('1')?'a'.repeat(64):'b'.repeat(64),o]);
}
await db.exec(`
insert into public.pedidos select g,case when g=7 then 'pendiente' else 'pagado' end from generate_series(1,9) g;
insert into public.jornada_cobros select 'pedido',g::text,now()-interval '1 hour',case when g=9 then 0 else 200 end from generate_series(1,7) g;
insert into public.jornada_cobros values ('pedido','9',now(),0);
insert into public.products values (1,'Café',true),(2,'Refresco',false),(3,'Pizza',true);
insert into lm_fidelidad.premios values (1,true),(2,true);
`);
const sello=(id,p)=>q('select lm_fidelidad.registrar_sello($1,$2) resultado',[id,p]);
const canje=(id,p,req=token)=>q('select lm_fidelidad.canjear_premio($1,$2,$3) resultado',[id,p,req]);
const saldo=id=>q('select lm_fidelidad.saldo($1) resultado',[id]);
assert.equal(await sello(t,7),'pedido_no_elegible');
assert.equal(await sello(t,8),'pedido_no_elegible');
assert.equal(await sello(t,9),'pedido_no_elegible');
for(let i=1;i<=5;i++) assert.equal(await sello(t,i),'sellado');
assert.equal(await sello(u,1),'pedido_ya_sellado');
assert.equal(await canje(t,1),'faltan_sellos');
assert.equal(await sello(t,6),'sellado');
assert.equal(Number(await saldo(t)),6);
assert.equal(await canje(t,2),'premio_no_disponible');
assert.equal(await canje(t,3),'premio_no_disponible');
assert.equal(await canje(t,1),'canjeado');
assert.equal(await canje(t,1),'ya_canjeado');
assert.equal(Number(await saldo(t)),0);
assert.equal(Number(await saldo(u)),0);
await db.query("insert into lm_fidelidad.ofertas(id,titulo,condiciones,vence) values ($1,'Oferta de prueba','Una por tarjeta',now()+interval '1 day')",[oferta]);
await db.query("insert into lm_fidelidad.ofertas_tarjetas(oferta_id,tarjeta_id) values ($1,$2)",[oferta,t]);
const canjeOferta=(id)=>q('select lm_fidelidad.canjear_oferta($1,$2) resultado',[id,oferta]);
assert.equal(await canjeOferta(u),false);
assert.equal(await canjeOferta(t),true);
assert.equal(await canjeOferta(t),false);
await db.close();
console.log('OK: migración repetible, pedidos elegibles, sello único, seis sellos, premios activos y oferta solo para su tarjeta.');
