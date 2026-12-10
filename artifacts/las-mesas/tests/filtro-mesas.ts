import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { filtroTipoInicial,muestraComandasDeMesa } from '../src/admin/filtro-mesas.ts';
assert.equal(filtroTipoInicial('#comandas-camarero'),'mesa');
assert.equal(filtroTipoInicial(''),'todos');
assert.equal(filtroTipoInicial('#otro'),'todos');
assert.equal(muestraComandasDeMesa('mesa'),true);
assert.equal(muestraComandasDeMesa('todos'),true);
for(const tipo of ['recogida','domicilio','sin-tipo'] as const)assert.equal(muestraComandasDeMesa(tipo),false);
const read=(path:string)=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
for(const [archivo,panel] of [['Cocina','cocina'],['Barra','barra']]){
  const codigo=read('src/admin/'+archivo+'.tsx');
  const posicion=codigo.indexOf('<ComandasPanel panel="'+panel+'"');
  assert.ok(codigo.indexOf('aria-label="Filtrar por tipo')<posicion);
  assert.equal((codigo.match(/<ComandasPanel /g)??[]).length,1);
  assert.ok(codigo.slice(posicion,posicion+140).includes('oculto={!muestraComandasDeMesa('));
}
const section=read('src/admin/Camarero.tsx');
assert.ok(section.includes('id="comandas-camarero"'));
assert.ok(section.indexOf('useComandas(panel);')<section.indexOf('<div hidden={oculto}>'));
console.log('Comandas en Mesas y Todos, vista única, y enlace de aviso a Mesas: OK.');
