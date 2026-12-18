import Servicios from './Servicios';
import InstalarPanel from '@/admin/InstalarPanel';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, ClipboardList, LayoutDashboard, Package, Gift, Menu, X, FileText, LogOut, Moon, PartyPopper, Pencil, RefreshCw, Search, Settings, ShieldCheck, Sun, UtensilsCrossed } from 'lucide-react';
import { Link } from 'wouter';
import { CATEGORIES, CATEGORIA_RESERVA, PRODUCTS_LOCALES, notificarMenuActualizado } from '@/products';
import Login, { borrarToken, leerToken } from '@/admin/Login';
import ProductoEditorForm, { type ProductoEditor } from '@/admin/ProductoEditor';
import './admin-motion.css';
import './panel-carta-clara.css';
import ResumenCartaInicio from './ResumenCartaInicio';
import HorarioAdmin from '@/admin/HorarioAdmin';
import DispositivosAutorizados from '@/admin/DispositivosAutorizados';
import { supabaseNavegador } from '@/lib/supabase';
import { useTheme } from '@/ThemeContext';

/**
 * Panel de inventario (/admin/inventario).
 *
 * Dos secciones:
 *   - Disponibilidad: marcar cada producto como Disponible o Agotado.
 *   - Editar carta: crear y modificar los productos de la tabla products de
 *     Neon (nombre, descripcion, precio, imagen y categoria).
 *
 * El acceso es con el usuario staff de Supabase Auth: el navegador manda
 * usuario y contrasena a /api/admin-login, que hace el login en el servidor
 * (la clave secreta nunca sale del servidor) y devuelve el token.
 */

interface ProductoInventario {
  id: number;
  nombre: string;
  descripcion: string;
  precio: number;
  imagen: string | null;
  categoria_id: number | null;
  /** Nombre de la categoría, completado desde la carta si la API no lo envía. */
  categoria?: string | null;
  disponible: boolean;
  option_group_ids?: string[];
}

function precioTexto(valor: number): string {
  return `${Number(valor || 0).toFixed(2).replace('.', ',')} €`;
}

const categoriaLocalPorNombre = new Map(
  PRODUCTS_LOCALES.map((producto) => [producto.name.trim().toLocaleLowerCase('es'), producto.category]),
);

function categoriaDelProducto(producto: ProductoInventario): string {
  const recibida = producto.categoria?.trim();
  if (recibida) return recibida;
  const porId = CATEGORIES.find((categoria) => categoria.id === Number(producto.categoria_id));
  if (porId) return porId.name;
  return categoriaLocalPorNombre.get(producto.nombre.trim().toLocaleLowerCase('es')) ?? CATEGORIA_RESERVA;
}

function EditorRuleta({ token, productos }: { token: string; productos: ProductoInventario[] }) {
  const clavePrueba = 'lm-admin-ruleta-prueba-v1';
  const [ids, setIds] = useState<string[]>([]);
  const [auto, setAuto] = useState(false);
  const [prueba, setPrueba] = useState(false);
  const [carga, setCarga] = useState(true);
  const [listo, setListo] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState('');
  const [error, setError] = useState('');
  const [buscar, setBuscar] = useState('');
  const ruta = '/api/admin-opciones?vista=ruleta';

  useEffect(() => {
    const control = new AbortController();
    setListo(false);
    setCarga(true);
    fetch(ruta, { signal: control.signal, headers: { Authorization: 'Bearer ' + token } })
      .then(async r => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'No se pudo abrir la configuración.');
        let elegidos: unknown = d.ids;
        if (d.simulacion) {
          try { elegidos = JSON.parse(localStorage.getItem(clavePrueba) || 'null'); } catch { elegidos = null; }
        }
        if (control.signal.aborted) return;
        setPrueba(d.simulacion === true);
        setIds(Array.isArray(elegidos) ? elegidos.map(String) : []);
        setAuto(!Array.isArray(elegidos));
        setListo(true);
      })
      .catch(e => { if (!control.signal.aborted) setError(e.message); })
      .finally(() => { if (!control.signal.aborted) setCarga(false); });
    return () => control.abort();
  }, [token]);

  async function guardar() {
    if (!listo || guardando) return;
    if (ids.length > 100) { setError('Selecciona como máximo 100 productos.'); return; }
    setGuardando(true); setError(''); setAviso('');
    try {
      if (prueba) {
        localStorage.setItem(clavePrueba, JSON.stringify(ids));
      } else {
        const r = await fetch(ruta, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ ids }) });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'No se guardaron los premios.');
        setIds(d.ids.map(String));
      }
      setAuto(false);
      setAviso(prueba ? 'Simulación guardada en este navegador. La ruleta real no cambia.' : 'Premios guardados para los nuevos giros.');
    } catch (e) { setError(e instanceof Error ? e.message : 'No se guardaron los premios.'); }
    finally { setGuardando(false); }
  }

  return <section className="lm-admin-dashboard" aria-labelledby="admin-ruleta-titulo">
    <h2 id="admin-ruleta-titulo">Ruleta</h2>
    <p>Selecciona los productos de la carta que quieres regalar. Los agotados no salen en los nuevos giros.</p>
    {prueba && <p className="admin-ok">Modo prueba. Guardar aquí no cambia la ruleta real.</p>}
    {carga && <p role="status">Cargando premios…</p>}
    {error && <p role="alert" className="admin-error">{error}</p>}
    {aviso && <p role="status" className="admin-ok">{aviso}</p>}
    {listo && <>
      {auto && <p>La selección aún es automática. Al guardar, solo se usarán los premios que marques.</p>}
      <label style={{display:'grid',gap:6}}>Buscar producto
        <input type="search" value={buscar} onChange={e => setBuscar(e.target.value)} />
      </label>
      <p><strong>{ids.length} seleccionados</strong> · Si guardas sin seleccionar ninguno, se pausan los nuevos giros.</p>
      <fieldset disabled={guardando} style={{display:'grid',gap:6,maxHeight:420,overflow:'auto',border:'1px solid currentColor',borderRadius:8}}>
        <legend>Productos de la carta</legend>
        {productos.filter(p => p.nombre.toLocaleLowerCase('es').includes(buscar.trim().toLocaleLowerCase('es'))).map(p => {
          const id = String(p.id);
          return <label key={id} style={{display:'flex',gap:8,alignItems:'center',padding:6}}>
            <input type="checkbox" checked={ids.includes(id)} onChange={e => {
              const marcado = e.target.checked;
              setIds(prev => marcado ? [...prev, id] : prev.filter(item => item !== id));
              setAviso('');
            }} />
            {p.nombre} · {precioTexto(p.precio)}{!p.disponible && ' · Agotado'}
          </label>;
        })}
        {!productos.length && <p>No se pudo cargar la carta o está vacía.</p>}
      </fieldset>
      <button type="button" className="admin-boton admin-boton-claro" disabled={guardando || !productos.length} onClick={() => void guardar()} style={{marginTop:12}}>
        {guardando ? 'Guardando…' : 'Guardar premios'}
      </button>
    </>}
  </section>;
}

const Inventario: React.FC = () => {
  const { tema, alternarTema } = useTheme();
  const [token, setToken] = useState<string>(() => leerToken());
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [entrando, setEntrando] = useState(false);
  const [importando, setImportando] = useState(false);
  const [productos, setProductos] = useState<ProductoInventario[]>([]);
  const [cargando, setCargando] = useState(false);
  const [guardando, setGuardando] = useState<number | null>(null);
  const [filtro, setFiltro] = useState<'todos' | 'agotados' | 'disponibles'>('todos');
  const [seccion, setSeccion] = useState<'inicio' | 'disponibilidad' | 'carta' | 'horario' | 'ruleta'>('inicio');
  const [menuAbierto, setMenuAbierto] = useState(false);
  const [menuCompacto, setMenuCompacto] = useState(false);
  const barraLateral = useRef<HTMLElement>(null);
  const barraInferior = useRef<HTMLElement>(null);
  const activadorMenu = useRef<HTMLButtonElement | null>(null);

  function cerrarMenu() {
    setMenuAbierto(false);
    activadorMenu.current?.focus();
  }

  useLayoutEffect(() => {
    const barras = [barraLateral.current, barraInferior.current];
    function colocarResaltado() {
      for (const barra of barras) {
        const activo = barra?.querySelector<HTMLElement>('[aria-current="page"]');
        if (!barra) continue;
        if (!activo) {
          delete barra.dataset.resaltado;
          continue;
        }
        if (!activo.offsetWidth) continue;
        barra.style.setProperty('--activo-x', activo.offsetLeft + 'px');
        barra.style.setProperty('--activo-y', activo.offsetTop + 'px');
        barra.style.setProperty('--activo-ancho', activo.offsetWidth + 'px');
        barra.style.setProperty('--activo-alto', activo.offsetHeight + 'px');
        barra.dataset.resaltado = 'visible';
      }
    }
    colocarResaltado();
    const observador = new ResizeObserver(colocarResaltado);
    for (const barra of barras) if (barra) observador.observe(barra);
    return () => observador.disconnect();
  }, [seccion, token, menuAbierto]);

  useEffect(() => {
    if (!menuAbierto) return;
    barraLateral.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ preventScroll: true });
    function alPulsar(evento: KeyboardEvent) {
      if (evento.key === 'Escape') cerrarMenu();
    }
    document.addEventListener('keydown', alPulsar);
    return () => document.removeEventListener('keydown', alPulsar);
  }, [menuAbierto]);

  function irA(seccion: 'inicio' | 'disponibilidad' | 'carta' | 'horario' | 'ruleta') { setSeleccionados([]); setSeccion(seccion); if (menuAbierto) cerrarMenu(); }
  const [editor, setEditor] = useState<ProductoEditor | null>(null);
  const [busqueda, setBusqueda] = useState('');
  const [busquedaDisponibilidad, setBusquedaDisponibilidad] = useState('');
  const [categoriaFiltro, setCategoriaFiltro] = useState('todas');
  const [seleccionados, setSeleccionados] = useState<number[]>([]);
  const [bulkCargando, setBulkCargando] = useState(false);
  const [dispositivosAbierto, setDispositivosAbierto] = useState(false);
  const [gruposDisponibles, setGruposDisponibles] = useState<
    Array<{ id: string; name: string; type: string; max: number }>
  >([]);

  const cargar = async (tokenActivo: string) => {
    if (!tokenActivo) return;
    setCargando(true);
    try {
      const r = await fetch('/api/admin-productos', {
        headers: { Authorization: 'Bearer ' + tokenActivo },
      });
      const datos = await r.json();
      if (!r.ok) {
        setError(datos?.error ?? 'No se pudo cargar el inventario');
        if (r.status === 401) {
          // Comprobar la sesión por separado antes de echar al administrador del panel.
          await new Promise(resolve => setTimeout(resolve, 350));
          const sesion = await fetch('/api/admin-login?panel=admin', {cache:'no-store',credentials:'same-origin'}).catch(() => null);
          if (sesion?.status === 401 || sesion?.status === 403) { setToken(''); borrarToken(); }
        }
        return;
      }
      setProductos(Array.isArray(datos) ? datos.map((producto) => ({
        ...producto,
        categoria: categoriaDelProducto(producto),
      })) : []);
      setError('');
    } catch {
      setError('No se pudo conectar con el servidor');
    } finally {
      setCargando(false);
    }
  };

  useEffect(() => {
    if (token) {
      void cargar(token);
      return;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cargar grupos de opciones disponibles desde Neon
  useEffect(() => {
    if (!token) return;
    const r = fetch('/api/admin-opciones', {
      headers: { Authorization: 'Bearer ' + token },
    });
    r.then((res) => res.json()).then((data) => {
      setGruposDisponibles(data.grupos ?? []);
    }).catch(() => setGruposDisponibles([]));
  }, [token]);

  const categorias = useMemo(() => Array.from(new Set(productos.map((p) => p.categoria?.trim()).filter((c): c is string => Boolean(c)))).sort((a, b) => a.localeCompare(b, 'es')), [productos]);

  const visibles = useMemo(() => {
    const texto = busquedaDisponibilidad.trim().toLocaleLowerCase('es');
    return productos.filter((p) => {
      if (filtro === 'agotados' && p.disponible) return false;
      if (filtro === 'disponibles' && !p.disponible) return false;
      if (categoriaFiltro !== 'todas' && (p.categoria ?? '') !== categoriaFiltro) return false;
      if (texto && !`${p.nombre} ${p.descripcion ?? ''}`.toLocaleLowerCase('es').includes(texto)) return false;
      return true;
    });
  }, [productos, filtro, busquedaDisponibilidad, categoriaFiltro]);

  const productosCarta = useMemo(() => {
    const texto = busqueda.trim().toLowerCase();
    return productos.filter((p) =>
      (categoriaFiltro === 'todas' || (p.categoria ?? '') === categoriaFiltro) &&
      (!texto || p.nombre.toLocaleLowerCase('es').includes(texto) || String(p.descripcion ?? '').toLocaleLowerCase('es').includes(texto)),
    );
  }, [productos, busqueda, categoriaFiltro]);

  const listaSeleccionable = seccion === 'disponibilidad' ? visibles : productosCarta;

  function alternarSeleccion(id: number) {
    setSeleccionados((actuales) => actuales.includes(id) ? actuales.filter((item) => item !== id) : [...actuales, id]);
  }

  function alternarSeleccionVisibles() {
    const ids = listaSeleccionable.map((p) => p.id);
    const yaEstanTodosSeleccionados = ids.length > 0 && ids.every((id) => seleccionados.includes(id));
    setSeleccionados((actuales) => yaEstanTodosSeleccionados
      ? actuales.filter((id) => !ids.includes(id))
      : Array.from(new Set([...actuales, ...ids])));
  }

  async function cambiarSeleccionados(disponible: boolean) {
    const lista = productos.filter((p) => seleccionados.includes(p.id) && p.disponible !== disponible);
    if (!lista.length) { setSeleccionados([]); return; }
    const accion = disponible ? 'marcar disponibles' : 'marcar agotados';
    if (!window.confirm(`¿Quieres ${accion} ${lista.length} producto${lista.length === 1 ? '' : 's'}?`)) return;
    setBulkCargando(true);
    setError('');
    setAviso('');
    setProductos((actuales) => actuales.map((p) => seleccionados.includes(p.id) ? { ...p, disponible } : p));
    try {
      let fallidos = 0;
      for (let inicio = 0; inicio < lista.length; inicio += 5) {
        const bloque = lista.slice(inicio, inicio + 5);
        const resultados = await Promise.allSettled(bloque.map(async (producto) => {
          const respuesta = await fetch('/api/admin/toggle-availability', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ id: producto.id, is_available: disponible }),
          });
          const datos = await respuesta.json().catch(() => ({}));
          if (!respuesta.ok) throw new Error(datos?.error ?? `No se pudo actualizar ${producto.nombre}`);
        }));
        fallidos += resultados.filter((resultado) => resultado.status === 'rejected').length;
      }
      if (fallidos) {
        await cargar(token);
        setError(fallidos === 1
          ? 'No se pudo actualizar un producto. Se ha vuelto a cargar el inventario.'
          : `No se pudieron actualizar ${fallidos} productos. Se ha vuelto a cargar el inventario.`);
      } else {
        setAviso(`${lista.length} producto${lista.length === 1 ? '' : 's'} actualizado${lista.length === 1 ? '' : 's'} como ${disponible ? 'disponible' : 'agotado'}${lista.length === 1 ? '' : 's'}.`);
      }
      setSeleccionados([]);
      notificarMenuActualizado();
    } finally {
      setBulkCargando(false);
    }
  }

  const agotados = productos.filter((p) => !p.disponible).length;

  function salir() {
    setToken('');
    setProductos([]);
    setError('');
    borrarToken();
    const supabase = supabaseNavegador();
    if (supabase) void supabase.auth.signOut();
    window.location.assign('/login');
  }

  /** Marcar / desmarcar como agotado. */
  async function alternar(producto: ProductoInventario) {
    const nuevo = !producto.disponible;
    setGuardando(producto.id);
    setProductos((lista) =>
      lista.map((p) => (p.id === producto.id ? { ...p, disponible: nuevo } : p)),
    );
    try {
      const r = await fetch('/api/admin/toggle-availability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ id: producto.id, is_available: nuevo }),
      });
      const datos = await r.json();
      if (!r.ok) {
        setError(datos?.error ?? 'No se pudo guardar el cambio');
        void cargar(token);
        return;
      }
      setError('');
      // La carta abierta se refresca sola.
      notificarMenuActualizado();
    } catch {
      setError('No se pudo guardar el cambio');
      void cargar(token);
    } finally {
      setGuardando(null);
    }
  }

  function controlesSeleccion(lista: ProductoInventario[]) {
    const ids = new Set(lista.map((producto) => producto.id));
    const seleccionVisible = seleccionados.filter((id) => ids.has(id)).length;
    const todos = lista.length > 0 && lista.every((producto) => seleccionados.includes(producto.id));
    return <div className="admin-selection-controls">
      <label className="admin-select-all"><input type="checkbox" checked={todos} disabled={bulkCargando || !lista.length} onChange={() => alternarSeleccionVisibles()} /><span>Seleccionar {lista.length} visibles</span></label>
      {seleccionVisible > 0 && <div className="admin-bulk-actions">
        <strong>{seleccionVisible} seleccionados</strong>
        <button type="button" disabled={bulkCargando} onClick={() => void cambiarSeleccionados(false)}>{bulkCargando ? 'Guardando…' : 'Marcar agotados'}</button>
        <button type="button" disabled={bulkCargando} onClick={() => void cambiarSeleccionados(true)}>Marcar disponibles</button>
        <button type="button" className="admin-bulk-clear" disabled={bulkCargando} onClick={() => setSeleccionados([])}>Quitar selección</button>
      </div>}
    </div>;
  }

  /** Importar la carta desde Supabase a la tabla products de Neon. */
  async function importar() {
    setImportando(true);
    setAviso('');
    try {
      const r = await fetch('/api/admin-productos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ accion: 'importar' }),
      });
      const datos = await r.json();
      if (!r.ok) {
        setError(datos?.error ?? 'No se pudo importar la carta');
        return;
      }
      setAviso(
        `Carta importada: ${datos.insertados} nuevos y ${datos.actualizados} actualizados (${datos.total} en total).`,
      );
      await cargar(token);
      notificarMenuActualizado();
    } catch {
      setError('No se pudo importar la carta');
    } finally {
      setImportando(false);
    }
  }

  /** Guardar un producto (nuevo o editado). */
  async function guardarProducto(datos: ProductoEditor) {
    const r = await fetch('/api/admin-productos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({
        accion: 'guardar',
        id: datos.id,
        name: datos.nombre,
        description: datos.descripcion,
        price: datos.precio,
        image_url: datos.imagen,
        category_id: datos.categoria_id,
        is_available: datos.disponible,
        option_group_ids: datos.option_group_ids ?? [],
      }),
    });
    const texto = await r.text();
    let respuesta: any = null;
    try {
      respuesta = JSON.parse(texto);
    } catch {
      /* respuesta no json */
    }
    if (!r.ok) {
      throw new Error(respuesta?.error ?? 'No se pudo guardar el producto');
    }
    setEditor(actual => actual === editor ? null : actual);
    setAviso(
      respuesta?.creado
        ? `Producto "${respuesta?.producto?.name}" creado.`
        : `Producto "${respuesta?.producto?.name}" guardado.`,
    );
    await cargar(token);
    notificarMenuActualizado();
  }

  /** Borrar un producto. */
  async function borrarProducto(id: number) {
    const r = await fetch('/api/admin-productos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ accion: 'borrar', id }),
    });
    const texto = await r.text();
    let respuesta: any = null;
    try {
      respuesta = JSON.parse(texto);
    } catch {
      /* respuesta no json */
    }
    if (!r.ok) {
      throw new Error(respuesta?.error ?? 'No se pudo borrar el producto');
    }
    setEditor(actual => actual === editor ? null : actual);
    setAviso('Producto borrado.');
    await cargar(token);
    notificarMenuActualizado();
  }

  /** Abrir el editor con los datos de un producto. */
  function editarProducto(producto: ProductoInventario) {
    setEditor({
      id: producto.id,
      nombre: producto.nombre,
      descripcion: producto.descripcion ?? '',
      precio: Number(producto.precio ?? 0),
      imagen: producto.imagen ?? null,
      categoria_id: producto.categoria_id ?? null,
      disponible: producto.disponible !== false,
      option_group_ids: producto.option_group_ids ?? [],
    });
  }

  /** Abrir el editor vacio para crear un producto nuevo. */
  function nuevoProducto() {
    setEditor({
      id: null,
      nombre: '',
      descripcion: '',
      precio: 0,
      imagen: null,
      categoria_id: null,
      disponible: true,
      option_group_ids: [],
    });
  }

  if (!token) {
    return <Login destino="/admin/inventario" />;
  }

  return (
    <div className={`admin lm-admin-workspace lm-carta-clara ${menuCompacto ? 'lm-admin-compact' : ''}`}>
      <header className="admin-head">
        <button type="button" className="lm-admin-menu-toggle" aria-label={menuAbierto ? 'Cerrar navegación' : 'Abrir navegación'} aria-expanded={menuAbierto} aria-controls="admin-menu" onClick={(evento) => {
          activadorMenu.current = evento.currentTarget;
          setMenuAbierto(!menuAbierto);
        }}>{menuAbierto ? <X size={22} /> : <Menu size={22} />}</button>
        <div className="admin-logo">
          <img className="logo-3d" src="/images/logo.png" alt="Las Mesas Café & Bar" />
          <span className="admin-eyebrow">
            <UtensilsCrossed size={16} /> Las Mesas
          </span>
          <h1>{seccion === 'inicio' ? 'Centro de operaciones' : seccion === 'carta' ? 'Editar carta' : seccion === 'horario' ? 'Horario' : seccion === 'ruleta' ? 'Ruleta' : 'Inventario'}</h1>
          <span className="lm-edicion-panel">Administración · crema y dorado</span>
          <p className="admin-sub">
            {productos.length} productos · {agotados} agotados
          </p>
        </div>
        <nav id="admin-menu" aria-label="Administración" ref={barraLateral} className={`admin-acciones lm-admin-nav ${menuAbierto ? 'lm-admin-nav-open' : ''}`}>
          <button type="button" className="lm-admin-collapse" onClick={() => setMenuCompacto(!menuCompacto)} aria-label={menuCompacto ? 'Ampliar menú' : 'Plegar menú'} aria-expanded={!menuCompacto}><Menu size={18} /></button>
          <span className="lm-admin-nav-label">GESTIÓN DEL LOCAL</span>
          <button type="button" className="admin-boton admin-boton-claro" aria-current={seccion === 'inicio' ? 'page' : undefined} onClick={() => irA('inicio')}><LayoutDashboard size={18} /> Inicio</button>
          <button type="button" className="admin-boton admin-boton-claro" aria-current={seccion === 'disponibilidad' ? 'page' : undefined} onClick={() => irA('disponibilidad')}><Package size={18} /> Inventario</button>
          <button type="button" className="admin-boton admin-boton-claro" aria-current={seccion === 'carta' ? 'page' : undefined} onClick={() => irA('carta')}><Pencil size={18} /> Editar carta</button>
          <button type="button" className="admin-boton admin-boton-claro" aria-current={seccion === 'ruleta' ? 'page' : undefined} onClick={() => irA('ruleta')}><Gift size={18} /> Ruleta</button>
          <button type="button" className="admin-boton admin-boton-claro" aria-current={seccion === 'horario' ? 'page' : undefined} onClick={() => irA('horario')}><CalendarClock size={18} /> Horario</button>
          <button type="button" className="admin-boton admin-boton-claro" onClick={() => setDispositivosAbierto(true)}>
            <ShieldCheck size={16} /> Dispositivos
          </button>
          <a className="admin-boton admin-boton-claro" href="/admin/cocina-gestion">
            <ClipboardList size={16} /> Cocina
          </a>
          <a className="admin-boton admin-boton-claro" href="/admin/barra">
            <FileText size={16} /> Barra
          </a>
          <a className="admin-boton admin-boton-claro" href="/admin/jornada"><CalendarClock size={16} /> Cierre del día</a>
          <a className="admin-boton admin-boton-claro" href="/admin/facturas">Facturas</a>
          <a className="admin-boton admin-boton-claro" href="/admin/comandas"><ClipboardList size={16} /> Comandas de camarero</a>
          <InstalarPanel panel="admin" className="admin-boton admin-boton-claro" />
          <Link className="admin-boton admin-boton-claro" href="/admin/celebraciones">
            <PartyPopper size={16} /> Celebraciones
          </Link>
          <Link className="admin-boton admin-boton-claro" href="/admin/reservas">
            <CalendarClock size={16} /> Reservas
          </Link>
          <button
            type="button"
            className="admin-boton admin-boton-claro"
            onClick={() => void importar()}
            disabled={importando}
          >
            <UtensilsCrossed size={16} /> {importando ? 'Importando…' : 'Importar carta'}
          </button>
          <Link className="admin-boton admin-boton-claro" href="/admin/opciones">
            <Settings size={16} /> Opciones
          </Link>
          <button
            type="button"
            className="admin-theme-toggle"
            onClick={alternarTema}
            aria-label={tema === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
            aria-pressed={tema === 'dark'}
            title={tema === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
          >
            {tema === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            <span>{tema === 'dark' ? 'Modo claro' : 'Modo oscuro'}</span>
          </button>
          <button
            type="button"
            className="admin-boton admin-boton-claro"
            onClick={() => void cargar(token)}
            disabled={cargando}
          >
            <RefreshCw size={16} /> {cargando ? 'Cargando…' : 'Actualizar'}
          </button>
          <button type="button" className="admin-boton admin-boton-claro" onClick={salir}>
            <LogOut size={16} /> Salir
          </button>
        </nav>
      </header>
      {menuAbierto && <div className="lm-admin-velo" aria-hidden="true" onClick={cerrarMenu} />}

      <div className="lm-admin-content">
      {seccion === 'disponibilidad' && <div className="lm-admin-stats" aria-label="Resumen de inventario">
        <div><span>Productos</span><strong>{cargando ? '…' : productos.length}</strong></div>
        <div><span>Disponibles</span><strong className="lm-stock-ok">{cargando ? '…' : productos.length - agotados}</strong></div>
        <div><span>Agotados</span><strong className="lm-stock-out">{cargando ? '…' : agotados}</strong></div>
      </div>}
      {error && <p className="admin-error">{error}</p>}
      {aviso && <p className="admin-ok">{aviso}</p>}
      <DispositivosAutorizados abierto={dispositivosAbierto} cerrar={() => setDispositivosAbierto(false)} />

      {seccion !== 'inicio' && <div className="admin-pestanas">
        <button
          type="button"
          className={
            seccion === 'disponibilidad' ? 'admin-pestana admin-pestana-activa' : 'admin-pestana'
          }
          onClick={() => { setSeleccionados([]); setSeccion('disponibilidad'); }}
        >
          Disponibilidad
        </button>
        <button
          type="button"
          className={seccion === 'carta' ? 'admin-pestana admin-pestana-activa' : 'admin-pestana'}
          onClick={() => { setSeleccionados([]); setSeccion('carta'); }}
        >
          Editar carta ({productos.length})
        </button>
        <button
          type="button"
          className={seccion === 'horario' ? 'admin-pestana admin-pestana-activa' : 'admin-pestana'}
          onClick={() => { setSeleccionados([]); setSeccion('horario'); }}
        >
          <CalendarClock size={15} /> Horario
        </button>
      </div>}
      {seccion === 'inicio' && <section className="lm-admin-dashboard">
        <ResumenCartaInicio token={token} onDispositivos={() => setDispositivosAbierto(true)} />
        <h2>Accesos rápidos</h2>
        <div className="lm-admin-quick">
          <button onClick={() => irA('disponibilidad')}><Package size={24}/>Inventario</button>
          <button onClick={() => irA('carta')}><Pencil size={24}/>Editar carta</button>
          <button type="button" onClick={() => irA('ruleta')}><Gift size={24}/>Ruleta</button>
          <Link href="/admin/cocina-gestion"><ClipboardList size={24}/>Cocina</Link>
          <Link href="/admin/barra"><FileText size={24}/>Barra</Link>
          <Link href="/admin/reservas"><CalendarClock size={24}/>Reservas</Link>
          <Link href="/admin/celebraciones"><PartyPopper size={24}/>Celebraciones</Link>
          <button onClick={() => irA('horario')}><CalendarClock size={24}/>Horario</button>
          <Link href="/admin/opciones"><Settings size={24}/>Opciones</Link>
        </div>
      </section>}

      {seccion === 'disponibilidad' && (
        <>
          <div className="admin-filtros">
            {(
              [
                ['todos', `Todos (${productos.length})`],
                ['disponibles', `Disponibles (${productos.length - agotados})`],
                ['agotados', `Agotados (${agotados})`],
              ] as const
            ).map(([valor, texto]) => (
              <button
                key={valor}
                type="button"
                className={filtro === valor ? 'admin-ficha admin-ficha-activa' : 'admin-ficha'}
                onClick={() => { setSeleccionados([]); setFiltro(valor); }}
              >
                {texto}
              </button>
            ))}
          </div>
          <div className="admin-inventory-tools">
            <label className="admin-inventory-search"><Search size={17} aria-hidden="true" /><input type="search" value={busquedaDisponibilidad} onChange={(e) => { setBusquedaDisponibilidad(e.target.value); setSeleccionados([]); }} placeholder="Buscar producto…" aria-label="Buscar en disponibilidad" /></label>
            <select className="admin-category-select" value={categoriaFiltro} onChange={(e) => { setCategoriaFiltro(e.target.value); setSeleccionados([]); }} aria-label="Filtrar disponibilidad por categoría">
              <option value="todas">Todas las categorías</option>{categorias.map((categoria) => <option key={categoria} value={categoria}>{categoria}</option>)}
            </select>
          </div>
          {controlesSeleccion(visibles)}

          <ul className="admin-lista">
            {visibles.map((producto) => (
              <li key={producto.id} className="admin-item">
                <label className="admin-item-select"><input type="checkbox" checked={seleccionados.includes(producto.id)} onChange={() => alternarSeleccion(producto.id)} aria-label={`Seleccionar ${producto.nombre}`} /><span /></label>
                {producto.imagen ? (
                  <img className="admin-item-img" src={producto.imagen} alt="" loading="lazy" />
                ) : (
                  <span className="admin-item-img admin-item-sin" aria-hidden="true">
                    {producto.nombre.slice(0, 2).toUpperCase()}
                  </span>
                )}

                <div className="admin-item-info">
                  <strong>{producto.nombre}</strong>
                  {producto.descripcion && <p>{producto.descripcion}</p>}
                  <span className="admin-item-precio">{precioTexto(producto.precio)}</span>
                </div>

                <label
                  className={producto.disponible ? 'admin-switch' : 'admin-switch admin-switch-off'}
                >
                  <input
                    type="checkbox"
                    checked={producto.disponible}
                    disabled={guardando === producto.id}
                    onChange={() => void alternar(producto)}
                  />
                  <span className="admin-switch-pista" aria-hidden="true" />
                  <span className="admin-switch-texto">
                    {guardando === producto.id ? '…' : producto.disponible ? 'Disponible' : 'Agotado'}
                  </span>
                </label>
              </li>
            ))}
            {!visibles.length && <li className="admin-vacio">No hay productos que mostrar.</li>}
          </ul>
        </>
      )}

      {seccion === 'carta' && (
        <section className="lm-editar-carta" aria-labelledby="lm-editar-carta-titulo">
          <div className="lm-carta-titulo"><div><p className="lm-panel-kicker">Negocio · Carta e inventario</p><h2 id="lm-editar-carta-titulo">Editar carta</h2><p>Actualiza lo que verá el cliente cuando guardes.</p></div></div>
          <div className="lm-carta-dividida"><aside className="lm-carta-columna" aria-label="Productos de la carta"><h3>Productos</h3>
          <div className="admin-barra-carta">
            <input
              className="admin-buscar"
              type="search"
              value={busqueda}
              onChange={(e) => { setBusqueda(e.target.value); setSeleccionados([]); }}
              placeholder="Buscar producto…"
              data-testid="input-buscar-producto"
            />
            <select className="admin-category-select" value={categoriaFiltro} onChange={(e) => { setCategoriaFiltro(e.target.value); setSeleccionados([]); }} aria-label="Filtrar carta por categoría">
              <option value="todas">Todas las categorías</option>{categorias.map((categoria) => <option key={categoria} value={categoria}>{categoria}</option>)}
            </select>
            <button
              type="button"
              className="admin-boton"
              onClick={nuevoProducto}
              data-testid="button-nuevo-producto"
            >
              + Añadir Nuevo Producto
            </button>
          </div>
          {controlesSeleccion(productosCarta)}

          <ul className="admin-lista">
            {productosCarta.map((producto) => (
              <li key={producto.id} className="admin-item" data-seleccionado={editor?.id === producto.id}>
                <label className="admin-item-select"><input type="checkbox" checked={seleccionados.includes(producto.id)} onChange={() => alternarSeleccion(producto.id)} aria-label={`Seleccionar ${producto.nombre}`} /><span /></label>
                {producto.imagen ? (
                  <img className="admin-item-img" src={producto.imagen} alt="" loading="lazy" />
                ) : (
                  <span className="admin-item-img admin-item-sin" aria-hidden="true">
                    {producto.nombre.slice(0, 2).toUpperCase()}
                  </span>
                )}

                <div className="admin-item-info">
                  <strong>{producto.nombre}</strong>
                  {producto.descripcion && <p>{producto.descripcion}</p>}
                  <span className="admin-item-precio">{precioTexto(producto.precio)}</span>
                  <span className="admin-item-etiquetas">
                    <em className={producto.disponible ? 'etiqueta-ok' : 'etiqueta-agotado'}>
                      {producto.disponible ? 'Disponible' : 'Agotado'}
                    </em>
                    {producto.categoria && <em className="etiqueta-categoria">{producto.categoria}</em>}
                  </span>
                </div>

                <button
                  type="button"
                  className="admin-boton admin-boton-claro admin-editar"
                  onClick={() => editarProducto(producto)}
                  data-testid={`button-editar-${producto.id}`}
                >
                  <Pencil size={15} /> Editar
                </button>
              </li>
            ))}
            {!productosCarta.length && (
              <li className="admin-vacio">No hay productos que mostrar.</li>
            )}
          </ul>
          </aside>
          <div>{editor ? <ProductoEditorForm
            key={editor.id ?? 'nuevo'}
            incrustado
            producto={editor}
            token={token}
            gruposDisponibles={gruposDisponibles}
            onGuardar={guardarProducto}
            onBorrar={borrarProducto}
            onCerrar={() => setEditor(null)}
          /> : <div className="lm-carta-vacia"><h3>Ficha del producto</h3><p>Selecciona un producto para editar su foto, precio, disponibilidad y opciones.</p></div>}</div>
          </div>
        </section>
      )}

      {seccion === 'ruleta' && <EditorRuleta token={token} productos={productos} />}
      {seccion === 'inicio' && <Servicios token={token} />}
      {seccion === 'horario' && <div className="lm-admin-schedule"><HorarioAdmin token={token} /></div>}

      </div>
      <nav ref={barraInferior} className="lm-admin-bottom" aria-label="Navegación rápida">
        <button aria-current={seccion === 'inicio' ? 'page' : undefined} onClick={() => irA('inicio')}><LayoutDashboard size={20}/>Inicio</button>
        <button aria-current={seccion === 'carta' ? 'page' : undefined} onClick={() => irA('carta')}><Pencil size={20}/>Carta</button>
        <button aria-current={seccion === 'disponibilidad' ? 'page' : undefined} onClick={() => irA('disponibilidad')}><Package size={20}/>Stock</button>
        <Link href="/admin/cocina-gestion"><ClipboardList size={20}/>Cocina</Link>
        <button aria-expanded={menuAbierto} aria-controls="admin-menu" onClick={(evento) => {
          activadorMenu.current = evento.currentTarget;
          setMenuAbierto(!menuAbierto);
        }}><Menu size={20}/>Más</button>
      </nav>
    </div>
  );
};

export default Inventario;
