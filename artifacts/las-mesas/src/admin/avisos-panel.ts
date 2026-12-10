import { useEffect, useRef } from 'react';
type Panel = 'cocina' | 'barra';

export async function sincronizarAvisosPanel(panel:Panel, conservarPreferencia=false, signal?:AbortSignal, clavePublica=''):Promise<boolean>{
  if(!('serviceWorker' in navigator)||!('Notification' in window)||!('PushManager' in window)||Notification.permission!=='granted')return false;
  const registro=await navigator.serviceWorker.register('/service-worker.js',{scope:'/'});
  let suscripcion=await registro.pushManager.getSubscription();
  if(!suscripcion&&conservarPreferencia&&clavePublica&&!signal?.aborted){
    const base=clavePublica.replace(/-/g,'+').replace(/_/g,'/');
    const bytes=Uint8Array.from(atob(base.padEnd(Math.ceil(base.length/4)*4,'=')),x=>x.charCodeAt(0));
    const key=new ArrayBuffer(bytes.length);
    new Uint8Array(key).set(bytes);
    suscripcion=await registro.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
  }
  if(!suscripcion||signal?.aborted)return false;
  const datosSuscripcion=suscripcion.toJSON();
  const llamada=async (accion:'comprobar_push'|'registrar_push')=>{
    const respuesta=await fetch('/api/admin-productos',{
      method:'POST',credentials:'same-origin',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({accion,panel,subscription:datosSuscripcion}),
    });
    if(!respuesta.ok)throw new Error('No se pudieron comprobar los avisos de este dispositivo.');
    return respuesta.json();
  };
  const registroPanel=await llamada('comprobar_push');
  if(registroPanel.activo===true)return true;
  // Repair only a verified browser subscription already meant for this station,
  // or an explicit prior opt-in stored by Barra. Never copy a different station.
  if((registroPanel.reparar||conservarPreferencia)&&!signal?.aborted){
    return (await llamada('registrar_push')).activo===true;
  }
  return false;
}

const preferencia=(panel:Panel)=>'lasmesas-'+panel+'-push';
function leerPreferencia(panel:Panel):string|null{
  try{return localStorage.getItem(preferencia(panel));}catch{return null;}
}
export function guardarPreferenciaAvisos(panel:Panel,activo:boolean){
  try{localStorage.setItem(preferencia(panel),activo?'activo':'inactivo');}catch{/* sin persistencia */}
}

export function useRecuperarAvisos(panel:Panel,token:string,clave:string,
  setActivo:(value:boolean)=>void,setMensaje:(value:string)=>void){
  const manual=useRef(false);
  const peticion=useRef<AbortController|null>(null);
  useEffect(()=>{
    if(!token)return;
    const refrescar=()=>{
      if(document.hidden||manual.current||peticion.current)return;
      const preferenciaActual=leerPreferencia(panel);
      if(preferenciaActual==='inactivo')return;
      const ctrl=new AbortController();
      peticion.current=ctrl;
      void sincronizarAvisosPanel(panel,preferenciaActual==='activo',ctrl.signal,clave).then(activo=>{
        if(ctrl.signal.aborted)return;
        setActivo(activo);
        if(activo)guardarPreferenciaAvisos(panel,true);
      }).catch(()=>{
        if(!ctrl.signal.aborted&&preferenciaActual==='activo')setMensaje('No se pudieron comprobar los avisos. Revisa la conexión y vuelve a abrir el panel.');
      }).finally(()=>{
        if(peticion.current===ctrl)peticion.current=null;
      });
    };
    refrescar();
    document.addEventListener('visibilitychange',refrescar);
    const interval=window.setInterval(refrescar,60_000);
    return ()=>{
      document.removeEventListener('visibilitychange',refrescar);
      window.clearInterval(interval);
      peticion.current?.abort();
      peticion.current=null;
    };
  },[panel,token,clave,setActivo,setMensaje]);
  return {
    comenzar:()=>{manual.current=true;peticion.current?.abort();peticion.current=null;},
    terminar:()=>{manual.current=false;},
  };
}
