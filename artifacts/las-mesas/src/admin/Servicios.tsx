import { useEffect, useState } from 'react';
import { Bike, Wifi } from 'lucide-react';

type Estado = {reparto:boolean; wifi:string|null; detectada:string|null};
export default function Servicios({token}:{token:string}) {
  const [estado,setEstado] = useState<Estado>();
  const [ocupado,setOcupado] = useState(false);
  const [mensaje,setMensaje] = useState('');
  async function consultar(body?:object, signal?:AbortSignal) {
    setOcupado(true);
    setMensaje('');
    try {
      const r=await fetch('/api/admin-opciones?vista=servicios',{
        method:body?'POST':'GET',cache:'no-store',signal,
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:body?JSON.stringify(body):undefined
      });
      const datos=await r.json();
      if(!r.ok || typeof datos.reparto!=='boolean') throw Error();
      setEstado(datos);
      if(body) setMensaje('Cambios guardados.');
    } catch {
      if(!signal?.aborted) {setEstado(undefined);setMensaje('No se pudo confirmar el estado. Pulsa Actualizar.');}
    } finally {if(!signal?.aborted)setOcupado(false);}
  }
  useEffect(()=>{
    const c=new AbortController();
    void consultar(undefined,c.signal);
    return ()=>c.abort();
  },[token]);
  const coincide=estado?.wifi && estado.wifi===estado.detectada;
  return <section style={{padding:'20px 0',margin:'0 auto',maxWidth:1050}} aria-label="Servicios de pedidos">
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12}}>
      <h2 style={{fontSize:21,fontWeight:700}}>Servicios de pedidos</h2>
      <button className="admin-boton admin-boton-claro" disabled={ocupado} onClick={()=>consultar()}>Actualizar</button>
    </div>
    <p role="status">{ocupado?'Comprobando…':mensaje}</p>
    {estado && <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,290px),1fr))',gap:16,marginTop:14}}>
      <article className="lm-servicio">
        <h3><Bike/> Reparto a domicilio</h3>
        <p>{estado.reparto?'Activo. La carta admite pedidos a domicilio.':'Pausado. Se mantienen los pedidos de recogida y mesa.'}</p>
        <button role="switch" aria-label="Reparto a domicilio" aria-checked={estado.reparto} disabled={ocupado} onClick={()=>{
          if(confirm(estado.reparto?'¿Pausar nuevos pedidos a domicilio?':'¿Hay repartidor disponible? Se admitirán nuevos pedidos a domicilio.')) void consultar({accion:'reparto',activo:!estado.reparto});
        }}>{estado.reparto?'Pausar reparto':'Activar reparto'}</button>
      </article>
      <article className="lm-servicio">
        <h3><Wifi/> Acceso a mesas</h3>
        <p>{estado.wifi?'Acceso limitado a '+estado.wifi:'Sin restricción de red. Registra la wifi de clientes desde el local.'}</p>
        <p>IP actual · {estado.detectada || 'No disponible'} {coincide?' · Coincide':''}</p>
        <div>
          {!coincide && <button disabled={ocupado||!estado.detectada} onClick={()=>{
            if(confirm('¿Estás en la wifi de clientes, sin VPN? Solo se aceptarán mesas desde '+estado.detectada+'. Si cambia la IP tendrás que registrarla de nuevo.')) void consultar({accion:'registrar_wifi',confirmar:estado.detectada});
          }}>{estado.wifi?'Cambiar wifi del local':'Registrar wifi del local'}</button>}
          {estado.wifi && <button disabled={ocupado} onClick={()=>{if(confirm('¿Permitir pedidos de mesa desde cualquier red?')) void consultar({accion:'quitar_wifi',confirmar:true});}}>Quitar restricción</button>}
        </div>
      </article>
    </div>}
  </section>;
}
