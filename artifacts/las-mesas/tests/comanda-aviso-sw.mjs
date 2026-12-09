import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
const listeners={},acciones=[];
const origin='https://lasmesas.example';
const cocina={url:origin+'/admin/cocina',focus:async()=>acciones.push('cocina')};
const barra={url:origin+'/admin/barra',navigate:async(url)=>{acciones.push(url);return barra;},focus:async()=>acciones.push('barra')};
let clients=[cocina,barra];
let aviso;
runInNewContext(readFileSync(new URL('../public/service-worker.js',import.meta.url),'utf8'),{
 URL,self:{location:{origin},addEventListener:(evt,fn)=>{listeners[evt]=fn;},clients:{matchAll:async()=>clients,openWindow:async url=>acciones.push(url)},registration:{showNotification:async(...a)=>{aviso=a;}}},
});
let pending;
listeners.push({data:{json:()=>({title:'Turno de prueba',body:'Mesa 9',url:'/admin/barra#comandas-camarero',tag:'ficticia'})},waitUntil:p=>{pending=p;}});
await pending;assert.equal(aviso[0],'Turno de prueba');
const action= async url=>{
 listeners.notificationclick({notification:{close(){},data:{url}},waitUntil:p=>{pending=p;}});
 await pending;
};
await action('/admin/barra#comandas-camarero');assert.deepEqual(acciones,[origin+'/admin/barra#comandas-camarero','barra']);
acciones.length=0;clients=[cocina];await action('/admin/barra#comandas-camarero');assert.deepEqual(acciones,[origin+'/admin/barra#comandas-camarero']);
console.log('El aviso abre Barra sin reemplazar una ventana de Cocina: OK');
