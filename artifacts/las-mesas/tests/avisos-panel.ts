import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { sincronizarAvisosPanel } from '../src/admin/avisos-panel.ts';

const g=globalThis as Record<string,any>;
const permiso={permission:'granted'};
g.window={PushManager:true,Notification:permiso};
g.Notification=permiso;
Object.defineProperty(navigator,'serviceWorker',{value:{register:async()=>({pushManager:{getSubscription:async()=>({toJSON:()=>({endpoint:'https://test.invalid/device'})})}})}});
let sinSuscripcion=false;
let nuevas=0;
const instalar=(navigator as any).serviceWorker.register;
(navigator as any).serviceWorker.register=async()=>{
  const reg=await instalar();
  const anterior=reg.pushManager.getSubscription;
  reg.pushManager.getSubscription=async()=>sinSuscripcion?null:anterior();
  reg.pushManager.subscribe=async()=>{nuevas++;return anterior();};
  return reg;
};
let calls:string[][]=[], estado={activo:false,reparar:false};
g.fetch=async (_url:string,options:{body:string})=>{
  const body=JSON.parse(options.body);
  calls.push([body.panel,body.accion]);
  return Response.json(body.accion==='comprobar_push'?estado:{activo:true});
};
assert.equal(await sincronizarAvisosPanel('cocina'),false);
assert.deepEqual(calls,[['cocina','comprobar_push']]);
estado={activo:false,reparar:true}; calls=[];
assert.equal(await sincronizarAvisosPanel('cocina'),true);
assert.deepEqual(calls,[['cocina','comprobar_push'],['cocina','registrar_push']]);
estado={activo:true,reparar:false}; calls=[];
assert.equal(await sincronizarAvisosPanel('barra'),true);
assert.deepEqual(calls,[['barra','comprobar_push']]);
sinSuscripcion=true; calls=[]; estado={activo:false,reparar:false};
assert.equal(await sincronizarAvisosPanel('cocina',false,undefined,'YQ'),false);
assert.equal(nuevas,0);
assert.equal(await sincronizarAvisosPanel('cocina',true,undefined,'YQ'),true);
assert.equal(nuevas,1);
assert.deepEqual(calls,[['cocina','comprobar_push'],['cocina','registrar_push']]);
permiso.permission='denied'; calls=[];
assert.equal(await sincronizarAvisosPanel('barra'),false);
assert.equal(calls.length,0);

const hooks:Record<string,(e:any)=>void>={};
let pending:Promise<unknown>|undefined;
const alerts:any[]=[];
const self={location:{origin:'https://example.test'},addEventListener:(k:string,fn:(e:any)=>void)=>hooks[k]=fn,registration:{showNotification:(title:string,opts:unknown)=>{alerts.push({title,opts});return Promise.resolve();}}};
runInNewContext(readFileSync(new URL('../public/service-worker.js',import.meta.url),'utf8'),{self,URL});
for(const p of ['cocina','barra']){
  const payload={title:'Nueva comanda',body:'Mesa 9',url:'/admin/'+p+'#comandas-camarero',tag:'q'+p};
  hooks.push({waitUntil:(x:Promise<unknown>)=>pending=x,data:{json:()=>payload}});
  await pending;
}
assert.deepEqual(alerts.map(x=>x.opts.data.url),['/admin/cocina#comandas-camarero','/admin/barra#comandas-camarero']);
console.log('Confirmación por estación, reparación y notificación sin pestaña: OK (simulación)');
