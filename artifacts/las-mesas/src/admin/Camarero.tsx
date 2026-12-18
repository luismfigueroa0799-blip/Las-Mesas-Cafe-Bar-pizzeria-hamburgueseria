import { diaOperativo } from './dia-operativo';
import { useState, useEffect, useRef, useCallback } from 'react';
import Login from './Login';
import ProductOptionsModal from '@/ProductOptionsModal';
import { CATEGORIES, type OptionGroup } from '@/products';
import type { CartOpcion } from '@/CartContext';
import InstalarPanel from './InstalarPanel';
import TicketBarra, { type DatosTicketBarra } from './TicketBarra';
import './camarero.css';

type Panel = 'camarero' | 'barra' | 'cocina' | 'admin';
type Articulo = {id:string; nombre:string; estacion:'barra'|'cocina'; precioCent:number; categoriaId?:number|null; optionGroups?:OptionGroup[]};
type ItemTomado = Articulo & {clave:string;cantidad:number;opciones:CartOpcion[];nota:string};
type DetalleComanda = {opciones?:{nombre:string}[];nota?:string};
type Comanda = {id:string; mesa:number|null; lineas:(Partial<Articulo>&DetalleComanda&{nombre:string;cantidad:number})[]; total_cent:number; solo_ticket?:boolean; lista_para_entrega?:boolean; cobrada?:boolean; ticket_barra?:{ totalCent:number; lineas:{nombre:string;cantidad:number;precioCent?:number;opciones:string[];nota?:string}[] }; cocina_listo?:boolean|null; barra_listo?:boolean|null; servida_en:string|null; creada_en:string};
const normalizarCarta=(s:string)=>s.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim();
const categoriaDe=(p:Articulo)=>{
  const id=Number(p.categoriaId);
  if(id===1||id===2)return 'Hamburguesas';
  const real=CATEGORIES.find(c=>c.id===id&&id!==15);
  return real?.name??(p.estacion==='barra'?'Otras bebidas':'Otros productos');
};
const categoriaIcono=(s:string)=>(({ 'Hamburguesas':'🍔','Pizzas':'🍕','Papas':'🍟','Cervezas':'🍺','Refrescos, aguas y zumos':'🥤','Cafés e infusiones':'☕','Vinos':'🍷','Perritos':'🌭','Platos combinados':'🍽️','Pan de ajo':'🥖','Bocadillos calientes':'🥪','Sándwiches calientes':'🥪'} as Record<string,string>)[s]??'▦');
const mesas=Array.from({length:9},(_,i)=>i+1);
const euros=new Intl.NumberFormat('es-ES',{style:'currency',currency:'EUR'});
const moneda=(n:number)=>euros.format(n/100);
const llevar=-1; // local draft key only; the database receives no table for takeaway
const mesaLabel=(n:number|null)=>n===null||n===llevar?'Para llevar':'Mesa '+String(n).padStart(2,'0');
const fecha=new Intl.DateTimeFormat('es-ES',{timeZone:'Atlantic/Canary',hour:'2-digit',minute:'2-digit'});
const finalizada=(r:Comanda)=>Boolean(r.servida_en)&&r.cobrada===true;
const pendienteCobro=(r:Comanda)=>r.cobrada===false&&Boolean(r.servida_en||r.lista_para_entrega);
const listo=(r:Comanda)=>r.cocina_listo!==false&&r.barra_listo!==false;
const endpoint=(panel:Panel)=>'/api/admin-productos?vista=comandas&panel='+panel;
const pendingKey='lm-camarero-comanda-por-confirmar-v1';
type Pendiente={accion:'enviar'; id:string; mesa:number|null; servicio?:'para_llevar'; lineas:{id:string; cantidad:number; optionIds?:string[]; nota?:string}[]};
function leerPendiente():Pendiente|null{
  try{const x=JSON.parse(localStorage.getItem(pendingKey)||'null');return x?.accion==='enviar'&&(mesas.includes(x.mesa)||(x.mesa===null&&x.servicio==='para_llevar'))&&Array.isArray(x.lineas)?x:null;}catch{return null;}
}
function persistirPendiente(x:Pendiente|null){
  try{if(x)localStorage.setItem(pendingKey,JSON.stringify(x));else localStorage.removeItem(pendingKey);}catch{/* dentro de la sesión permanece en memoria */}
}
class ErrorComanda extends Error{
  status:number;
  constructor(message:string,status:number){super(message);this.status=status;}
}
async function request(path:string,body?:unknown){
  const res=await fetch(path,{cache:'no-store',credentials:'same-origin',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await res.json().catch(()=>({}));
  if(!res.ok)throw new ErrorComanda(data.error||'No se pudo completar la operación.',res.status);
  return data;
}
type AvisoMesa={id:string;mesa:number|null;intervalo:number};
function AvisosCobroComanda({avisos,sonoro=false}:{avisos:AvisoMesa[];sonoro?:boolean}){
  const audio=useRef<AudioContext|null>(null);
  const [activo,setActivo]=useState(false),[error,setError]=useState(false);
  const ultimo=useRef(new Map<string,number>());
  const clave=avisos.map(x=>x.id+':'+x.intervalo).sort().join('|');
  function sonar(ctx:AudioContext){
    const tono=ctx.createOscillator(),volumen=ctx.createGain(),inicio=ctx.currentTime;
    tono.frequency.setValueAtTime(740,inicio);
    tono.frequency.setValueAtTime(520,inicio+0.22);
    volumen.gain.setValueAtTime(0.13,inicio);
    volumen.gain.exponentialRampToValueAtTime(0.001,inicio+0.55);
    tono.connect(volumen);volumen.connect(ctx.destination);
    tono.onended=()=>{tono.disconnect();volumen.disconnect();};
    tono.start();tono.stop(inicio+0.56);
  }
  useEffect(()=>{
    if(!activo||!audio.current||audio.current.state!=='running')return;
    if(avisos.some(x=>(ultimo.current.get(x.id)??0)<x.intervalo))sonar(audio.current);
    ultimo.current=new Map(avisos.map(x=>[x.id,x.intervalo]));
  },[activo,clave,avisos]);
  useEffect(()=>()=>{const ctx=audio.current;if(ctx&&ctx.state!=='closed')void ctx.close().catch(()=>{});},[]);
  const mesasPendientes=[...new Set(avisos.map(x=>x.mesa))].sort((a,b)=>(a??10)-(b??10));
  async function activar(){
    try{
      const ctx=audio.current??new AudioContext();audio.current=ctx;
      await ctx.resume();sonar(ctx);ultimo.current=new Map(avisos.map(x=>[x.id,x.intervalo]));
      setActivo(true);setError(false);
    }catch{setError(true);}
  }
  return <div>{sonoro&&<button type="button" className="cm-alt" aria-pressed={activo}
    onClick={()=>activo?setActivo(false):void activar()}>{activo?'Sonido de cobros activo':'Activar sonido de cobros'}</button>}
    {error&&<p role="status">No se pudo activar el sonido de cobros.</p>}
    {!!mesasPendientes.length&&<p key={clave} className="cm-aviso" role="alert">Falta cobrar: {mesasPendientes.map(mesaLabel).join(', ')}.</p>}
  </div>;
}
function useComandas(panel:Panel, enviar:typeof request=request){
  const [rows,setRows]=useState<Comanda[]>([]),[error,setError]=useState(''),[cargando,setCargando]=useState(true);
  const [avisosCobro,setAvisosCobro]=useState<AvisoMesa[]>([]);
  const mounted=useRef(false),active=useRef(false);
  const refresh=useCallback(async()=>{
    if(active.current)return;
    active.current=true;
    try{const r=await enviar(endpoint(panel));if(mounted.current){setRows(Array.isArray(r.comandas)?r.comandas:[]);setAvisosCobro(Array.isArray(r.avisosCobro)?r.avisosCobro:[]);setError('');}}
    catch(e){if(mounted.current)setError(e instanceof Error?e.message:'No se pudo actualizar.');}
    finally{active.current=false;if(mounted.current)setCargando(false);}
  },[panel,enviar]);
  useEffect(()=>{
    mounted.current=true;
    void refresh();
    const interval=window.setInterval(()=>{if(!document.hidden)void refresh();},6000);
    const visible=()=>{if(!document.hidden)void refresh();};
    document.addEventListener('visibilitychange',visible);
    return ()=>{mounted.current=false;active.current=false;clearInterval(interval);document.removeEventListener('visibilitychange',visible);};
  },[refresh]);
  return {rows,error,cargando,refresh,avisosCobro};
}
function datosTicket(r:Comanda):DatosTicketBarra|null{
  const datos=r.ticket_barra;
  return datos?{referencia:r.id.slice(0,8).toUpperCase(),momento:fecha.format(new Date(r.creada_en)),servicio:mesaLabel(r.mesa),origen:'Camarero',total:Number.isSafeInteger(datos.totalCent)?datos.totalCent/100:null,pago:r.cobrada===true?'Cobrado':r.cobrada===false?'Pendiente de cobro en Caja':'Cobro sin verificar',lineas:datos.lineas.map(l=>({nombre:l.nombre,cantidad:l.cantidad,precio:typeof l.precioCent==='number'&&Number.isSafeInteger(l.precioCent)?l.precioCent/100:null,subtotal:typeof l.precioCent==='number'&&Number.isSafeInteger(l.precioCent)?l.precioCent*l.cantidad/100:null,opciones:l.opciones,nota:l.nota}))}:null;
}
function Ronda({row,panel,onAction,busy,onTicket,onCobro}: {row:Comanda;panel:Panel;onAction:(r:Comanda)=>void;busy:boolean;onTicket?:(r:Comanda)=>void;onCobro?:(r:Comanda)=>void}){
  const propia=panel==='cocina'?row.cocina_listo:row.barra_listo;
  const esEstacion=panel==='cocina'||panel==='barra';
  return <article className="cm-ronda">
    <strong>{mesaLabel(row.mesa)} · {fecha.format(new Date(row.creada_en))} {(esEstacion||panel==='admin')&&<span className="cm-origen">Camarero</span>}</strong>
    <p>{finalizada(row)?'Finalizada':row.servida_en?'Servida':esEstacion?(propia||row.solo_ticket?'Lista':'Pendiente'):listo(row)?'Lista para servir':'En preparación'}</p>
    {(esEstacion||panel==='admin')&&<p><strong>{row.cobrada===true?'Cobrado':row.cobrada===false?'Pendiente de cobro':'Cobro sin verificar'}</strong></p>}
    <ul>{row.lineas.map((x,i)=><li key={i}><span>{x.cantidad} × {x.nombre}</span>{!!x.opciones?.length&&<div><small>{x.opciones.map(o=>o.nombre).join(' · ')}</small></div>}{x.nota&&<div><small>Nota: {x.nota}</small></div>}</li>)}</ul>
    {panel==='camarero'&&!row.servida_en&&<div aria-live="polite">
      {row.cocina_listo===true&&<strong>Recoge la comida en Cocina. </strong>}
      {row.barra_listo===true&&<strong>Recoge las bebidas en Barra.</strong>}
    </div>}
    {row.solo_ticket&&<p>Comida lista · sin bebidas de Barra.</p>}
    {panel==='barra'&&row.ticket_barra&&row.cobrada===true&&onTicket&&<button type="button" className="cm-alt" onClick={()=>onTicket(row)}>Imprimir ticket</button>}
    {panel==='barra'&&row.ticket_barra&&row.cobrada===false&&onCobro&&<button type="button" className="cm-primary" disabled={busy} onClick={()=>onCobro(row)}>{row.servida_en?'Registrar cobro recibido':'Confirmar entrega y cobro'}</button>}
    {!esEstacion&&<p><b>{moneda(row.total_cent)}</b>{' · La comanda no registra cobros'}</p>}
    {((esEstacion&&propia===false)||(panel==='camarero'&&!row.servida_en&&listo(row)))&&
      <button type="button" className="cm-primary" disabled={busy} onClick={()=>onAction(row)}>{esEstacion?'Marcar lista':'Marcar servida'}</button>}
  </article>;
}
export function ComandasPanel({panel, independiente=false, oculto=false, gestion=false, vistaDia, onNueva}: {panel:'admin'|'cocina'|'barra';independiente?:boolean;oculto?:boolean;gestion?:boolean;vistaDia?:'hoy'|'anteriores';onNueva?:()=>void}){
  const enviar=useCallback((path:string,body?:unknown)=>request(path+(gestion&&panel==='cocina'?'&gestion=1':''),body),[gestion,panel]);
  const {rows,error,cargando,refresh,avisosCobro}=useComandas(panel,enviar);
  const [filtroComandas,setFiltroComandas]=useState<'activas'|'finalizadas'>('activas');
  const [busy,setBusy]=useState(false),[aviso,setAviso]=useState('');
  const [nueva,setNueva]=useState('');
  const [cobrando,setCobrando]=useState<Comanda|null>(null),[metodo,setMetodo]=useState('efectivo'),[confirmado,setConfirmado]=useState(false);
  const cobroBloqueado=useRef(false);
  const [ticketBarra,setTicketBarra]=useState<DatosTicketBarra|null>(null);
  const [ticketCobrado,setTicketCobrado]=useState<DatosTicketBarra|null>(null);
  const vistas=useRef<Set<string>|null>(null);
  const temporizador=useRef<number|null>(null);
  const seccion=useRef<HTMLElement|null>(null);
  useEffect(()=>{
    const desplazar=()=>{if (!oculto&&window.location.hash==='#comandas-camarero')seccion.current?.scrollIntoView({block:'start'});};
    desplazar();
    window.addEventListener('hashchange',desplazar);
    return ()=>window.removeEventListener('hashchange',desplazar);
  },[oculto]);
  useEffect(()=>{
    if(panel==='admin'||cargando||error)return;
    const vistos=vistas.current;
    if(!vistos){vistas.current=new Set(rows.map(r=>r.id));return;}
    const nuevas=rows.filter(r=>!vistos.has(r.id)&&!r.solo_ticket&&!finalizada(r));
    rows.forEach(r=>vistos.add(r.id));
    if(!nuevas.length)return;
    setNueva(nuevas.length===1?`Nueva comanda · ${mesaLabel(nuevas[0].mesa)}`:`${nuevas.length} comandas nuevas`);
    onNueva?.();
    if(temporizador.current)window.clearTimeout(temporizador.current);
    temporizador.current=window.setTimeout(()=>setNueva(''),12000);
  },[rows,cargando,error,panel,onNueva]);
  useEffect(()=>()=>{if(temporizador.current)window.clearTimeout(temporizador.current);},[]);

  async function marcar(r:Comanda){
    if(busy)return;
    setBusy(true);setAviso('');
    try{await enviar(endpoint(panel),{accion:'listo',id:r.id});await refresh();}
    catch(e){setAviso(e instanceof Error?e.message:'No se pudo actualizar.');}
    finally{setBusy(false);}
  }
  async function confirmarCobro(){
    if(!cobrando||!confirmado||cobroBloqueado.current)return;
    cobroBloqueado.current=true;setBusy(true);setAviso('');
    try{
      const resultado=await enviar(endpoint('barra'),{accion:'confirmar_entrega_cobro',id:cobrando.id,metodo,confirmado:true});
      if(resultado.ok!==true)throw new Error('No se pudo confirmar que el cobro quedó guardado.');
      setTicketCobrado(datosTicket({...cobrando,cobrada:true}));
      setCobrando(null);
      await refresh();
    }
    catch(e){setAviso(e instanceof Error?e.message:'No se pudo registrar el cobro.');}
    finally{cobroBloqueado.current=false;setBusy(false);}
  }
  const hoy=diaOperativo(new Date());
  const jornada=vistaDia?rows.filter(r=>(diaOperativo(new Date(r.creada_en))===hoy)===(vistaDia==='hoy')):rows;
  const activas=jornada.filter(r=>!finalizada(r));
  const finalizadas=jornada.filter(finalizada);
  const pendientesCobro=activas.filter(pendienteCobro);
  const visibles=filtroComandas==='finalizadas'?finalizadas:activas.filter(r=>!pendienteCobro(r));
  const pintarRonda=(r:Comanda)=><Ronda key={r.id} row={r} panel={panel} busy={busy} onAction={r=>void marcar(r)}
    onCobro={r=>{setAviso('');setMetodo('efectivo');setConfirmado(false);setCobrando(r);}}
    onTicket={r=>setTicketBarra(datosTicket(r))} />;
  return <div hidden={oculto}><section ref={seccion} id="comandas-camarero" className={`cm-panel ${independiente?'cm-pagina':''}`} aria-label="Comandas de camarero">
    {independiente&&<a href="/admin/inventario">Volver a Administración</a>}
    <div className="cm-head"><div><small>LAS MESAS · {panel === 'barra' ? 'BARRA' : panel === 'cocina' ? 'COCINA' : 'ADMINISTRACIÓN'}</small><h2>{panel==='admin'?'Comandas de camarero':'Mesas y para llevar · Comandas de camarero'}</h2><p>{error ? 'Sin conexión con las comandas' : cargando ? 'Comprobando…' : activas.length ? <strong>{activas.length} {activas.length===1?'activa':'activas'}</strong> : 'Sin comandas activas'}</p></div>
      <button type="button" className="cm-alt" onClick={()=>void refresh()}>Actualizar</button></div>
    {!gestion&&panel!=='admin'&&<AvisosCobroComanda avisos={error?[]:avisosCobro} sonoro />}
    {panel==='barra'&&ticketCobrado&&<div className="cm-cobro-guardado">
      <span role="status">Cobro guardado · {ticketCobrado.servicio}</span>
      <button type="button" className="cm-primary" onClick={()=>setTicketBarra(ticketCobrado)}>Imprimir ticket</button>
      <button type="button" className="cm-alt" onClick={()=>setTicketCobrado(null)}>Cerrar aviso</button>
    </div>}
    {cobrando&&<fieldset disabled={busy} className="cm-ronda"><legend>{mesaLabel(cobrando.mesa)} · {moneda(cobrando.ticket_barra?.totalCent??0)}</legend>
      <label>Método <select value={metodo} onChange={e=>setMetodo(e.target.value)}><option value="efectivo">Efectivo</option><option value="terminal">Terminal externo</option></select></label>
      <label><input type="checkbox" checked={confirmado} onChange={e=>setConfirmado(e.target.checked)} /> {cobrando.mesa===null?'Ya entregamos el pedido y recibimos el importe completo.':'Ya servimos la mesa y recibimos el importe completo.'}</label>
      <button type="button" className="cm-alt" onClick={()=>setCobrando(null)}>Cancelar</button> <button type="button" className="cm-primary" disabled={!confirmado} onClick={()=>void confirmarCobro()}>Registrar cobro</button>
    </fieldset>}
    {panel==='admin'&&<div className="cm-mesas">{[...mesas,null].map(n=><div className="cm-mesa" key={n??"para-llevar"}><strong>{mesaLabel(n)}</strong><small>{moneda(rows.filter(x=>x.mesa===n).reduce((a,r)=>a+r.total_cent,0))}</small></div>)}</div>}
    {panel!=='admin'&&<div role="status" aria-live="polite">{nueva&&<p className="cm-aviso">{nueva}</p>}</div>}
    {(error||aviso)&&<p role="status" className="cm-error">{aviso||error}</p>}
    <div className="cm-filtros-comandas" role="group" aria-label="Filtrar comandas de camarero">
      <button type="button" className={filtroComandas==='activas'?'cm-primary':'cm-alt'} aria-pressed={filtroComandas==='activas'} onClick={()=>setFiltroComandas('activas')}>Activas ({activas.length})</button>
      <button type="button" className={filtroComandas==='finalizadas'?'cm-primary':'cm-alt'} aria-pressed={filtroComandas==='finalizadas'} onClick={()=>setFiltroComandas('finalizadas')}>Finalizadas ({finalizadas.length})</button>
    </div>
    {cargando?<p>Cargando comandas…</p>:<>
      {!!visibles.length&&<div className="cm-rondas">{visibles.map(pintarRonda)}</div>}
      {!visibles.length&&!error&&(filtroComandas==='finalizadas'||!pendientesCobro.length)&&<p>{filtroComandas==='finalizadas'?'No hay comandas finalizadas en esta jornada.':'No hay comandas activas en esta jornada.'}</p>}
      {filtroComandas==='activas'&&!!pendientesCobro.length&&<section aria-label="Pendientes de cobro" className="cm-cobros-compactos">
        <h3>Pendientes de cobro ({pendientesCobro.length})</h3>
        {pendientesCobro.map(r=><details key={r.id}>
          <summary><strong>{mesaLabel(r.mesa)}</strong><span>{fecha.format(new Date(r.creada_en))}{panel==='barra'&&r.ticket_barra?' · '+moneda(r.ticket_barra.totalCent):''}</span></summary>
          {pintarRonda(r)}
        </details>)}
      </section>}
    </>}
  </section>{ticketBarra&&<TicketBarra ticket={ticketBarra} cerrar={()=>setTicketBarra(null)} />}</div>;
}
function AvisosRecogida(){
  const [aviso,setAviso]=useState(''),[activo,setActivo]=useState(false),[cargando,setCargando]=useState(false);
  async function activar(){
    if(cargando)return;
    setCargando(true);setAviso('');
    try{
      if(!('serviceWorker' in navigator)||!('Notification' in window)||!('PushManager' in window)){
        throw new Error('Para recibir avisos en iPhone, instala Camarero desde Safari y ábrelo desde su icono.');
      }
      const permiso=Notification.permission==='granted'?'granted':await Notification.requestPermission();
      if(permiso!=='granted') throw new Error('Permite las notificaciones de Camarero en los ajustes del dispositivo.');
      const config=await request(endpoint('camarero')+'&avisos=1');
      if(!config.pushPublicKey)throw new Error('Los avisos no están disponibles en este momento.');
      await navigator.serviceWorker.register('/service-worker.js',{scope:'/'});
      const sw=await navigator.serviceWorker.ready;
      const clave=String(config.pushPublicKey).replace(/-/g,'+').replace(/_/g,'/');
      const key=Uint8Array.from(atob(clave.padEnd(Math.ceil(clave.length/4)*4,'=')),c=>c.charCodeAt(0));
      const anterior=await sw.pushManager.getSubscription();
      const sub=anterior??await sw.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
      await request(endpoint('camarero'),{accion:'activar_avisos',suscripcion:sub.toJSON()});
      setActivo(true);setAviso('Te avisaremos cuando Cocina o Barra tenga lista su parte.');
    }catch(e){setActivo(false);setAviso(e instanceof Error?e.message:'No se pudieron activar los avisos.');}
    finally{setCargando(false);}
  }
  return <div>
    <button className="cm-alt" type="button" disabled={cargando||activo} onClick={()=>void activar()}>
      {cargando?'Activando…':activo?'Avisos de recogida activos':'Activar avisos de recogida'}
    </button>
    {aviso&&<small role="status">{aviso}</small>}
  </div>;
}
const catalogoDemo: Articulo[] = [
  {id:'6',nombre:'La Encerrona',categoriaId:1,precioCent:1480,estacion:'cocina',optionGroups:[{id:'1',name:'Quitar ingredientes',type:'quitar',required:false,min:0,max:2,options:[{id:'1',name:'Sin cebolla',extraPrice:0,available:true},{id:'2',name:'Sin lechuga',extraPrice:0,available:true}]}]},
  {id:'15',nombre:'Papas pequeñas',categoriaId:5,precioCent:300,estacion:'cocina',optionGroups:[{id:'2',name:'Extras',type:'extra',required:false,min:0,max:2,options:[{id:'3',name:'Queso',extraPrice:1.10,available:true},{id:'4',name:'Huevo',extraPrice:0.50,available:true}]}]},
  {id:'103',nombre:'Pepsi Cola',categoriaId:11,precioCent:200,estacion:'barra'},
  {id:'104',nombre:'Cerveza de prueba',categoriaId:12,precioCent:200,estacion:'barra'},
  {id:'105',nombre:'Pizza de prueba',categoriaId:9,precioCent:900,estacion:'cocina'},
];
function TomarComanda({demo=false}:{demo?:boolean}){
  const filasDemo=useRef<Comanda[]>([]);
  const enviar=useCallback(async (path:string,body?:unknown)=>{
    if(!demo)return request(path,body);
    if(path.includes('catalogo=1'))return {catalogo:catalogoDemo,paraLlevarDisponible:true};
    if(!body)return {comandas:filasDemo.current};
    const b=body as Pendiente;
    if(b.accion==='enviar'&&!filasDemo.current.some(r=>r.id===b.id)){
      const lineas=b.lineas.map(x=>{
        const p=catalogoDemo.find(p=>p.id===x.id)!;
        const ops=(p.optionGroups??[]).flatMap(g=>g.options).filter(o=>x.optionIds?.includes(o.id));
        return {...p,cantidad:x.cantidad,nota:x.nota,opciones:ops.map(o=>({nombre:o.name})),precioCent:p.precioCent+ops.reduce((a,o)=>a+Math.round(o.extraPrice*100),0)};
      });
      filasDemo.current=[{id:b.id,mesa:b.mesa,lineas,total_cent:lineas.reduce((a,x)=>a+x.cantidad*x.precioCent,0),creada_en:new Date().toISOString(),servida_en:null,cocina_listo:lineas.some(x=>x.estacion==='cocina')?false:null,barra_listo:lineas.some(x=>x.estacion==='barra')?false:null},...filasDemo.current];
    }
    return {ok:true};
  },[demo]);
  const {rows,error,cargando,refresh,avisosCobro}=useComandas('camarero',enviar);
  const [pending,setPending]=useState<Pendiente|null>(()=>demo?null:leerPendiente());
  const [mesa,setMesa]=useState(()=>{
    const params=new URLSearchParams(location.search);
    const destino=Number(params.get('mesa'));
    const guardada=demo?null:leerPendiente();
    return guardada?(guardada.mesa??llevar):params.get('servicio')==='para_llevar'?llevar:mesas.includes(destino)?destino:0;
  });
  const rondasSeccion=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    if(!demo&&location.hash==='#comandas-mesa'&&!cargando&&!leerPendiente()){
      rondasSeccion.current?.scrollIntoView({block:'start'});
    }
  },[cargando,demo]);
  const [paraLlevarDisponible,setParaLlevarDisponible]=useState(false);
  const [drafts,setDrafts]=useState<Record<number,ItemTomado[]>>({}),[catalogo,setCatalogo]=useState<Articulo[]>([]),[buscar,setBuscar]=useState(''),[categoriaActiva,setCategoriaActiva]=useState<string|null>(null);
  const categoriasRef=useRef<HTMLHeadingElement>(null), productosRef=useRef<HTMLHeadingElement>(null);
  const enfocar=(ref:typeof categoriasRef)=>requestAnimationFrame(()=>ref.current?.focus());
  const [personalizar,setPersonalizar]=useState<Articulo|null>(null);
  const [aviso,setAviso]=useState(''),[busy,setBusy]=useState(false),[errorCarta,setErrorCarta]=useState('');
  const locked=useRef(false);
  const carta=useCallback(async()=>{
    try{const r=await enviar(endpoint('camarero')+'&catalogo=1');setCatalogo(r.catalogo||[]);setParaLlevarDisponible(r.paraLlevarDisponible===true);setErrorCarta('');}
    catch(e){setErrorCarta(e instanceof Error?e.message:'No se pudo cargar la carta.');}
  },[enviar]);
  useEffect(()=>{void carta();},[carta]);
  const categorias=[...new Set(catalogo.map(categoriaDe))];
  const busqueda=normalizarCarta(buscar);
  const visibles=catalogo.filter(p=>(!categoriaActiva||categoriaDe(p)===categoriaActiva)&&(!busqueda||normalizarCarta(p.nombre).includes(busqueda)||normalizarCarta(categoriaDe(p)).includes(busqueda)));
  const items=drafts[mesa]??[];
  const totalLinea=(p:ItemTomado)=>p.cantidad*(p.precioCent+p.opciones.reduce((a,o)=>a+Math.round(o.extraPrice*100),0));
  const subtotal=items.reduce((s,p)=>s+totalLinea(p),0);
  const guardarPendiente=(x:Pendiente|null)=>{if(!demo)persistirPendiente(x);};
  const abiertas=rows.filter(r=>r.mesa===(mesa===llevar?null:mesa));
  async function submit(){
    if(locked.current||!mesa||!pending&&!items.length)return;
    locked.current=true;setBusy(true);setAviso('');
    const payload:Pendiente=pending??{accion:'enviar',id:crypto.randomUUID(),mesa:mesa===llevar?null:mesa,...(mesa===llevar?{servicio:'para_llevar' as const}:{}),lineas:items.map(x=>({id:x.id,cantidad:x.cantidad,optionIds:x.opciones.map(o=>o.optionId),nota:x.nota}))};
    setPending(payload);guardarPendiente(payload);
    try{
      await enviar(endpoint('camarero'),payload);
      setPending(null);guardarPendiente(null);setDrafts(d=>({...d,[payload.mesa??llevar]:[]}));setAviso(demo?'Comanda simulada. Mira los detalles abajo.':'Comanda enviada a los paneles correspondientes.');
      await refresh();
    }catch(e){
      if(e instanceof ErrorComanda&&e.status>=400&&e.status<500){
        setPending(null);guardarPendiente(null);
        setAviso(e.message);
        if(e.status===409)void carta();
      }else setAviso('No se pudo confirmar el envío. Reintenta la misma comanda para evitar duplicados.');
    }finally{locked.current=false;setBusy(false);}
  }
  async function marcar(r:Comanda){
    if(locked.current)return;locked.current=true;setBusy(true);setAviso('');
    try{await enviar(endpoint('camarero'),{accion:'servir',id:r.id});await refresh();}
    catch(e){setAviso(e instanceof Error?e.message:'No se pudo actualizar.');}
    finally{locked.current=false;setBusy(false);}
  }
  function agregar(p:Articulo,opciones:CartOpcion[]=[],nota='',cantidad=1){
    if(pending||locked.current)return;
    const clave=JSON.stringify([p.id,opciones.map(x=>x.optionId).sort(),nota]);
    const total=items.filter(x=>x.id===p.id).reduce((a,x)=>a+x.cantidad,0)+cantidad;
    if(total>20||(!items.some(x=>x.clave===clave)&&items.length>=35)){setAviso('Máximo 20 unidades por producto y 35 líneas por comanda.');return;}
    setDrafts(prev=>{
      const lista=prev[mesa]??[];
      return {...prev,[mesa]:lista.some(x=>x.clave===clave)?lista.map(x=>x.clave===clave?{...x,cantidad:x.cantidad+cantidad}:x):[...lista,{...p,clave,cantidad,opciones,nota}]};
    });
  }
  function quitar(clave:string){
    if(pending||locked.current)return;
    setDrafts(prev=>({...prev,[mesa]:(prev[mesa]??[]).map(x=>x.clave===clave?{...x,cantidad:x.cantidad-1}:x).filter(x=>x.cantidad>0)}));
  }
  return <main className="cm-pagina cm-panel">
    <header className="cm-head"><div><small>LAS MESAS · CAMARERO</small><h1>{mesa?mesaLabel(mesa):'Elige mesa o para llevar'}</h1></div>{!demo&&<InstalarPanel panel="camarero" className="cm-alt" />}</header>
    {demo?<p className="cm-aviso">Prueba aislada: no envía pedidos ni avisos reales.</p>:<><AvisosRecogida /><AvisosCobroComanda avisos={error?[]:avisosCobro} /></>}
    {(aviso||error)&&<p role="status" className="cm-aviso">{aviso||error}</p>}
    {!mesa?<div className="cm-mesas" aria-label="Mesas y para llevar">{[...mesas,llevar].map(n=>{
      const mesaPedido=n===llevar?null:n;
      const lista=rows.some(r=>r.mesa===mesaPedido&&!r.servida_en&&listo(r));
      const rondas=rows.filter(r=>r.mesa===mesaPedido);
      const desactivado=n===llevar&&!paraLlevarDisponible;
      return <button className={'cm-mesa'+(n===llevar?' cm-mesa-llevar':'')} type="button" key={n} disabled={desactivado} onClick={()=>{setMesa(n);setCategoriaActiva(null);setBuscar('');setAviso('');enfocar(categoriasRef);}}><strong>{mesaLabel(n)}</strong><small>{desactivado?'Pendiente de habilitar':lista?(n===llevar?'Listo para entregar':'Lista para servir'):rondas.length?`${rondas.length} comanda(s)`:'Sin comandas tuyas'}</small></button>;
    })}</div>:<>
      <div className="cm-head"><button type="button" className="cm-alt" disabled={busy||!!pending} onClick={()=>{setMesa(0);setCategoriaActiva(null);setBuscar('');setAviso('');}}>{mesa===llevar?'Cambiar servicio':'Cambiar mesa'}</button><button type="button" className="cm-alt" onClick={()=>void carta()}>Actualizar carta</button></div>
      {errorCarta&&<p className="cm-error">{errorCarta}</p>}
      {categoriaActiva&&<button type="button" className="cm-alt cm-categorias-volver" onClick={()=>{setCategoriaActiva(null);setBuscar('');enfocar(categoriasRef);}}>← Categorías</button>}
      <label className="cm-buscar">{categoriaActiva?'Buscar en esta categoría':'Buscar en toda la carta'} <input type="search" value={buscar} onChange={e=>setBuscar(e.target.value)} placeholder="Pizza, cerveza…" /></label>
      {!categoriaActiva&&!busqueda?<section className="cm-categorias" aria-labelledby="cm-categorias-titulo">
        <h2 id="cm-categorias-titulo" ref={categoriasRef} tabIndex={-1}>Categorías</h2>
        <div className="cm-categorias-grid">{categorias.map(nombre=>{const total=catalogo.filter(p=>categoriaDe(p)===nombre).length;return <button key={nombre} type="button" className="cm-categoria" onClick={()=>{setCategoriaActiva(nombre);setBuscar('');enfocar(productosRef);}}>
          <span aria-hidden="true">{categoriaIcono(nombre)}</span><strong>{nombre}</strong><small>{total} {total===1?'producto':'productos'}</small>
        </button>;})}</div>
        {!categorias.length&&!errorCarta&&<p>No hay productos disponibles o la carta se está cargando.</p>}
      </section>:<section className="cm-productos" aria-labelledby="cm-categoria-productos">
        <h2 id="cm-categoria-productos" ref={productosRef} tabIndex={-1}>{categoriaActiva??'Resultados de la búsqueda'}</h2>
        {!visibles.length?<p>No hay productos que coincidan.</p>:<ul>{visibles.map(p=><li key={p.id}><div><strong>{p.nombre}</strong><small>{moneda(p.precioCent)}{!categoriaActiva?' · '+categoriaDe(p):''}</small></div><div className="cm-controls"><button className="cm-alt" type="button" disabled={busy||!!pending} aria-label={'Personalizar '+p.nombre} onClick={()=>setPersonalizar(p)}>Personalizar</button>{!p.optionGroups?.some(g=>g.options.some(o=>o.available))&&<button className="cm-alt" type="button" disabled={busy||!!pending} aria-label={'Añadir '+p.nombre} onClick={()=>agregar(p)}>+</button>}</div></li>)}</ul>}
      </section>}
      {!!items.length&&<section className="cm-productos"><h2>Comanda por enviar</h2><ul>{items.map(x=><li key={x.clave}><div><strong>{x.cantidad} × {x.nombre}</strong><small>{[...x.opciones.map(o=>o.optionName),x.nota&&'Nota: '+x.nota].filter(Boolean).join(' · ')}</small><small>{moneda(totalLinea(x))}</small></div><button className="cm-alt" disabled={busy||!!pending} type="button" onClick={()=>quitar(x.clave)} aria-label={'Quitar una unidad de '+x.nombre}>−</button></li>)}</ul></section>}
      {personalizar&&<ProductOptionsModal product={{id:personalizar.id,name:personalizar.nombre,price:moneda(personalizar.precioCent),optionGroups:personalizar.optionGroups}} onClose={()=>setPersonalizar(null)} onAdd={(ops,nota,n)=>{agregar(personalizar,ops,nota,n);setPersonalizar(null);}} />}
      <div className="cm-envio"><div><strong>{pending?'Envío pendiente':moneda(subtotal)}</strong><small>{pending?'Reintento seguro':items.reduce((a,x)=>a+x.cantidad,0)+' uds. · Sin cobro'}</small></div><button className="cm-primary" type="button" disabled={busy||(!pending&&!items.length)||!!error} onClick={()=>void submit()}>{busy?'Un momento…':pending?'Reintentar envío':'Enviar comanda'}</button></div>
      <h2 id="comandas-mesa" ref={rondasSeccion}>{mesa===llevar?'Comandas para llevar':'Comandas de esta mesa'}</h2>
      {cargando&&<p>Cargando…</p>}
      <div className="cm-rondas">{abiertas.map(r=><Ronda key={r.id} row={r} panel="camarero" busy={busy} onAction={r=>void marcar(r)} />)}</div>
    </>}
  </main>;
}
export default function Camarero(){
  const host=location.hostname;
  const demo=host.startsWith('las-mesas-cafe-bar-pizzeria-hamburgueseria-7l')&&host.endsWith('.vercel.app')&&
    host!=='las-mesas-cafe-bar-pizzeria-hamburgueseria-7l1h.vercel.app'&&new URLSearchParams(location.search).get('demo')==='opciones';
  return demo?<TomarComanda demo />:<CamareroAutorizado />;
}
function CamareroAutorizado(){
  const [status,setStatus]=useState<'checking'|'allowed'|'pair'>('checking'),[aviso,setAviso]=useState('');
  useEffect(()=>{
    let live=true;
    request('/api/admin-login?panel=camarero').then(()=>{
      if(live)setStatus('allowed');
    }).catch((e:unknown)=>{
      if(live){setAviso(e instanceof Error?e.message:'No se pudo comprobar el acceso.');setStatus('pair');}
    });
    return ()=>{live=false;};
  },[]);
  if(status==='checking')return <main className="cm-pagina"><p>Comprobando acceso de Camarero…</p></main>;
  if(status==='pair')return <Login destino="/camarero" aviso={aviso} />;
  return <TomarComanda />;
}
