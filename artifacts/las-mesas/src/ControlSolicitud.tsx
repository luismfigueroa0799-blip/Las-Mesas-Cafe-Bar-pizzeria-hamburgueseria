import { useEffect, useRef, useState } from 'react';

const clave=import.meta.env.VITE_TURNSTILE_SITE_KEY?.trim();
type Widget={
  render:(elemento:HTMLElement,opciones:Record<string,unknown>)=>string;
  remove:(id:string)=>void;
};
let carga:Promise<Widget>|undefined;
function cargar(){
  return carga??=new Promise<Widget>((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async=true;
    script.onload=()=>{
      const api=(window as Window & {turnstile?:Widget}).turnstile;
      if (api) resolve(api);
      else reject();
    };
    script.onerror=()=>reject();
    document.head.appendChild(script);
  }).catch(error=>{carga=undefined;throw error;});
}

export function ControlSolicitud({accion}:{accion:'reserva'|'celebracion'}){
  const contenedor=useRef<HTMLDivElement>(null);
  const [fallo,setFallo]=useState(false);
  useEffect(()=>{
    const elemento=contenedor.current;
    if (!clave || !elemento) return;
    let activo=true;
    let retirar:(()=>void)|undefined;
    const mostrar=()=>cargar().then(api=>{
      if (!activo) return;
      const id=api.render(elemento,{sitekey:clave,action:accion,size:'flexible',
        callback:()=>setFallo(false),'error-callback':()=>setFallo(true)});
      retirar=()=>api.remove(id);
    }).catch(()=>{if(activo)setFallo(true);});
    const observador=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(entries=>{
      if (!entries.some(e=>e.isIntersecting)) return;
      observador?.disconnect();
      void mostrar();
    },{rootMargin:'250px'});
    if (observador) observador.observe(elemento);
    else void mostrar();
    return ()=>{activo=false;observador?.disconnect();retirar?.();};
  },[accion]);
  return <>
    <div hidden aria-hidden="true"><input name="sitioWeb" tabIndex={-1} autoComplete="off" /></div>
    {clave && <div ref={contenedor} />}
    {fallo && <p role="alert">No se pudo completar la verificación. Recarga la página o llama al 928 896 097.</p>}
  </>;
}

export function datosControl(datos:FormData){
  return {sitioWeb:datos.get('sitioWeb')??'',verificacion:datos.get('cf-turnstile-response')??undefined};
}

export function faltaControl(datos:FormData){
  return Boolean(clave && !datos.get('cf-turnstile-response'));
}
