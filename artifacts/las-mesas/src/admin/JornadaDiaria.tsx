import { tipoPedido } from '../../api/_pedido-operativo';
import { useEffect, useRef, useState } from 'react';
import './jornada-diaria.css';
type Movimiento={efectivo?:boolean;id:string;mesa?:number|null;codigo?:string;fecha:string;estado?:string;estado_cocina?:string;tipo_entrega?:string;
  lista_para_servir?:boolean;servida_en?:string;cancelada_en?:string;total_cent:number;cobrado:boolean;motivo?:string};
type Cobro={origen:string;referencia:string;cobrado_en:string;metodo:string;importe_cent:number;factura?:string};
type Factura={numero:string;origen:string;referencia:string;registrada_en:string;importe_cent:number};
type Datos={
  fecha:string;hoy:string;dia?:{estado:string;abierta_en:string;cerrada_en?:string};
  comandas:Movimiento[];pedidos:Movimiento[];cobros:Cobro[];facturas:Factura[];
  historial:{fecha:string;estado:string}[];bloqueos:{origen:string;id:string;detalle:string}[];
  resumen:{pendienteEfectivo:number;comandas:number;cobrado:number;facturado:number;efectivo:number;terminal:number;online:number;sinFactura:number};
};
type Accion={tipo:'cerrar'}|{tipo:'servir_comanda';ref:Movimiento}|{tipo:'cobrar_comanda';ref:Movimiento}|{tipo:'cancelar';ref:Movimiento;origen:'camarero'|'pedido'}|{tipo:'factura';ref:Cobro};
const fmt=new Intl.NumberFormat('es-ES',{style:'currency',currency:'EUR'});
const dinero=(n:number)=>fmt.format(n/100);
const reloj=(d:string)=>new Intl.DateTimeFormat('es-ES',{timeZone:'Atlantic/Canary',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(d));
const pagado=(s?:string)=>['paid','pagado'].includes((s??'').trim().toLowerCase());
const finalizado=(s?:string)=>['servido','entregado'].includes(s??'');
const cerradoSinPago=(s?:string)=>['cancelado','cancelada','caducado','expirado','expired','canceled','cancelled','fallido','failed'].includes((s??'').trim().toLowerCase());
const metodos:Record<string,string>={efectivo:'Efectivo',terminal:'Terminal externo',credito_web:'Pago web registrado'};
const servicioComanda=(p:Movimiento)=>p.mesa===null?'Para llevar':p.mesa?`Mesa ${p.mesa}`:'Comanda';
const servicio=(p:Movimiento)=>p.tipo_entrega==='recogida'?'Recogida en local':p.tipo_entrega==='domicilio'?'Domicilio':p.mesa?`Mesa ${p.mesa}`:p.tipo_entrega==='mesa'?'Mesa':'Tipo sin indicar';
const api='/api/admin-productos?vista=jornada';

function CifraAnimada({ valor, moneda = false }: { valor: number; moneda?: boolean }) {
  const [visible, setVisible] = useState(0);
  const anterior = useRef(0);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      anterior.current = valor;
      setVisible(valor);
      return;
    }
    const inicial = anterior.current;
    const inicio = performance.now();
    let cuadro = 0;
    function avanzar(ahora: number) {
      const progreso = Math.min(1, (ahora - inicio) / 800);
      anterior.current = Math.round(inicial + (valor - inicial) * (1 - (1 - progreso) ** 3));
      setVisible(anterior.current);
      if (progreso < 1) cuadro = requestAnimationFrame(avanzar);
    }
    cuadro = requestAnimationFrame(avanzar);
    return () => cancelAnimationFrame(cuadro);
  }, [valor]);
  return <strong aria-label={moneda ? dinero(valor) : String(valor)}>
    <span aria-hidden="true">{moneda ? dinero(visible) : visible}</span>
  </strong>;
}

function ResumenVentas({ datos }: { datos: Datos }) {
  const franjas = new Map<string, number>();
  const servicios = new Map<string, number>([['Mesa', 0], ['Recogida en local', 0], ['Para llevar', 0], ['Domicilio', 0]]);
  const pedidos = new Map(datos.pedidos.map(p => [String(p.id), p]));
  const comandas = new Map(datos.comandas.map(m => [m.id, m]));
  const hora = new Intl.DateTimeFormat('es-ES', { timeZone: 'Atlantic/Canary', hour: '2-digit', hourCycle: 'h23' });
  for (const cobro of datos.cobros) {
    const fechaCobro = new Date(cobro.cobrado_en);
    if (!Number.isNaN(fechaCobro.getTime())) {
      const etiqueta = hora.format(fechaCobro) + ':00';
      franjas.set(etiqueta, (franjas.get(etiqueta) ?? 0) + cobro.importe_cent);
    }
    const pedido = pedidos.get(String(cobro.referencia));
    const servicioCobrado = cobro.origen==='camarero'?(comandas.get(String(cobro.referencia))?.mesa===null?'para_llevar':'mesa'):tipoPedido({mesa:pedido?.mesa??undefined,tipoEntrega:pedido?.tipo_entrega});
    const tipo = servicioCobrado==='para_llevar'?'Para llevar':servicioCobrado==='mesa'?'Mesa':servicioCobrado==='domicilio'?'Domicilio':servicioCobrado==='recogida'?'Recogida en local':'Otros';
    servicios.set(tipo, (servicios.get(tipo) ?? 0) + cobro.importe_cent);
  }
  const puntos = [...franjas].sort(([a], [b]) => a.localeCompare(b));
  const maximo = Math.max(1, ...franjas.values());
  const total = datos.resumen.cobrado;
  return <section className="jornada-ventas" aria-label="Resumen de ventas">
    <h2>Resumen de ventas</h2>
    <div className="jornada-metricas jornada-ventas-metricas">
      <div><span>Ventas cobradas</span><CifraAnimada valor={total} moneda /></div>
      <div><span>Comandas y pedidos</span><CifraAnimada valor={datos.resumen.comandas} /></div>
      <div><span>Ticket medio por cobro</span><CifraAnimada valor={datos.cobros.length ? Math.round(total / datos.cobros.length) : 0} moneda /></div>
      <div><span>Facturas registradas</span><CifraAnimada valor={datos.resumen.facturado} moneda /></div>
      <div><span>Cobros sin factura</span><CifraAnimada valor={datos.resumen.sinFactura} /></div>
    </div>
    <div className="jornada-ventas-paneles">
      <section className="jornada-ventas-tarjeta">
        <h3>Ventas por hora</h3>
        {puntos.length ? <ul className="jornada-ventas-grafica">{puntos.map(([etiqueta, importe]) =>
          <li key={etiqueta}><span>{etiqueta}</span><div aria-hidden="true"><i style={{ width: Math.max(0, importe / maximo * 100) + '%' }} /></div><strong>{dinero(importe)}</strong></li>
        )}</ul> : <p>Aún no hay cobros registrados.</p>}
      </section>
      <section className="jornada-ventas-tarjeta">
        <h3>Ventas por servicio</h3>
        <dl>{[...servicios].map(([tipo, importe]) => <div key={tipo}><dt>{tipo}</dt><dd>{dinero(importe)}</dd></div>)}</dl>
      </section>
    </div>
  </section>;
}

export default function JornadaDiaria(){
  const [datos,setDatos]=useState<Datos|null>(null),[fecha,setFecha]=useState(''),[cargando,setCargando]=useState(true),[error,setError]=useState('');
  const [faltaPreparar,setFaltaPreparar]=useState(false);
  const [guardando,setGuardando]=useState(false),[modal,setModal]=useState<Accion|null>(null);
  const [motivo,setMotivo]=useState(''),[numero,setNumero]=useState(''),[importe,setImporte]=useState(''),[metodo,setMetodo]=useState('efectivo'),[confirmado,setConfirmado]=useState(false);
  const [pestaña,setPestaña]=useState<'movimientos'|'cobros'|'facturas'>('movimientos');
  const peticion=useRef<AbortController|null>(null), mutando=useRef(false);
  const vigente=useRef(true);
  async function leer(d:string){
    peticion.current?.abort();
    const ctrl=new AbortController();peticion.current=ctrl;
    setCargando(true);setError('');setDatos(null);setFaltaPreparar(false);
    try{
      const r=await fetch(api+(d?'&fecha='+encodeURIComponent(d):''),{cache:'no-store',signal:ctrl.signal});
      const json=await r.json();
      if(!r.ok){if(!ctrl.signal.aborted&&json.preparar===true)setFaltaPreparar(true);throw Error(json.error||'No se pudo consultar la jornada.');}
      if(!ctrl.signal.aborted){setDatos(json);setFecha(json.fecha);}
    }catch(e){if(!ctrl.signal.aborted)setError(e instanceof Error?e.message:'No se pudo consultar la jornada.');}
    finally{if(!ctrl.signal.aborted)setCargando(false);}
  }
  useEffect(()=>{
    vigente.current=true;void leer('');
    return()=>{vigente.current=false;peticion.current?.abort();};
  },[]);
  useEffect(() => {
    if (!fecha || fecha !== datos?.hoy || !['abierta','revisar'].includes(datos?.dia?.estado??'')) return;
    const control = new AbortController();
    let consultando = false;
    const reloj = window.setInterval(async () => {
      if (consultando || mutando.current || modal || cargando || document.hidden) return;
      consultando = true;
      try {
        const respuesta = await fetch(api + '&fecha=' + encodeURIComponent(fecha), { cache: 'no-store', signal: control.signal });
        if (!respuesta.ok) return;
        const siguiente: Datos = await respuesta.json();
        if (!control.signal.aborted && !mutando.current) setDatos(siguiente);
      } catch {
        // La última jornada cargada sigue disponible mientras vuelve la conexión.
      } finally {
        consultando = false;
      }
    }, 15000);
    return () => { control.abort(); window.clearInterval(reloj); };
  }, [fecha, datos?.hoy, datos?.dia?.estado, modal, cargando]);

  async function preparar(){
    if(mutando.current)return;
    mutando.current=true;setGuardando(true);setError('');
    try{
      const r=await fetch(api,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({accion:'preparar_jornada'})});
      const json=await r.json();
      if(!r.ok)throw Error(json.error||'No se pudo preparar Neon.');
      if(vigente.current){setDatos(json);setFecha(json.fecha);setFaltaPreparar(false);}
    }catch(e){if(vigente.current)setError(e instanceof Error?e.message:'No se pudo preparar el cierre.');}
    finally{mutando.current=false;if(vigente.current)setGuardando(false);}
  }
  const abrirModal=(a:Accion)=>{
    setError('');setModal(a);setConfirmado(false);setMotivo('');setMetodo('efectivo');setNumero('');
    setImporte(a.tipo==='factura'?(a.ref.importe_cent/100).toFixed(2):'');
  };
  async function guardar(payload:object){
    if(!datos||mutando.current)return;
    mutando.current=true;setGuardando(true);setError('');
    try{
      const r=await fetch(api,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({fecha:datos.fecha,...payload})});
      const json=await r.json();if(!r.ok)throw Error(json.error||'No se pudo guardar.');
      if(vigente.current){setDatos(json);setModal(null);}
    }catch(e){if(vigente.current)setError(e instanceof Error?e.message:'No se pudo guardar.');}
    finally{mutando.current=false;if(vigente.current)setGuardando(false);}
  }
  function confirmar(){
    if(!modal)return;
    if(modal.tipo==='cerrar'){void guardar({accion:'cerrar'});return;}
    if(modal.tipo==='servir_comanda'&&confirmado){void guardar({accion:'servir_comanda',id:modal.ref.id,confirmado});return;}
    if(modal.tipo==='cobrar_comanda'&&confirmado){void guardar({accion:'cobrar_comanda',id:modal.ref.id,metodo,confirmado});return;}
    if(modal.tipo==='cancelar'&&confirmado){void guardar({accion:'cancelar',id:modal.ref.id,origen:modal.origen,motivo,confirmado});return;}
    if(modal.tipo==='factura'){
      if(!/^\d{1,9}([,.]\d{1,2})?$/.test(importe.trim())){setError('Escribe un importe válido.');return;}
      void guardar({accion:'factura',origen:modal.ref.origen,id:modal.ref.referencia,numero,importeCent:Math.round(Number(importe.replace(',','.'))*100)});
    }
  }
  const enCerrado=datos?.dia?.estado==='cerrada';
  return <main className="jornada">
    <a href="/admin/inventario">← Administración</a>
    <header>
      <div><small>LAS MESAS · ADMINISTRACIÓN</small><h1>Cierre del día</h1><p>Jornada de Canarias: de 05:00 a 05:00. No cambia el horario de apertura del local.</p></div>
      <label>Fecha de jornada <input type="date" disabled={guardando} max={datos?.hoy} value={fecha} onChange={e=>{if(e.target.value)void leer(e.target.value);}} /></label>
      <button disabled={cargando||guardando} onClick={()=>void leer(fecha)}>Actualizar</button>
    </header>
    {error&&!modal&&<p role="alert" className="jornada-error">{error}</p>}
    {cargando&&<p role="status">Cargando jornada…</p>}
    {faltaPreparar&&!cargando&&<section className="jornada-tarjeta">
      <h2>Preparar el cierre diario</h2>
      <p>Este paso se hace una sola vez. Crea el registro de jornadas en Neon, sin borrar pedidos existentes. No calcula hacia atrás la hora de cobros anteriores.</p>
      <button disabled={guardando} onClick={()=>void preparar()}>{guardando?'Preparando…':'Preparar base de jornadas'}</button>
    </section>}
    {datos&&<><section className="jornada-tarjeta">
      <strong>{datos.dia?.estado==='revisar'?'Hay movimientos posteriores al cierre':enCerrado?'Jornada cerrada':datos.dia?'Jornada abierta':'Jornada sin abrir'}</strong>
      {datos.dia&&<p>Apertura: {reloj(datos.dia.abierta_en)}{datos.dia.cerrada_en?' · Último cierre: '+reloj(datos.dia.cerrada_en):''}</p>}
      {!datos.dia&&datos.fecha===datos.hoy&&<button disabled={guardando} onClick={()=>void guardar({accion:'abrir'})}>Abrir día</button>}
      {!enCerrado&&datos.dia&&<button disabled={guardando||!!datos.bloqueos.length} onClick={()=>abrirModal({tipo:'cerrar'})}>Cerrar día</button>}
      {datos.bloqueos.length>0&&<div><h2>Qué falta para cerrar</h2><ul>{datos.bloqueos.map((b,i)=><li key={b.origen+b.id+i}>{b.detalle}{' '}<button type="button" onClick={()=>{setPestaña('movimientos');requestAnimationFrame(()=>document.getElementById('jornada-'+b.origen+'-'+b.id)?.focus());}}>Ver movimiento</button></li>)}</ul></div>}
    </section>
    <ResumenVentas datos={datos} />
    {datos.resumen.pendienteEfectivo>0&&<p role="status"><strong>Por cobrar en barra: {dinero(datos.resumen.pendienteEfectivo)} en efectivo</strong> (fuera del total cobrado)</p>}
    <p>Efectivo {dinero(datos.resumen.efectivo)} · Terminal {dinero(datos.resumen.terminal)} · Web {dinero(datos.resumen.online)}</p>
    <p className="jornada-nota">Registro interno. No emite facturas, no cobra y no ejecuta devoluciones.</p>
    <nav aria-label="Vistas" className="jornada-tabs">{(['movimientos','cobros','facturas'] as const).map(x=>
      <button key={x} aria-pressed={pestaña===x} onClick={()=>setPestaña(x)}>{x==='movimientos'?'Comandas y pedidos':x==='cobros'?'Cobros':'Facturas'}</button>)}</nav>
    {pestaña==='movimientos'&&<section className="jornada-tarjeta">
      <h2>Comandas de camarero</h2>
      {!datos.comandas.length&&<p>Aún no hay comandas de camarero en esta jornada.</p>}
      <ul className="jornada-lista">{datos.comandas.map(m=><li key={m.id} tabIndex={-1} id={'jornada-camarero-'+m.id}>
        <strong>{servicioComanda(m)} · {reloj(m.fecha)} · {dinero(m.total_cent)}</strong>
        <span>{m.cancelada_en?'Cancelada: '+m.motivo:m.servida_en?'Servida':m.lista_para_servir?'Lista para servir':'En preparación'}{m.cobrado?' · Cobrada':''}</span>
        {!enCerrado&&!m.cancelada_en&&!m.servida_en&&m.lista_para_servir&&<button disabled={guardando} onClick={()=>abrirModal({tipo:'servir_comanda',ref:m})}>Marcar servida</button>}
         {!enCerrado&&!m.cancelada_en&&!m.cobrado&&<div>{m.servida_en
          ?<button disabled={guardando} onClick={()=>abrirModal({tipo:'cobrar_comanda',ref:m})}>Registrar cobro recibido</button>
          :<button disabled={guardando} onClick={()=>abrirModal({tipo:'cancelar',ref:m,origen:'camarero'})}>Cancelar comanda</button>}</div>}
      </li>)}</ul>
      <h2>Pedidos de la web</h2>
      {!datos.pedidos.length&&<p>Aún no hay pedidos de la web en esta jornada.</p>}
      <ul className="jornada-lista">{datos.pedidos.map(m=><li key={m.id} tabIndex={-1} id={'jornada-pedido-'+m.id}>
        <strong>{m.codigo||m.id} · {servicio(m)} · {dinero(m.total_cent)}</strong>
        <span>{m.efectivo && m.cobrado && "Efectivo recibido. "}{pagado(m.estado)?(finalizado(m.estado_cocina)?'Pagado y terminado':'Pagado · falta terminar'):m.motivo?'No realizado: '+m.motivo:cerradoSinPago(m.estado)?'Sin cobro · cerrado' :m.efectivo?'Efectivo pendiente de cobro en barra':'Pago sin confirmar'}</span>
        {!enCerrado&&!pagado(m.estado)&&!m.motivo&&!cerradoSinPago(m.estado)&&<button disabled={guardando} onClick={()=>abrirModal({tipo:'cancelar',ref:m,origen:'pedido'})}>Anotar que no se realizó</button>}
      </li>)}</ul>
    </section>}
    {pestaña==='cobros'&&<section className="jornada-tarjeta"><h2>Cobros</h2>
      {!datos.cobros.length&&<p>No hay cobros registrados en esta jornada.</p>}
      <ul className="jornada-lista">{datos.cobros.map(c=><li key={c.origen+c.referencia}>
        <strong>{metodos[c.metodo]??c.metodo} · {dinero(c.importe_cent)}</strong>
        <span>{c.origen} {c.referencia.slice(0,8)} · {reloj(c.cobrado_en)}{c.factura?' · Factura '+c.factura:' · Sin factura enlazada'}</span>
        {!c.factura&&<button disabled={guardando} onClick={()=>abrirModal({tipo:'factura',ref:c})}>Enlazar factura ya emitida</button>}
      </li>)}</ul>
    </section>}
    {pestaña==='facturas'&&<section className="jornada-tarjeta"><h2>Facturas</h2>
      {!datos.facturas.length&&<p>No hay referencias a facturas en esta jornada.</p>}
      <ul className="jornada-lista">{datos.facturas.map(f=><li key={f.numero}><strong>{f.numero} · {dinero(f.importe_cent)}</strong><span>Registrada a las {reloj(f.registrada_en)}</span></li>)}</ul>
    </section>}
    {datos.historial.length>0&&<section className="jornada-tarjeta"><h2>Historial</h2><div className="jornada-tabs">
      {datos.historial.map(x=><button key={x.fecha} disabled={guardando} aria-pressed={fecha===x.fecha} onClick={()=>void leer(x.fecha)}>{x.fecha} · {x.estado}</button>)}</div></section>}
    </>}
    {modal&&<div className="jornada-fondo"><section className="jornada-tarjeta jornada-modal" role="dialog" aria-modal="true" aria-labelledby="jornada-modal-titulo">
      <h2 id="jornada-modal-titulo">{modal.tipo==='cerrar'?'Confirmar cierre':modal.tipo==='cancelar'?'Registrar cancelación':modal.tipo==='factura'?'Enlazar factura':modal.tipo==='servir_comanda'?'Confirmar que se sirvió':'Confirmar cobro recibido'}</h2>
      {modal.tipo==='cerrar'&&<p>Se guardará el resumen de esta jornada. El servidor comprobará otra vez que no queden pendientes.</p>}
      {modal.tipo==='cancelar'&&<><p>Esto no reembolsa ni anula ningún pago. Si el pedido es web y después se confirma un pago, la jornada quedará en revisión.</p>
        <label>Motivo <textarea maxLength={240} value={motivo} onChange={e=>setMotivo(e.target.value)} /></label>
        <label className="jornada-check"><input type="checkbox" checked={confirmado} onChange={e=>setConfirmado(e.target.checked)} /> Comprobé que no se cobró y no se realizó.</label></>}
      {modal.tipo==='servir_comanda'&&<label className="jornada-check"><input type="checkbox" checked={confirmado} onChange={e=>setConfirmado(e.target.checked)} /> {modal.ref.mesa===null?'Ya entregamos la comanda para llevar.':`Ya servimos la comanda de ${servicioComanda(modal.ref)}.`} Esto no registra ningún cobro.</label>}
      {modal.tipo==='cobrar_comanda'&&<><p>{servicioComanda(modal.ref)}: {dinero(modal.ref.total_cent)}. Registrar aquí no cobra al cliente.</p>
        <label>Método <select value={metodo} onChange={e=>setMetodo(e.target.value)}><option value="efectivo">Efectivo</option><option value="terminal">Terminal externo</option></select></label>
        <label className="jornada-check"><input type="checkbox" checked={confirmado} onChange={e=>setConfirmado(e.target.checked)} /> Ya recibí el importe completo.</label></>}
      {modal.tipo==='factura'&&<><p>Introduce la referencia de una factura que ya esté emitida. No se creará un documento fiscal nuevo.</p>
        <label>Número de factura <input maxLength={80} value={numero} onChange={e=>setNumero(e.target.value)} /></label>
        <label>Importe (€) <input inputMode="decimal" value={importe} onChange={e=>setImporte(e.target.value)} /></label></>}
      {error&&<p role="alert" className="jornada-error">{error}</p>}
      <div className="jornada-tabs">
        <button disabled={guardando} onClick={()=>{setModal(null);setError('');}}>Volver</button>
        <button disabled={guardando||((modal.tipo==='cobrar_comanda'||modal.tipo==='servir_comanda')&&!confirmado)||(modal.tipo==='cancelar'&&(!confirmado||motivo.trim().length<5))||(modal.tipo==='factura'&&!numero.trim())} onClick={confirmar}>
          {guardando?'Guardando…':modal.tipo==='cerrar'?'Cerrar jornada':'Guardar'}
        </button>
      </div>
    </section></div>}
  </main>;
}
