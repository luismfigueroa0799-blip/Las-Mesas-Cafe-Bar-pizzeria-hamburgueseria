import { useEffect, useState } from 'react';
import { ArrowLeft, ReceiptText } from 'lucide-react';
import './jornada-diaria.css';
import './historial-facturas.css';

const TABS = { facturas:'Facturas registradas', pedidos:'Pedidos y comandas', cobros:'Cobros' } as const;
type Vista = keyof typeof TABS;
type Fila = { origen:string; referencia:string; codigo:string; jornada:string; instante:string;
  importe_cent:number; factura?:string; metodo?:string; estado?:string; tipo?:string };
const euros = new Intl.NumberFormat('es-ES',{style:'currency',currency:'EUR'});
const hora = new Intl.DateTimeFormat('es-ES',{timeZone:'Atlantic/Canary',dateStyle:'short',timeStyle:'short'});
const metodos:Record<string,string> = {efectivo:'Efectivo',terminal:'Tarjeta en local',credito_web:'Tarjeta en web'};
const canales:Record<string,string> = {mesa:'Mesa',para_llevar:'Para llevar',delivery:'Domicilio',domicilio:'Domicilio',pickup:'Recogida',recogida:'Recogida',recogida_local:'Recogida',takeaway:'Recogida',local:'Recogida'};
export default function HistorialFacturas(){
  const [vista,setVista]=useState<Vista>('facturas');
  const [desde,setDesde]=useState('');
  const [hasta,setHasta]=useState('');
  const [pagina,setPagina]=useState(1);
  const [intento,actualizar]=useState(0);
  const [resultado,setResultado]=useState<{clave:string;filas:Fila[];hayMas:boolean;error?:string}>();
  const params=new URLSearchParams({vista:'jornada',historial:vista,pagina:String(pagina)});
  if(desde)params.set('desde',desde);if(hasta)params.set('hasta',hasta);
  const url='/api/admin-productos?'+params;
  const clave=url+'#'+intento;
  const invalido=Boolean(desde&&hasta&&desde>hasta);
  useEffect(()=>{
    if(invalido)return;
    const ctrl=new AbortController();
    fetch(url,{credentials:'same-origin',cache:'no-store',signal:ctrl.signal}).then(async res=>{
      const data=await res.json().catch(()=>({}));
      if(!res.ok||!Array.isArray(data.filas))throw Error(data.preparar?'Primero prepara el registro de jornadas en Cierre del día.':data.error||'No se pudo consultar el historial.');
      if(!ctrl.signal.aborted)setResultado({clave,filas:data.filas,hayMas:data.hayMas===true});
    }).catch(e=>{if(!ctrl.signal.aborted)setResultado({clave,filas:[],hayMas:false,error:e instanceof Error?e.message:'No se pudo consultar el historial.'});});
    return ()=>ctrl.abort();
  },[url,clave,invalido]);
  const datos=resultado?.clave===clave?resultado:undefined;
  return <main className="jornada historial">
    <a className="historial-volver" href="/admin"><ArrowLeft size={17}/> Administración</a>
    <header><div><small>LAS MESAS · ADMINISTRACIÓN</small><h1><ReceiptText size={28}/> Facturas</h1>
      <p>Historial de ventas del local, de la más reciente a la más antigua.</p></div><a href="/admin/jornada">Ir a Cierre del día</a></header>
    <nav className="jornada-tabs" aria-label="Tipo de registro">{(Object.keys(TABS) as Vista[]).map(t=>
      <button key={t} aria-pressed={t===vista} onClick={()=>{setVista(t);setPagina(1);}}>{TABS[t]}</button>)}</nav>
    <section className="jornada-tarjeta">
      <div className="historial-filtros">
        <label>Desde <input type="date" value={desde} onChange={e=>{setDesde(e.target.value);setPagina(1);}}/></label>
        <label>Hasta <input type="date" value={hasta} onChange={e=>{setHasta(e.target.value);setPagina(1);}}/></label>
        <button onClick={()=>{setDesde('');setHasta('');setPagina(1);actualizar(n=>n+1);}}>Ver todas las fechas</button>
      </div>
      <p className="jornada-nota">Cada jornada va de 05:00 a 05:00, hora canaria.</p>
    </section>
    {vista==='facturas'&&<p className="jornada-nota">Aquí aparecen las facturas vinculadas a un cobro desde Cierre del día. Esta pantalla no emite facturas ni importa las de la caja.</p>}
    {invalido ? <p role="alert" className="jornada-error">La fecha «Desde» no puede ser posterior a «Hasta».</p>
      : !datos ? <p role="status">Cargando historial…</p>
      : datos.error ? <div role="alert" className="jornada-tarjeta"><p>{datos.error}</p><button onClick={()=>actualizar(n=>n+1)}>Reintentar</button></div>
      : <section className="jornada-tarjeta" aria-label={TABS[vista]}>
        {datos.filas.length===0 ? <p>No hay registros para estas fechas.</p> :
          <ol className="historial-lista">{datos.filas.map(f=><li key={f.origen+':'+f.referencia}>
            <div><strong>{vista==='facturas'?f.factura:f.codigo}</strong><small>{hora.format(new Date(f.instante))} · Jornada {f.jornada}</small></div>
            <div><strong>{euros.format(f.importe_cent/100)}</strong>
              {vista==='facturas'?<small>Pedido: {f.codigo}</small>:<small>{f.factura?'Factura '+f.factura:'Sin factura registrada'}</small>}
            </div>
            <span>{vista==='pedidos'?[(f.origen==='camarero'?'Camarero':canales[f.tipo??'']??'Pedido web'),f.metodo?(metodos[f.metodo]??f.metodo):f.estado].filter(Boolean).join(' · '):(metodos[f.metodo??'']??f.metodo??'')}</span>
          </li>)}</ol>}
        {(pagina>1||datos.hayMas)&&<div className="historial-paginas">
          <button disabled={pagina===1} onClick={()=>setPagina(n=>n-1)}>Anterior</button>
          <span>Página {pagina}</span><button disabled={!datos.hayMas||pagina>=10000} onClick={()=>setPagina(n=>n+1)}>Siguiente</button>
        </div>}
      </section>}
  </main>;
}
