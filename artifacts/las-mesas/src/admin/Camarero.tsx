import { diaOperativo } from './dia-operativo';
import { ProbarAviso } from './ProbarAviso';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import Login from './Login';
import InstalarPanel from './InstalarPanel';
import './camarero.css';

type Panel = 'camarero' | 'barra' | 'cocina' | 'admin';
type Articulo = {id:string; nombre:string; estacion:'barra'|'cocina'; precioCent:number};
type Comanda = {id:string; mesa:number; lineas:(Partial<Articulo>&{nombre:string;cantidad:number})[]; total_cent:number; cocina_listo?:boolean|null; barra_listo?:boolean|null; servida_en:string|null; creada_en:string};
const mesas=Array.from({length:9},(_,i)=>i+1);
const euros=new Intl.NumberFormat('es-ES',{style:'currency',currency:'EUR'});
const moneda=(n:number)=>euros.format(n/100);
const mesaLabel=(n:number)=>'Mesa '+String(n).padStart(2,'0');
const fecha=new Intl.DateTimeFormat('es-ES',{timeZone:'Atlantic/Canary',hour:'2-digit',minute:'2-digit'});
const listo=(r:Comanda)=>r.cocina_listo!==false&&r.barra_listo!==false;
const endpoint=(panel:Panel)=>'/api/admin-productos?vista=comandas&panel='+panel;
const pendingKey='lm-camarero-comanda-por-confirmar-v1';
type Pendiente={accion:'enviar'; id:string; mesa:number; lineas:{id:string; cantidad:number}[]};
function leerPendiente():Pendiente|null{
  try{const x=JSON.parse(localStorage.getItem(pendingKey)||'null');return x?.accion==='enviar'&&mesas.includes(x.mesa)&&Array.isArray(x.lineas)?x:null;}catch{return null;}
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
function useComandas(panel:Panel){
  const [rows,setRows]=useState<Comanda[]>([]),[error,setError]=useState(''),[cargando,setCargando]=useState(true);
  const mounted=useRef(false),active=useRef(false);
  const refresh=useCallback(async()=>{
    if(active.current)return;
    active.current=true;
    try{const r=await request(endpoint(panel));if(mounted.current){setRows(Array.isArray(r.comandas)?r.comandas:[]);setError('');}}
    catch(e){if(mounted.current)setError(e instanceof Error?e.message:'No se pudo actualizar.');}
    finally{active.current=false;if(mounted.current)setCargando(false);}
  },[panel]);
  useEffect(()=>{
    mounted.current=true;
    void refresh();
    const interval=window.setInterval(()=>{if(!document.hidden)void refresh();},6000);
    const visible=()=>{if(!document.hidden)void refresh();};
    document.addEventListener('visibilitychange',visible);
    return ()=>{mounted.current=false;active.current=false;clearInterval(interval);document.removeEventListener('visibilitychange',visible);};
  },[refresh]);
  return {rows,error,cargando,refresh};
}
function Ronda({row,panel,onAction,busy}: {row:Comanda;panel:Panel;onAction:(r:Comanda)=>void;busy:boolean}){
  const propia=panel==='cocina'?row.cocina_listo:row.barra_listo;
  const esEstacion=panel==='cocina'||panel==='barra';
  if (esEstacion) {
    const minutos = Math.max(0, Math.floor((Date.now() - new Date(row.creada_en).getTime()) / 60_000));
    return <article className={`cm-ronda cm-estacion ${propia === false && minutos >= 10 ? 'cm-espera' : ''}`}>
      <header><strong>{mesaLabel(row.mesa)}</strong><span>{minutos ? `Hace ${minutos} min` : 'Ahora'} · {fecha.format(new Date(row.creada_en))}</span></header>
      <ul>{row.lineas.map((x,i) => <li key={i}><b>{x.cantidad} ×</b> {x.nombre}</li>)}</ul>
      {propia === false
        ? <button type="button" className="cm-primary" disabled={busy} onClick={() => onAction(row)}>{panel === 'barra' ? 'Bebidas listas' : 'Comida lista'}</button>
        : <p>{row.servida_en ? 'Servida' : 'Para recoger'}</p>}
    </article>;
  }
  return <article className="cm-ronda">
    <strong>{mesaLabel(row.mesa)} · {fecha.format(new Date(row.creada_en))}</strong>
    <p>{row.servida_en?'Servida':esEstacion?(propia?'Lista':'Pendiente'):listo(row)?'Lista para servir':'En preparación'}</p>
    <ul>{row.lineas.map((x,i)=><li key={i}><span>{x.cantidad} × {x.nombre}</span></li>)}</ul>
    {panel==='camarero'&&!row.servida_en&&<div aria-live="polite">
      {row.cocina_listo===true&&<strong>Recoge la comida en Cocina. </strong>}
      {row.barra_listo===true&&<strong>Recoge las bebidas en Barra.</strong>}
    </div>}
    {!esEstacion&&<p><b>{moneda(row.total_cent)}</b>{' · La comanda no registra cobros'}</p>}
    {((esEstacion&&propia===false)||(panel==='camarero'&&!row.servida_en&&listo(row)))&&
      <button type="button" className="cm-primary" disabled={busy} onClick={()=>onAction(row)}>{esEstacion?'Marcar lista':'Marcar servida'}</button>}
  </article>;
}
export function ComandasPanel({panel, independiente=false, oculto=false, vistaDia, onNueva}: {panel:'admin'|'cocina'|'barra';independiente?:boolean;oculto?:boolean;vistaDia?:'hoy'|'anteriores';onNueva?:()=>void}){
  const {rows,error,cargando,refresh}=useComandas(panel);
  const [busy,setBusy]=useState(false),[aviso,setAviso]=useState('');
  const [nueva,setNueva]=useState('');
  const [cola,setCola]=useState<'pendientes'|'recoger'|'servidas'>('pendientes');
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
    const nuevas=rows.filter(r=>!vistos.has(r.id));
    nuevas.forEach(r=>vistos.add(r.id));
    if(!nuevas.length)return;
    setNueva(nuevas.length===1?`Nueva comanda de la mesa ${nuevas[0].mesa}`:`${nuevas.length} comandas nuevas`);
    onNueva?.();
    if(temporizador.current)window.clearTimeout(temporizador.current);
    temporizador.current=window.setTimeout(()=>setNueva(''),12000);
  },[rows,cargando,error,panel,onNueva]);
  useEffect(()=>()=>{if(temporizador.current)window.clearTimeout(temporizador.current);},[]);

  async function marcar(r:Comanda){
    if(busy)return;
    setBusy(true);setAviso('');
    try{await request(endpoint(panel),{accion:'listo',id:r.id});await refresh();}
    catch(e){setAviso(e instanceof Error?e.message:'No se pudo actualizar.');}
    finally{setBusy(false);}
  }
  const hoy=diaOperativo(new Date());
  const visibles=vistaDia?rows.filter(r=>(diaOperativo(new Date(r.creada_en))===hoy)===(vistaDia==='hoy')):rows;
  const pendientes = panel === 'admin' ? visibles.filter(r=>!r.servida_en).length
    : visibles.filter(r=>panel==='barra'?r.barra_listo===false:r.cocina_listo===false).length;
  const mostradas = panel === 'admin' ? visibles : visibles.filter(r => {
    const estado = panel === 'barra' ? r.barra_listo : r.cocina_listo;
    return cola === 'servidas' ? Boolean(r.servida_en)
      : !r.servida_en && estado === (cola === 'recoger');
  }).sort((a,b) => Date.parse(a.creada_en) - Date.parse(b.creada_en));
  return <div hidden={oculto}><section ref={seccion} id="comandas-camarero" className={`cm-panel ${independiente?'cm-pagina':''}`} aria-label="Comandas de camarero">
    {independiente&&<a href="/admin/inventario">Volver a Administración</a>}
    <div className="cm-head"><div><small>LAS MESAS · {panel === 'barra' ? 'BARRA' : panel === 'cocina' ? 'COCINA' : 'ADMINISTRACIÓN'}</small><h2>{panel==='admin'?'Comandas de camarero':'Mesas · Comandas de camarero'}</h2><p>{error ? 'Sin conexión con las comandas' : cargando ? 'Comprobando…' : pendientes ? <strong>{pendientes} {pendientes===1?'pendiente':'pendientes'}</strong> : 'Sin comandas pendientes'}</p></div>
      <button type="button" className="cm-alt" onClick={()=>void refresh()}>Actualizar</button></div>
    {panel==='admin'&&<div className="cm-mesas">{mesas.map(n=><div className="cm-mesa" key={n}><strong>{mesaLabel(n)}</strong><small>{moneda(rows.filter(x=>x.mesa===n).reduce((a,r)=>a+r.total_cent,0))}</small></div>)}</div>}
    {panel!=='admin'&&<div role="status" aria-live="polite">{nueva&&<p className="cm-aviso">{nueva}</p>}</div>}
    {(error||aviso)&&<p role="status" className="cm-error">{aviso||error}</p>}
    {panel !== 'admin' && <div className="cm-cola" role="group" aria-label="Estado de las comandas">
      {([['pendientes','Pendientes'],['recoger','Para recoger'],['servidas','Servidas']] as const).map(([valor, etiqueta]) =>
        <button key={valor} type="button" className="cm-alt" aria-pressed={cola === valor} onClick={() => setCola(valor)}>{etiqueta}</button>)}
    </div>}
    {cargando?<p>Cargando comandas…</p>:!mostradas.length&&!error?<p>No hay comandas en esta vista.</p>:
      <div className="cm-rondas">{mostradas.map(r=><Ronda key={r.id} row={r} panel={panel} busy={busy} onAction={r=>void marcar(r)} />)}</div>}
  </section></div>;
}
function AvisosRecogida(){
  const [aviso,setAviso]=useState(''),[activo,setActivo]=useState(false),[cargando,setCargando]=useState(false);
  const renovarPush=useRef(false);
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
      let anterior=await sw.pushManager.getSubscription();
      if(renovarPush.current&&anterior){
        await anterior.unsubscribe();
        anterior=null;
      }
      renovarPush.current=false;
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
    <ProbarAviso panel="camarero" onRenovar={(caducado)=>{if(caducado)renovarPush.current=true;setActivo(false);setAviso('');}} />
    {aviso&&<small role="status">{aviso}</small>}
  </div>;
}
function TomarComanda(){
  const {rows,error,cargando,refresh}=useComandas('camarero');
  const [pending,setPending]=useState<Pendiente|null>(()=>leerPendiente());
  const [mesa,setMesa]=useState(()=>{
    const destino=Number(new URLSearchParams(location.search).get('mesa'));
    return leerPendiente()?.mesa??(mesas.includes(destino)?destino:0);
  });
  const rondasSeccion=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    if(location.hash==='#comandas-mesa'&&!cargando&&!leerPendiente()){
      rondasSeccion.current?.scrollIntoView({block:'start'});
    }
  },[cargando]);
  const [drafts,setDrafts]=useState<Record<number,Record<string,number>>>({}),[catalogo,setCatalogo]=useState<Articulo[]>([]),[buscar,setBuscar]=useState('');
  const [aviso,setAviso]=useState(''),[busy,setBusy]=useState(false),[errorCarta,setErrorCarta]=useState('');
  const locked=useRef(false);
  const carta=useCallback(async()=>{
    try{const r=await request(endpoint('camarero')+'&catalogo=1');setCatalogo(r.catalogo||[]);setErrorCarta('');}
    catch(e){setErrorCarta(e instanceof Error?e.message:'No se pudo cargar la carta.');}
  },[]);
  useEffect(()=>{void carta();},[carta]);
  const draft=drafts[mesa]??{};
  const items=useMemo(()=>catalogo.filter(p=>draft[p.id]>0).map(p=>({...p,cantidad:draft[p.id]})),[catalogo,draft]);
  const subtotal=items.reduce((s,p)=>s+p.cantidad*p.precioCent,0);
  const abiertas=rows.filter(r=>r.mesa===mesa);
  async function submit(){
    if(locked.current||!mesa||!pending&&!items.length)return;
    locked.current=true;setBusy(true);setAviso('');
    const payload:Pendiente=pending??{accion:'enviar',id:crypto.randomUUID(),mesa,lineas:items.map(x=>({id:x.id,cantidad:x.cantidad}))};
    setPending(payload);persistirPendiente(payload);
    try{
      await request(endpoint('camarero'),payload);
      setPending(null);persistirPendiente(null);setDrafts(d=>({...d,[payload.mesa]:{}}));setAviso('Comanda enviada a los paneles correspondientes.');
      await refresh();
    }catch(e){
      if(e instanceof ErrorComanda&&e.status>=400&&e.status<500){
        setPending(null);persistirPendiente(null);
        setAviso(e.message);
        if(e.status===409)void carta();
      }else setAviso('No se pudo confirmar el envío. Reintenta la misma comanda para evitar duplicados.');
    }finally{locked.current=false;setBusy(false);}
  }
  async function marcar(r:Comanda){
    if(locked.current)return;locked.current=true;setBusy(true);setAviso('');
    try{await request(endpoint('camarero'),{accion:'servir',id:r.id});await refresh();}
    catch(e){setAviso(e instanceof Error?e.message:'No se pudo actualizar.');}
    finally{locked.current=false;setBusy(false);}
  }
  function cambiar(id:string,delta:number){
    if(pending||locked.current)return;
    setDrafts(prev=>{
      const mesaDraft=prev[mesa]??{};
      return {...prev,[mesa]:{...mesaDraft,[id]:Math.max(0,Math.min(20,(mesaDraft[id]||0)+delta))}};
    });
  }
  return <main className="cm-pagina cm-panel">
    <header className="cm-head"><div><small>LAS MESAS · CAMARERO</small><h1>{mesa?mesaLabel(mesa):'Elige mesa'}</h1></div><InstalarPanel panel="camarero" className="cm-alt" /></header>
    <AvisosRecogida />
    {(aviso||error)&&<p role="status" className="cm-aviso">{aviso||error}</p>}
    {!mesa?<div className="cm-mesas" aria-label="Nueve mesas">{mesas.map(n=>{
      const lista=rows.some(r=>r.mesa===n&&!r.servida_en&&listo(r));
      const rondas=rows.filter(r=>r.mesa===n);
      return <button className="cm-mesa" type="button" key={n} onClick={()=>{setMesa(n);setBuscar('');setAviso('');}}><strong>{mesaLabel(n)}</strong><small>{lista?'Lista para servir':rondas.length?`${rondas.length} ronda(s)`:'Sin comandas tuyas'}</small></button>;
    })}</div>:<>
      <div className="cm-head"><button type="button" className="cm-alt" disabled={busy||!!pending} onClick={()=>{setMesa(0);setAviso('');}}>Cambiar mesa</button><button type="button" className="cm-alt" onClick={()=>void carta()}>Actualizar carta</button></div>
      {errorCarta&&<p className="cm-error">{errorCarta}</p>}
      <label className="cm-buscar">Buscar producto <input value={buscar} onChange={e=>setBuscar(e.target.value)} placeholder="Pizza, cerveza…" /></label>
      {(['cocina','barra'] as const).map(est=>{
        const lista=catalogo.filter(p=>p.estacion===est&&p.nombre.toLocaleLowerCase().includes(buscar.trim().toLocaleLowerCase()));
        return lista.length>0&&<section key={est} className="cm-productos"><h2>{est==='cocina'?'Para comer':'Para beber'}</h2><ul>{lista.map(p=><li key={p.id}><div><strong>{p.nombre}</strong><small>{moneda(p.precioCent)}</small></div><div className="cm-controls"><button className="cm-alt" type="button" disabled={busy||!!pending||!(draft[p.id]>0)} aria-label={'Quitar '+p.nombre} onClick={()=>cambiar(p.id,-1)}>−</button><b aria-label={'Cantidad de '+p.nombre}>{draft[p.id]||0}</b><button className="cm-alt" type="button" disabled={busy||!!pending||draft[p.id]>=20} aria-label={'Añadir '+p.nombre} onClick={()=>cambiar(p.id,1)}>+</button></div></li>)}</ul></section>;
      })}
      <div className="cm-envio"><div><strong>{pending?'Envío pendiente':moneda(subtotal)}</strong><small>{pending?'Reintento seguro':items.reduce((a,x)=>a+x.cantidad,0)+' uds. · Sin cobro'}</small></div><button className="cm-primary" type="button" disabled={busy||(!pending&&!items.length)||!!error} onClick={()=>void submit()}>{busy?'Un momento…':pending?'Reintentar envío':'Enviar comanda'}</button></div>
      <h2 id="comandas-mesa" ref={rondasSeccion}>Comandas de esta mesa</h2>
      {cargando&&<p>Cargando…</p>}
      <div className="cm-rondas">{abiertas.map(r=><Ronda key={r.id} row={r} panel="camarero" busy={busy} onAction={r=>void marcar(r)} />)}</div>
    </>}
  </main>;
}
export default function Camarero(){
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
