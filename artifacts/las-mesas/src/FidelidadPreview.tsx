import { useEffect, useState } from 'react';
import { Link } from 'wouter';

const CLAVE = 'lm-fidelidad-integrada-preview-v1';
const TARJETA = 'lm-mi-tarjeta-preview-v1';
const EVENTO = 'lm-fidelidad-preview';
const ahora = () => new Date().toISOString();
type Ficha = { id: string; nombre: string; alta: string; sellos: number; avisos: boolean; ejemplo?: boolean };
type Oferta = { id: string; titulo: string; detalle: string; destinos: string[]; avisados: string[]; creada: string };
type Estado = { clientes: Ficha[]; ofertas: Oferta[] };

export function fidelidadPreview() {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return host.startsWith('las-mesas-cafe-bar-pizzeria-hamburgueseria-7l') && host.endsWith('.vercel.app') &&
    host !== 'las-mesas-cafe-bar-pizzeria-hamburgueseria-7l1h.vercel.app';
}

const inicial = (): Estado => ({
  clientes: [
    { id: 'LM-DEMO-042', nombre: 'Cliente de ejemplo A', alta: '2026-12-16T12:00:00Z', sellos: 3, avisos: true, ejemplo: true },
    { id: 'LM-DEMO-087', nombre: 'Cliente de ejemplo B', alta: '2026-12-16T12:20:00Z', sellos: 6, avisos: false, ejemplo: true },
  ], ofertas: [],
});
function leer(): Estado {
  try {
    const d = JSON.parse(localStorage.getItem(CLAVE) || 'null');
    if (d && Array.isArray(d.clientes) && Array.isArray(d.ofertas)) return d;
  } catch { /* almacenamiento no disponible */ }
  return inicial();
}
function guardar(d: Estado) {
  localStorage.setItem(CLAVE, JSON.stringify(d));
  window.dispatchEvent(new Event(EVENTO));
}
function miId() { try { return localStorage.getItem(TARJETA); } catch { return null; } }
function useDemo() {
  const [data, setData] = useState(leer);
  useEffect(() => {
    const refrescar = () => setData(leer());
    window.addEventListener(EVENTO, refrescar);
    const cruzado = (e: StorageEvent) => { if (e.key === CLAVE || e.key === TARJETA) refrescar(); };
    window.addEventListener('storage', cruzado);
    return () => { window.removeEventListener(EVENTO, refrescar); window.removeEventListener('storage', cruzado); };
  }, []);
  return data;
}

export function prepararOferta(clientes: Ficha[], destino: string, notificar: boolean) {
  const elegidos = clientes.filter(c => destino === 'todas' || destino === c.id);
  return {
    destinos: elegidos.map(c => c.id),
    avisados: elegidos.filter(c => notificar && c.avisos).map(c => c.id),
  };
}
const panel = { maxWidth: 760, margin: '24px auto', padding: '22px', border: '1px solid #d5bd90', background: '#fffbf2', color: '#312519', borderRadius: 18 };
const fila = { display: 'flex', gap: 12, flexWrap: 'wrap' as const, alignItems: 'center' };
const boton = { border: '1px solid #9a773b', borderRadius: 10, padding: '10px 14px', background: '#ead9ad', color: '#38270f', fontWeight: 700 };
const campo = { minHeight: 40, width: '100%', padding: 8, border: '1px solid #bcaa8f', borderRadius: 8, background: '#fff', color: '#312519' };
const columnas = { display: 'grid', gap: 10, margin: '12px 0' };
function fecha(s: string) { return new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeZone: 'Atlantic/Canary' }).format(new Date(s)); }

export function TarjetaClientePreview({ mesa = '' }: { mesa?: string }) {
  const data = useDemo();
  const [optin, setOptin] = useState(false);
  const [mensaje, setMensaje] = useState('');
  const ficha = data.clientes.find(c => c.id === miId());
  const ofertas = ficha ? data.ofertas.filter(o => o.destinos.includes(ficha.id)) : [];
  function crear() {
    try {
      const d = leer();
      const ya = miId();
      if (ya && d.clientes.some(c => c.id === ya)) return;
      const nueva = { id: 'LM-' + crypto.randomUUID().slice(0, 8).toUpperCase(), nombre: 'Tarjeta sin nombre', alta: ahora(), sellos: 0, avisos: optin };
      localStorage.setItem(TARJETA, nueva.id);
      guardar({ ...d, clientes: [...d.clientes, nueva] });
      setMensaje('Tarjeta de prueba creada. Ya figura en Administración.');
    } catch { setMensaje('No se pudo guardar la tarjeta en este dispositivo.'); }
  }
  function cambiarAvisos(valor: boolean) {
    if (!ficha) return;
    try {
      const d = leer();
      guardar({ ...d, clientes: d.clientes.map(c => c.id === ficha.id ? { ...c, avisos: valor } : c) });
      setMensaje(valor ? 'Avisos de prueba activados.' : 'Avisos de prueba desactivados.');
    } catch { setMensaje('No se pudo guardar la preferencia.'); }
  }
  return <main style={panel}>
    <p><Link href={mesa ? '/carta?mesa=' + mesa : '/carta'}>← Volver a la carta</Link></p>
    <p>LAS MESAS · PIZZERÍA · PREVIEW{mesa && ' · MESA ' + mesa}</p>
    <h1>Tarjeta de sellos de Las Mesas</h1>
    <p>Datos de prueba. No se instala un pase real ni se envían notificaciones.</p>
    {!ficha ? <section style={columnas}>
      <p>Acercar el móvil al NFC no crea ninguna tarjeta. Si quieres una, créala aquí.</p>
      <label><input type="checkbox" checked={optin} onChange={e => setOptin(e.target.checked)} /> Quiero recibir avisos de ofertas (opcional)</label>
      <div><button type="button" style={boton} onClick={crear}>Crear mi tarjeta de prueba</button></div>
    </section> : <>
      <p style={{fontSize: 24}}><strong>{ficha.sellos} sellos</strong> · {ficha.id}</p>
      <label><input type="checkbox" checked={ficha.avisos} onChange={e => cambiarAvisos(e.target.checked)} /> Quiero recibir avisos de ofertas</label>
      <h2>Mis ofertas</h2>
      {!ofertas.length && <p>Todavía no tienes ofertas.</p>}
      {ofertas.map(o => <article key={o.id} style={{ borderTop:'1px solid #d5bd90', paddingTop:8 }}>
        <h3>{o.titulo}</h3><p>{o.detalle}</p>
        {o.avisados.includes(ficha.id) && <small>Aviso simulado</small>}
      </article>)}
    </>}
    {mensaje && <p role="status">{mensaje}</p>}
  </main>;
}

export function TarjetasAdminPreview() {
  const data = useDemo();
  const [tab, setTab] = useState<'clientes'|'ofertas'>('clientes');
  const [buscar, setBuscar] = useState('');
  const [filtro, setFiltro] = useState('todas');
  const [destino, setDestino] = useState('todas');
  const [titulo, setTitulo] = useState('');
  const [detalle, setDetalle] = useState('');
  const [notificar, setNotificar] = useState(false);
  const [estado, setEstado] = useState('');
  const q = buscar.trim().toLocaleLowerCase('es');
  const lista = data.clientes.filter(c => (c.nombre + ' ' + c.id).toLocaleLowerCase('es').includes(q) &&
    (filtro === 'todas' || (filtro === 'con' ? c.avisos : !c.avisos)));
  const alcance = prepararOferta(data.clientes, destino, notificar);
  function publicar(e: React.FormEvent) {
    e.preventDefault();
    const d = leer(), plan = prepararOferta(d.clientes, destino, notificar);
    if (!titulo.trim() || !detalle.trim() || !plan.destinos.length) return;
    try {
      const o = { id: crypto.randomUUID(), titulo: titulo.trim(), detalle: detalle.trim(), creada: ahora(), ...plan };
      guardar({ ...d, ofertas: [o, ...d.ofertas] });
      setEstado('Oferta visible en ' + plan.destinos.length + ' tarjeta(s). Avisos simulados: ' + plan.avisados.length + '.');
      setTitulo('');setDetalle('');
    } catch { setEstado('No se pudo guardar la oferta de prueba.'); }
  }
  return <main style={panel}>
    <p><Link href="/admin">← Administración</Link></p>
    <h1>Tarjetas de sellos</h1>
    <p><strong>Modo Preview.</strong> Esta lista se guarda solo en este navegador. No lee ni escribe clientes reales.</p>
    <div style={fila}>
      <button style={boton} type="button" aria-pressed={tab === 'clientes'} onClick={() => setTab('clientes')}>Clientes ({data.clientes.length})</button>
      <button style={boton} type="button" aria-pressed={tab === 'ofertas'} onClick={() => setTab('ofertas')}>Ofertas</button>
      <a href="/fidelidad-prueba?mesa=1" target="_blank" rel="noopener">Abrir prueba como cliente ↗</a>
    </div>
    {tab === 'clientes' ? <>
      <div style={columnas}>
      <label>Buscar por nombre o código<input type="search" style={campo} value={buscar} onChange={e => setBuscar(e.target.value)} /></label>
      <label>Preferencia de avisos<select style={campo} value={filtro} onChange={e => setFiltro(e.target.value)}>
        <option value="todas">Todas las tarjetas</option><option value="con">Aceptan avisos</option><option value="sin">No aceptan avisos</option>
      </select></label></div>
      {!lista.length && <p>No hay tarjetas con ese filtro.</p>}
      {lista.map(c => <article key={c.id} style={{padding:'12px 0',borderTop:'1px solid #d5bd90'}}>
        <strong>{c.nombre}</strong> · {c.id}<br />
        <span>Alta: {fecha(c.alta)} · {c.sellos} sellos · {c.avisos ? 'Acepta avisos' : 'Sin avisos'}</span>
        {c.sellos >= 6 && <p>Premio pendiente</p>}
        <div><button style={boton} type="button" onClick={() => {setEstado('');setDestino(c.id);setTab('ofertas');}}>Preparar oferta</button></div>
      </article>)}
    </> : <>
      <form style={columnas} onSubmit={publicar}>
        <label>Destinatario<select style={campo} value={destino} onChange={e => setDestino(e.target.value)}>
          <option value="todas">Todas las tarjetas de prueba</option>
          {data.clientes.map(c => <option value={c.id} key={c.id}>{c.nombre} · {c.id}</option>)}
        </select></label>
        <label>Título<input style={campo} required maxLength={70} value={titulo} onChange={e => setTitulo(e.target.value)} placeholder="Ej.: Miércoles de pizza" /></label>
        <label>Detalle y condiciones<textarea style={campo} required maxLength={240} value={detalle} onChange={e => setDetalle(e.target.value)} /></label>
        <label><input type="checkbox" checked={notificar} onChange={e => setNotificar(e.target.checked)} /> Simular un aviso solo a quienes aceptaron</label>
        <small>{alcance.destinos.length} tarjeta(s) verán la oferta · {alcance.avisados.length} aviso(s) simulado(s).</small>
        <div><button style={boton} type="submit">Publicar solo en Preview</button></div>
      </form>
      {estado && <p role="status">{estado}</p>}
      <h2>Ofertas de prueba</h2>
      {!data.ofertas.length && <p>Aún no has publicado ninguna.</p>}
      {data.ofertas.map(o => <article key={o.id} style={{padding:'8px 0',borderTop:'1px solid #d5bd90'}}>
        <strong>{o.titulo}</strong><p>{o.detalle}</p><small>{o.destinos.length} tarjeta(s) · {o.avisados.length} aviso(s) simulado(s)</small>
      </article>)}
    </>}
  </main>;
}
