import { useEffect, useState } from 'react';
import './seguimiento.css';

type Estado = {codigo:string; estado:string; aceptado?:string; posicion?:[number,number]};
const pasos = ['Pago confirmado','En preparación','Listo para salir','Pendiente de motero','En camino','Entregado'];

export function recuperarSeguimiento() {
  try { return localStorage.getItem('lm-seguimiento') || ''; } catch { return ''; }
}

export function guardarSeguimiento(token:string) {
  try { localStorage.setItem('lm-seguimiento',token); } catch { /* La vista abierta conserva el enlace. */ }
}

function Mapa({punto}: {punto:[number,number]}) {
  const [lat,lon] = punto;
  const [destino,setDestino] = useState<[number,number]>();
  const [fallo,setFallo] = useState(false);
  function calcularLlegada() {
    if (!navigator.geolocation) {setFallo(true);return;}
    navigator.geolocation.getCurrentPosition(({coords})=>{
      setDestino([coords.latitude,coords.longitude]);
      setFallo(false);
    },()=>setFallo(true),{timeout:10000});
  }
  const km = destino ? Math.hypot((lat-destino[0])*111,(lon-destino[1])*111*Math.cos(lat*Math.PI/180)) : null;
  const caja = [lon-.008,lat-.006,lon+.008,lat+.006].join(',');
  return <>
    <iframe referrerPolicy="no-referrer" title="Última ubicación del repartidor"
    src={'https://www.openstreetmap.org/export/embed.html?bbox='+caja+'&layer=mapnik&marker='+lat+','+lon} />
    {km===null ? <button className="lm-seguir" onClick={calcularLlegada}>Estimar llegada a mi ubicación</button> :
      <p>{km<.15?'Cerca de ti':Math.ceil(km*4)+' min aprox. hasta tu ubicación'} · Estimación en línea recta, sin tráfico</p>}
    {fallo && <p>No se pudo consultar tu ubicación.</p>}
  </>;
}

export default function Seguimiento({token, completo=false}:{token:string; completo?:boolean}) {
  const [pedido,setPedido] = useState<Estado>();
  const [error,setError] = useState('');
  useEffect(() => {
    if (!/^[a-f0-9]{64}$/.test(token)) { setError('Abre el enlace privado de tu pedido.'); return; }
    const control = new AbortController();
    let reloj:number;
    async function consultar() {
      try {
        const res = await fetch('/api/admin-productos?vista=repartos', {
          method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({accion:'seguir',token}),signal:control.signal,cache:'no-store'
        });
        const datos = await res.json();
        if (control.signal.aborted) return;
        if (!res.ok) throw Error(datos.error || 'No se pudo consultar el pedido.');
        setPedido(datos);
        setError('');
        if (datos.estado === 'entregado') {
          if (recuperarSeguimiento()===token) guardarSeguimiento('');
          return;
        }
        if (completo) guardarSeguimiento(token);
      } catch (e) {
        if (control.signal.aborted) return;
        setError(e instanceof Error ? e.message : 'Reintentando conexión…');
      }
      reloj = window.setTimeout(consultar,completo ? 5000 : 20000);
    }
    void consultar();
    return () => {control.abort();window.clearTimeout(reloj);};
  },[token,completo]);
  const estado=pedido?.estado;
  const indice = estado==='entregado'?5:estado==='en_reparto'?(pedido?.aceptado?4:3):
    estado==='listo'?2:estado==='preparando'||estado==='confirmado'?1:0;
  if (!completo) return pedido && indice<5 && !error ?
    <a className="lm-seguir lm-flotante" href={'/seguimiento#'+token}>{pasos[indice]} · Ver seguimiento →</a> : null;
  return <main className="lm-ruta"><article>
    <header>Las Mesas Café Bar · {pedido?.codigo || 'Tu pedido'}</header>
    {error && <p role="alert">{error}</p>}
    {!pedido ? <p>Consultando el pedido…</p> : <>
      <h1 aria-live="polite">{pasos[indice]}</h1>
      {indice===4 && (pedido.posicion && !error ? <>
        <Mapa punto={pedido.posicion} />
        <small>Última ubicación compartida · Actualización cada 5 segundos</small>
      </> : <p>Esperando ubicación del repartidor…</p>)}
      {indice===5 && <p>¡Buen provecho! Tu entrega ha finalizado.</p>}
      <ol>{pasos.map((nombre,i)=><li key={nombre} aria-current={i===indice?'step':undefined}>
        <b>{i<indice?'✓':i+1}</b>{nombre}
      </li>)}</ol>
    </>}
    <a className="lm-seguir" href="/#carta">Volver a la carta</a>
  </article></main>;
}
