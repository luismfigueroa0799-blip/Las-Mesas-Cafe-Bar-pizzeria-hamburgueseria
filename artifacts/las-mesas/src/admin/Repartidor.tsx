import Login from './Login';
import { useEffect, useState } from 'react';
import './repartidor.css';

type Pedido = {id:number; codigo:string; direccion?:string; estado:string; aceptado?:string};
const secciones=['Pendientes','En reparto','Entregados'];
const seccion=(p:Pedido)=>p.estado==='entregado'?2:p.aceptado?1:0;

async function solicitar(accion:string, datos:Record<string,unknown>={}) {
  const res=await fetch('/api/admin-productos?vista=repartos',{
    method:'POST', cache:'no-store', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({accion,...datos}),
  });
  const cuerpo=await res.json();
  if (!res.ok) throw Error(cuerpo.error || 'Revisa tu conexión.');
  return cuerpo;
}

function Ruta({id}:{id:number}) {
  const [compartir,setCompartir]=useState(false);
  const [mensaje,setMensaje]=useState('');
  useEffect(()=>{
    if (!compartir) return;
    if (!navigator.geolocation) {setMensaje('GPS no disponible.');return;}
    let activo=true;
    let ocupado=false;
    function enviar() {
      if (ocupado || document.hidden) return;
      ocupado=true;
      navigator.geolocation.getCurrentPosition(async ({coords})=>{
        if (!activo) return;
        try {
          await solicitar('posicion',{id,lat:coords.latitude,lon:coords.longitude});
          setMensaje('Ubicación compartida. Mantén este panel abierto.');
        } catch {setMensaje('No se pudo actualizar la ubicación.');}
        finally {ocupado=false;}
      },()=>{ocupado=false;setMensaje('Revisa el permiso de ubicación y la señal GPS.');},
      {enableHighAccuracy:true,maximumAge:3000,timeout:10000});
    }
    enviar();
    const reloj=window.setInterval(enviar,5000);
    return ()=>{activo=false;window.clearInterval(reloj);};
  },[id,compartir]);
  return <>
    <button aria-pressed={compartir} onClick={()=>setCompartir(!compartir)}>
      {compartir?'Pausar ubicación':'Compartir ubicación con el cliente'}
    </button>
    {compartir && <p role="status">{mensaje || 'Buscando señal GPS…'}</p>}
  </>;
}

export default function Repartidor(){
  const [autorizado,setAutorizado]=useState<boolean|null>(null);
  const [pedidos,setPedidos]=useState<Pedido[]>([]);
  const [clave,setClave]=useState('');
  const [error,setError]=useState('');
  const [aviso,setAviso]=useState('');
  const [tab,setTab]=useState(0);
  const [ocupado,setOcupado]=useState(false);
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    let activo=true;
    let reloj:number;
    async function cargar(){
      try {
        const res=await fetch('/api/admin-login?panel=repartidor',{cache:'no-store'});
        if (!activo) return;
        if ([401,403].includes(res.status)){setAutorizado(false);setPedidos([]);return;}
        if (!res.ok || !(await res.json()).device_authorized) throw Error('No se pudo verificar el móvil.');
        const datos=await solicitar('lista');
        if (!activo) return;
        setAutorizado(true);
        setClave(datos.clave);
        setPedidos(datos.pedidos);
        setError('');
      } catch(e){if(activo)setError(e instanceof Error?e.message:'Reintentando conexión…');}
      if(activo) reloj=window.setTimeout(cargar,5000);
    }
    void cargar();
    return ()=>{activo=false;window.clearTimeout(reloj);};
  },[revision]);
  async function cambiar(p:Pedido){
    if(ocupado)return;
    setOcupado(true);
    try {
      await solicitar(p.aceptado?'entregar':'aceptar',{id:p.id});
      setTab(p.aceptado?2:1);
      setAviso(p.aceptado?'Entrega confirmada.':'Pedido aceptado. Activa la ubicación para compartir tu ruta.');
    }catch(e){setAviso(e instanceof Error?e.message:'No se pudo actualizar.');}
    finally{setOcupado(false);setRevision(n=>n+1);}
  }
  async function activar(){
    try{
      if(!clave || !('Notification' in window) || !('serviceWorker' in navigator)) throw Error('Avisos no disponibles en este móvil.');
      if(await Notification.requestPermission()!=='granted') throw Error('Activa las notificaciones del navegador.');
      await navigator.serviceWorker.register('/service-worker.js');
      const registro=await navigator.serviceWorker.ready;
      const suscripcion=await registro.pushManager.getSubscription() ||
        await registro.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:clave});
      await solicitar('avisos',{suscripcion:suscripcion.toJSON()});
      setAviso('Avisos activados.');
    }catch(e){setAviso(e instanceof Error?e.message:'Error al activar avisos.');}
  }
  if(autorizado===false)return <Login destino="/admin/repartidor"/>;
  const visibles=pedidos.filter(p=>seccion(p)===tab);
  return <main className="repartidor">
    <header>Las Mesas Café Bar<h1>Repartidor</h1></header>
    {error && <p role="alert">{error}</p>}
    {autorizado===null && !error && <p>Comprobando acceso…</p>}
    {autorizado && <>
      <button onClick={activar}>Activar avisos de reparto</button>
      <nav>{secciones.map((nombre,i)=><button key={nombre} aria-pressed={tab===i}
        onClick={()=>setTab(i)}>{nombre} ({pedidos.filter(p=>seccion(p)===i).length})</button>)}</nav>
      {aviso && <p role="status">{aviso}</p>}
      {!visibles.length && <p>Sin pedidos en esta sección.</p>}
      {pedidos.map(p=><article key={p.id} hidden={seccion(p)!==tab}>
        <h2>Pedido {p.codigo} · Pagado</h2>
        {seccion(p)===1 && <>
          <p>{p.direccion || 'Consulta la dirección con Barra.'}</p>
          {p.direccion && <a target="_blank" rel="noreferrer" href={'https://www.google.com/maps/dir/?api=1&destination='+encodeURIComponent(p.direccion)}>Abrir ruta</a>}
          <Ruta id={p.id}/>
        </>}
        {seccion(p)!==2 && <button disabled={ocupado} onClick={()=>void cambiar(p)}>
          {p.aceptado?'Marcar entregado':'Aceptar reparto'}
        </button>}
      </article>)}
    </>}
  </main>;
}
