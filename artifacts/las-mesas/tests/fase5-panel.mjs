import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {protegerAvisos,textoTelegram} from '../docs/n8n/formato-avisos.mjs';
const require=createRequire(import.meta.url);
const leer=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');

function componente(nombre){
  const source=leer('src/admin/'+nombre+'.tsx');
  const output=buildSync({stdin:{contents:source,loader:'tsx',resolveDir:fileURLToPath(new URL('../src/admin/',import.meta.url))},jsx:'automatic',write:false,platform:'node',bundle:true,format:'cjs',packages:'external',tsconfigRaw:{}}).outputFiles[0].text;
  const mod={exports:{}};
  const react=require('react');
  const localRequire=id=>id==='react'?{...react,useState:v=>react.useState(Array.isArray(v)?[registro]:v)}:id==='wouter'?{Link:'a'}:require(id);
  new Function('module','exports','require',output)(mod,mod.exports,localRequire);
  return mod.exports;
}
const registro={id:1,nombre:'Ana & Luis <grupo>',contacto:'sin contacto',comentarios:'Mesa <interior> & terraza',detalles:'Mesa <interior> & terraza',hora:'20:00',fecha:'2027-01-02',numero_personas:2};
for(const panel of ['ReservasAdmin','CelebracionesAdmin']){
  test(panel+' muestra texto literal y conserva los símbolos del cliente',()=>{
    const html=renderToStaticMarkup(createElement(componente(panel).default));
    assert.ok(html.includes('Ana &amp; Luis &lt;grupo&gt;'));
    assert.ok(html.includes('Mesa &lt;interior&gt; &amp; terraza'));
    assert.ok(html.includes('<bdi>sin contacto</bdi>'));
  });
}
test('Contacto: conserva teléfonos y correos, sin enlazar datos incompletos',()=>{
  const {enlaceContacto}=componente('ContactoSolicitud');
  assert.equal(enlaceContacto('+34 600 000 000'),'tel:+34600000000');
  assert.equal(enlaceContacto('local+mesa@example.invalid'),'mailto:local%2Bmesa@example.invalid');
  for(const dato of ['sin contacto','123','correo@','dos contactos@example.invalid'])assert.equal(enlaceContacto(dato),undefined);
});
test('Telegram: formato literal y parche limitado a los avisos',()=>{
  assert.equal(textoTelegram('A & B <grupo>'),'A &amp; B &lt;grupo&gt;');
  const cel=JSON.parse(leer('docs/n8n/n8n-solicitud-celebracion-v5.json'));
  const original=JSON.stringify(cel);
  const cambios=protegerAvisos(cel);
  assert.equal(cambios.length,2);
  assert.ok(cambios.every(x=>x.parse_mode==='HTML'&&x.text.includes('&amp;')));
  assert.equal(JSON.stringify(cel),original);
  const res=JSON.parse(leer('docs/n8n/n8n-solicitud-reserva-v1.json'));
  assert.throws(()=>protegerAvisos(res),/deduplicación/);
});
test('Los tres ajustes de Telegram contienen solo formato, sin credenciales ni destinos',()=>{
  const cambios=['reserva','celebracion'].flatMap(tipo=>JSON.parse(leer('docs/n8n/formato-'+tipo+'.json')));
  assert.equal(cambios.length,3);
  for(const cambio of cambios){
    assert.deepEqual(Object.keys(cambio).sort(),['nombre','parse_mode','text']);
    assert.equal(cambio.parse_mode,'HTML');
    assert.ok(cambio.text.endsWith(".replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }}"));
  }
  assert.ok(cambios[2].text.includes('⏰ Solicitud de celebración pendiente'));
});
