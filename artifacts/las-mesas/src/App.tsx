import { instanteCanario, existeHoraCanaria, hoyCanarias } from '../api/_hora-canaria';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, Route, Switch, useLocation, useSearch } from 'wouter';
import { ArrowDown, ArrowRight, ArrowUpRight, ChevronDown, Clock3, Globe, MapPin, Menu as MenuIcon, Moon, Phone, Search, ShoppingBag, ShoppingCart, Star, Sun, X } from 'lucide-react';
import './index.css';
import Bienvenida from '@/Bienvenida';
import { ControlSolicitud, datosControl, faltaControl } from './ControlSolicitud';
import { useCart } from '@/CartContext';
import { useTheme } from '@/ThemeContext';
import { useI18n, type Idioma } from '@/I18nContext';
import ProductCard from '@/ProductCard';
import { CLAVES_DIAS, HORARIO_PREDETERMINADO, fechaCanarias, horarioDeHoy, normalizarHorario, obtenerEstadoHorario, textoTramos, type ConfiguracionHorario } from '@/horarios';
import AvisoCookies from '@/AvisoCookies';
import { EVENTO_CONSENTIMIENTO, leerConsentimiento } from '@/privacidad-consentimiento';
import {
  alCambiarMenu,
  CATEGORIES,
  categoriasDe,
  getProductos,
  type Category,
  type Product,
} from '@/products';

const Paneles = lazy(() => import('./admin/Paneles'));
const CartSidebar = lazy(() => import('@/CartSidebar'));
const RuletaPremio = lazy(() => import('@/RuletaPremio'));
const CondicionesVenta = lazy(() => import('@/CondicionesVenta'));
const PoliticaCookies = lazy(() => import('@/PoliticaCookies'));
const AvisoPrivacidad = lazy(() => import('@/AvisoPrivacidad'));
const DeclaracionAccesibilidad = lazy(() => import('@/DeclaracionAccesibilidad'));

const address = 'Pintor Antonio Padrón, 59, Las Mesas Bajas, Las Palmas de Gran Canaria';
const mapsUrl = 'https://www.google.com/maps/place/C.+Pintor+Antonio+Padr%C3%B3n,+59,+35018+Las+Mesas,+Las+Palmas/@28.0991469,-15.4976894,17z/data=!3m1!4b1!4m6!3m5!1s0xc4094784d2465e5:0x2e61ab7822fd4801!8m2!3d28.0991469!4d-15.4976894!16s%2Fg%2F11bw44jbyw?entry=ttu&g_ep=EgoyMDI2MTEwNC4wIKXMDSoASAFQAw%3D%3D';
// Añadir la ruta de una foto real cuando esté disponible en public/assets.
const visitFacadePhoto: string | undefined = undefined;
const directionsUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;
const phone = '+34 928 896 097';
const phoneHref = 'tel:+34928896097';
const whatsapp = '34928896097';
const reviewsUrl = 'https://www.google.com/maps/place//data=!4m3!3m2!1s0xc409545c15692dd:0x541a55e1c584b7c7!12e1?source=g.page.m.ia._&laa=nmx-review-solicitation-ia2';
const instagramUrl = 'https://www.instagram.com/lasmesascafebar/';
const facebookUrl = ''; // Añadir aquí el perfil oficial cuando esté disponible.
const DIAS_SEMANA = ['contacto.dia.lunes', 'contacto.dia.martes', 'contacto.dia.miercoles', 'contacto.dia.jueves', 'contacto.dia.viernes', 'contacto.dia.sabado', 'contacto.dia.domingo'];

function timesForDate(date: string, horario: ConfiguracionHorario) {
  if (!date) return [];
  const festivo = horario.festivos.find((item) => item.fecha === date);
  if (festivo?.cerrado) return [];
  const dia = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
  const tramos = festivo ? festivo.tramos : horario.semanal[dia] ?? [];
  return tramos.flatMap(({ inicio, fin }) => {
    const minutosInicio = Number(inicio.slice(0, 2)) * 60 + Number(inicio.slice(3, 5));
    const minutosFin = Number(fin.slice(0, 2)) * 60 + Number(fin.slice(3, 5));
    const horas: string[] = [];
    for (let minuto = minutosInicio; minuto < minutosFin; minuto += 30) horas.push(`${String(Math.floor(minuto / 60)).padStart(2, '0')}:${String(minuto % 60).padStart(2, '0')}`);
    return horas.filter(hora => existeHoraCanaria(date, hora));
  });
}

// Estado del aviso de pedido (confirmación o cancelación tras el pago).
type AvisoPedido =
  | { tipo: 'verificando' | 'pendiente' }
  | { tipo: 'confirmado'; idPedido: string; codigo: string; total: string; articulos: { name: string; qty: number }[]; mesa?: string }
  | { tipo: 'cancelado' }
  | { tipo: 'error'; mensaje: string }
  | null;

function SelectorIdioma({ idioma, cambiarIdioma, principal }: {
  idioma: Idioma;
  cambiarIdioma: (idioma: Idioma) => void;
  principal?: boolean;
}) {
  const idiomas: Record<Idioma, string> = { es: 'Español', en: 'English', fr: 'Français', de: 'Deutsch' };
  const etiquetas: Record<Idioma, string> = { es: 'Idioma', en: 'Language', fr: 'Langue', de: 'Sprache' };

  return (
    <div className="site-language">
      <Globe size={16} aria-hidden="true" />
      <span aria-hidden="true">{idioma.toUpperCase()}</span>
      <ChevronDown size={13} aria-hidden="true" />
      <select aria-label={etiquetas[idioma]} value={idioma}
        onChange={(event) => cambiarIdioma(event.target.value as Idioma)}
        data-testid={principal ? 'select-language' : undefined}>
        {Object.entries(idiomas).map(([codigo, nombre]) => (
          <option key={codigo} value={codigo} lang={codigo}>{nombre}</option>
        ))}
      </select>
    </div>
  );
}

function App() {
  const [horarioSemanalVisible, setHorarioSemanalVisible] = useState(false);
  const [horaActual, setHoraActual] = useState(() => new Date());
  const [configuracionHorario, setConfiguracionHorario] = useState<ConfiguracionHorario>(() => HORARIO_PREDETERMINADO);
  useEffect(() => {
    const timer = window.setInterval(() => setHoraActual(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    let vigente = true;
    fetch('/api/productos?vista=horario', { cache: 'no-store' }).then(async (respuesta) => {
      if (!respuesta.ok) return;
      const datos = await respuesta.json();
      if (vigente) setConfiguracionHorario(normalizarHorario(datos.horario));
    }).catch(() => undefined);
    return () => { vigente = false; };
  }, []);
  const [activeSlug, setActiveSlug] = useState(CATEGORIES[0].slug);
  const [productos, setProductos] = useState<Product[]>([]);
  const [cartaConfirmada, setCartaConfirmada] = useState(false);
  const [revisionVista, setRevisionVista] = useState(0);
  const [categorias, setCategorias] = useState<Category[]>(CATEGORIES);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [reservationStatus, setReservationStatus] = useState('');
  const [eventStatus, setEventStatus] = useState('');
  const [enviandoCelebracion, setEnviandoCelebracion] = useState(false);
  const [enviandoReserva, setEnviandoReserva] = useState(false);
  const [intentoReserva,nuevaReserva]=useState(0);
  const [intentoEvento,nuevoEvento]=useState(0);
  const [compactHeader, setCompactHeader] = useState(false);
  // Menú móvil: Escape, clic fuera y bloqueo de scroll del fondo.
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!mobileOpen) return;
    const anteriorOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMobileOpen(false); };
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMobileOpen(false);
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.body.style.overflow = anteriorOverflow;
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [mobileOpen]);
  const [reservationDate, setReservationDate] = useState('');
  const [reservationTime, setReservationTime] = useState('');
  const [cartOpen, setCartOpen] = useState(false);
  const [carritoMontado, setCarritoMontado] = useState(false);
  useEffect(() => { if (cartOpen) setCarritoMontado(true); }, [cartOpen]);
  const [cargarRuleta, setCargarRuleta] = useState(false);
  useEffect(() => {
    const actualizar = () => setCargarRuleta(leerConsentimiento()?.ruleta === true);
    actualizar();
    window.addEventListener(EVENTO_CONSENTIMIENTO, actualizar);
    return () => window.removeEventListener(EVENTO_CONSENTIMIENTO, actualizar);
  }, []);
  const [busquedaCarta, setBusquedaCarta] = useState('');
  const [avisoPedido, setAvisoPedido] = useState<AvisoPedido>(null);
  const [location, navegar] = useLocation();
  const search = useSearch();
  const parametrosPedido = new URLSearchParams(search);
  const entregaUrl = parametrosPedido.get('entrega');
  const [entregaElegida, setEntregaElegida] = useState<'recogida' | 'domicilio' | null>(null);
  const [servicios,setServicios] = useState<{reparto:boolean;mesaPermitida:boolean}|null>();
  useEffect(()=>{
    if (location.startsWith('/admin') || location === '/camarero') return;
    let c: AbortController | undefined;
    function cargar() {
      c?.abort();
      const actual = c = new AbortController();
      fetch('/api/productos?vista=servicios',{cache:'no-store',signal:actual.signal})
        .then(async r=>{if(!r.ok) throw Error();return r.json();})
        .then(s=>{if(!actual.signal.aborted) setServicios(s);})
        .catch(()=>{if(!actual.signal.aborted)setServicios(null);});
    }
    cargar();
    const id=window.setInterval(()=>{if(!document.hidden)cargar();},60000);
    window.addEventListener('focus',cargar);
    window.addEventListener('online',cargar);
    return ()=>{c?.abort();clearInterval(id);window.removeEventListener('focus',cargar);window.removeEventListener('online',cargar);};
  },[location,search]);
  const reparto = servicios?.reparto === true;
  const solicitada = entregaElegida ?? (entregaUrl === 'domicilio' ? 'domicilio' : 'recogida');
  useEffect(() => {
    if (entregaUrl === 'domicilio' || entregaUrl === 'recogida') setEntregaElegida(entregaUrl);
  }, [entregaUrl]);
  const tipoEntrega = reparto ? solicitada : 'recogida';
  const mesaQuery = parametrosPedido.get('mesa');
  const mesaActual = mesaQuery && Number.isInteger(Number(mesaQuery)) && Number(mesaQuery) >= 1 && Number(mesaQuery) <= 9
    ? String(Number(mesaQuery))
    : '';
  const rutaActual = location.replace(/\/+$/, '').toLowerCase();
  const esInicio = rutaActual === '' || rutaActual === '/';
  useLayoutEffect(() => {
    if (!esInicio || window.location.hash !== '#carta') return;
    const { pathname, search } = window.location;
    window.history.replaceState(window.history.state, '', pathname + search);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [esInicio]);
  const mostrarCarritoFlotante = esInicio || rutaActual === '/carta';
  const esPanel = rutaActual.startsWith('/admin') || rutaActual === '/camarero' || rutaActual === '/login';
  const [cartaEnPantalla, setCartaEnPantalla] = useState(false);
  useEffect(() => {
    const carta = document.getElementById('carta');
    if (!esInicio || !carta) return;
    if (!('IntersectionObserver' in window)) {
      setCartaEnPantalla(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      setCartaEnPantalla(entry.isIntersecting);
    });
    observer.observe(carta);
    return () => observer.disconnect();
  }, [esInicio]);
  const cartaActiva = (esInicio && cartaEnPantalla) || rutaActual === '/carta' || cartOpen || Boolean(mesaActual);
  useEffect(() => { window.lasMesasPwa?.sync(); }, [rutaActual]);
  const [productosVisibles, setProductosVisibles] = useState(12);
  const { cart, addToCart, clearCart } = useCart();
  const { tema, alternarTema } = useTheme();
  const { idioma, cambiarIdioma, t } = useI18n();
  const estadoHorario = useMemo(() => obtenerEstadoHorario(horaActual, configuracionHorario), [horaActual, configuracionHorario]);
  const textoEstadoHorario = estadoHorario.abierto
    ? `${t('contacto.estado.abierto')} · ${t('contacto.estado.cierra').replace('{hora}', estadoHorario.cierre)}`
    : `${t('contacto.estado.cerrado')}${estadoHorario.hoy
      ? ` · ${t('contacto.estado.abreHoy').replace('{hora}', estadoHorario.apertura)}`
      : estadoHorario.apertura
        ? ` · ${t('contacto.estado.proxima').replace('{dia}', t(DIAS_SEMANA[estadoHorario.dia])).replace('{hora}', estadoHorario.apertura)}`
        : ` · ${t('contacto.estado.sinProxima')}`}`;
  const hours: [string, string][] = configuracionHorario.semanal.map((tramos, indice) => [CLAVES_DIAS[indice], tramos.length ? textoTramos(tramos) : t('contacto.horario.cerrado')] as [string, string]);
  const horarioHoy = useMemo(() => horarioDeHoy(horaActual, configuracionHorario), [horaActual, configuracionHorario]);
  const textoHorarioHoy = horarioHoy.tramos.length ? textoTramos(horarioHoy.tramos) : t('contacto.horario.cerrado');
  const festivosVisibles = configuracionHorario.festivos.filter((festivo) => festivo.fecha >= fechaCanarias(horaActual)).slice(0, 4);
  const idiomaFecha = idioma === 'en' ? 'en-GB' : idioma === 'fr' ? 'fr-FR' : idioma === 'de' ? 'de-DE' : 'es-ES';
  const listaFestivos = festivosVisibles.length > 0 && <div className="home-holiday-hours"><span>{t('contacto.horario.especiales')}</span>{festivosVisibles.map((festivo) => <p key={festivo.fecha}><strong>{festivo.nombre}</strong><time dateTime={festivo.fecha}>{new Intl.DateTimeFormat(idiomaFecha, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Atlantic/Canary' }).format(new Date(`${festivo.fecha}T12:00:00Z`))}</time><b>{festivo.cerrado || !festivo.tramos.length ? t('contacto.horario.cerrado') : textoTramos(festivo.tramos)}</b></p>)}</div>;
  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const activeCategory = categorias.find((c) => c.slug === activeSlug) ?? categorias[0];
  const productosActivos = productos.filter((p) => p.category_slug === activeCategory.slug);
  const textoBusqueda = busquedaCarta.trim().toLocaleLowerCase('es');
  const productosFiltrados = textoBusqueda
    ? productosActivos.filter((p) => `${p.name} ${p.description ?? ''}`.toLocaleLowerCase('es').includes(textoBusqueda))
    : productosActivos;
  useEffect(() => { setProductosVisibles(12); }, [activeSlug, busquedaCarta]);

  useEffect(() => {
    if (esPanel) return;
    let vigente = true;
    let enCurso = false;
    let revision: string | null = null;
    let ultimaCarga = 0;
    let refrescar = true;
    const control = new AbortController();
    async function comprobar(forzar = false) {
      refrescar ||= forzar;
      if (enCurso || !vigente || document.hidden || !navigator.onLine) return;
      enCurso = true;
      const inmediata = refrescar;
      refrescar = false;
      try {
        let version: string | null = null;
        const consulta = new AbortController();
        const abortar = () => consulta.abort();
        control.signal.addEventListener('abort', abortar, { once: true });
        const limite = window.setTimeout(abortar, 1800);
        try {
          const r = await fetch('/api/productos?vista=revision-carta', { signal: consulta.signal });
          if (r.ok) {
            const dato = await r.json();
            if (typeof dato.revision === 'string') version = dato.revision;
          }
        } catch { /* La revisión no sustituye al catálogo. */ }
        finally {
          window.clearTimeout(limite);
          control.signal.removeEventListener('abort', abortar);
        }
        if (!vigente) return;
        const cargar = inmediata || (version !== null && version !== revision) || (!version && Date.now() - ultimaCarga >= 30_000);
        if (!cargar) return;
        ultimaCarga = Date.now();
        const todos = await getProductos(false, control.signal);
        if (!vigente) return;
        revision = version;
        setProductos(todos);
        setCartaConfirmada(true);
        setRevisionVista(n => n + 1);
      } catch {
        revision = null;
        if (vigente) setCartaConfirmada(false);
      } finally {
        enCurso = false;
      }
    }
    const alVolver = () => { if (!document.hidden) void comprobar(true); };
    void comprobar(true);
    const pararEscucha = alCambiarMenu(alVolver);
    const reloj = window.setInterval(() => void comprobar(), cartaActiva ? 1500 : 30000);
    document.addEventListener('visibilitychange', alVolver);
    window.addEventListener('focus', alVolver);
    window.addEventListener('online', alVolver);
    return () => {
      vigente = false;
      control.abort();
      pararEscucha();
      window.clearInterval(reloj);
      document.removeEventListener('visibilitychange', alVolver);
      window.removeEventListener('focus', alVolver);
      window.removeEventListener('online', alVolver);
    };
  }, [esPanel, cartaActiva]);

  // Categorias derivadas del catalogo de productos.
  useEffect(() => {
    const cats = categoriasDe(productos);
    if (cats.length) {
      setCategorias(cats);
      setActiveSlug((previo) =>
        cats.some((c) => c.slug === previo) ? previo : cats[0].slug,
      );
    }
  }, [productos]);
  const reservationTimes = useMemo(() => timesForDate(reservationDate, configuracionHorario), [reservationDate, configuracionHorario]);
  const minDate = hoyCanarias();

  useEffect(() => {
    const onScroll = () => setCompactHeader(window.scrollY > 36);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const params=new URLSearchParams(window.location.search);
    const estado=params.get('pedido');
    const mesa=params.get('mesa') || '';
    const limpia=window.location.pathname+(mesa?'?mesa='+encodeURIComponent(mesa):'');
    const finalizar=()=>{
      try { sessionStorage.removeItem('lmCheckout'); } catch {}
      history.replaceState({},'',limpia+(estado==='cancelado'?'#carta':''));
    };
    if(estado==='cancelado'){
      setAvisoPedido({tipo:'cancelado'});
      finalizar();
      return;
    }
    if(estado!=='ok') return;
    let id=params.get('session_id');
    if(!id) {
      try {
        const previo=JSON.parse(sessionStorage.getItem('lmCheckout') || 'null');
        if(previo && Date.now()-previo.fecha<3600000 && String(previo.mesa)===mesa) id=previo.id;
      } catch {}
    }
    if(!id) {setAvisoPedido({tipo:'pendiente'});return;}
    const endpoint='/api/pedido?session_id='+encodeURIComponent(id);
    let activo=true, timer=0;
    setAvisoPedido({tipo:'verificando'});
    async function consultar(intento:number) {
      let datos;
      try {
        const r=await fetch(endpoint,{cache:'no-store',signal:AbortSignal.timeout(12000)});
        if(r.ok) datos=await r.json();
      } catch { /* Una interrupción no implica que el cobro falló. */ }
      if(!activo) return;
      if(datos?.pagado===true){
        setAvisoPedido({tipo:'confirmado',codigo:String(datos.codigo || ''),idPedido:'',
          total:datos.total,articulos:[],mesa:mesa || undefined});
        clearCart();
        finalizar();
      } else if(datos?.estado==='caducado'){
        setAvisoPedido({tipo:'error',mensaje:'La sesión de pago ha caducado.'});
        finalizar();
      } else if(intento<3) timer=window.setTimeout(()=>consultar(intento+1),2500);
      else setAvisoPedido({tipo:'pendiente'});
    }
    void consultar(0);
    return ()=>{activo=false;window.clearTimeout(timer);};
  }, []);

  /**
   * Envia la solicitud de celebracion al flujo de n8n, que la guarda en la
   * tabla solicitudes_celebracion de Neon.
   */
  async function enviarCelebracion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formulario = event.currentTarget;
    if (!formulario.reportValidity() || enviandoCelebracion) return;
    const data = new FormData(formulario);

    if (faltaControl(data)) return setEventStatus('Completa la verificación antes de enviar.');
    setEnviandoCelebracion(true);
    setEventStatus('');

    try {
      const respuesta = await fetch('/api/solicitud-celebracion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...datosControl(data),
          nombre: String(data.get('eventName') ?? ''),
          contacto: String(data.get('eventContact') ?? ''),
          tipoEvento: String(data.get('type') ?? ''),
          fechaAproximada: String(data.get('eventDate') ?? ''),
          numeroPersonas: Number(data.get('eventPeople') ?? 0),
          detalles: String(data.get('details') ?? ''),
        }),
      });

      const texto = await respuesta.text();
      let datos: any = null;
      try {
        datos = JSON.parse(texto);
      } catch {
        /* respuesta no json */
      }

      if (!respuesta.ok) {
        setEventStatus(
          datos?.error ?? 'No hemos podido enviar la solicitud. Inténtalo de nuevo.',
        );
        return;
      }

      setEventStatus(`Solicitud recibida${datos?.codigo ? ` · Referencia ${datos.codigo}` : ''}. Te contactaremos para preparar la propuesta; todavía no es una reserva confirmada.`);
      formulario.reset();
    } catch {
      setEventStatus(
        'No hemos podido enviar la solicitud. Inténtalo de nuevo o llámanos al ' +
          '+34 928 896 097.',
      );
    } finally {
      nuevoEvento(n=>n+1);
      setEnviandoCelebracion(false);
    }
  }

  async function enviarReserva(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formulario = event.currentTarget;
    if (!formulario.reportValidity() || enviandoReserva) return;
    const data = new FormData(formulario);
    if (faltaControl(data)) return setReservationStatus('Completa la verificación antes de enviar.');
    setEnviandoReserva(true);
    setReservationStatus('');
    try {
      const respuesta = await fetch('/api/solicitud-celebracion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...datosControl(data),
          tipoSolicitud: 'reserva',
          nombre: String(data.get('name') ?? ''),
          contacto: String(data.get('contact') ?? ''),
          fecha: String(data.get('date') ?? ''),
          hora: String(data.get('time') ?? ''),
          numeroPersonas: Number(data.get('people') ?? 0),
          comentarios: String(data.get('comments') ?? ''),
        }),
      });
      const datos = await respuesta.json().catch(() => ({}));
      if (!respuesta.ok) {
        setReservationStatus(datos?.error ?? 'No se pudo enviar la solicitud. Inténtalo de nuevo.');
        return;
      }
      const aviso = datos?.alertaEnviada === false ? ' Hemos guardado tu solicitud, pero el aviso al local no se pudo enviar; llámanos para confirmar que la hemos visto.' : ' El equipo del local revisará la disponibilidad y te confirmará.';
      setReservationStatus(`Solicitud recibida${datos?.codigo ? ` · Referencia ${datos.codigo}` : ''}.${aviso} La mesa todavía no está confirmada.`);
      formulario.reset();
      setReservationDate('');
      setReservationTime('');
    } catch {
      setReservationStatus('No se pudo enviar la solicitud. Inténtalo de nuevo o llámanos al +34 928 896 097.');
    } finally {
      nuevaReserva(n=>n+1);
      setEnviandoReserva(false);
    }
  }

  function sendWhatsApp(event: FormEvent<HTMLFormElement>, kind: 'reserva' | 'evento') {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    const lines = kind === 'reserva'
      ? [`Solicitud de reserva — Pizzeria Las Mesas`, `Nombre: ${data.get('name')}`, `Contacto: ${data.get('contact')}`, `Fecha: ${data.get('date')}`, `Hora: ${data.get('time')}`, `Personas: ${data.get('people')}`, `Comentarios: ${data.get('comments') || 'Sin comentarios'}`]
      : [`Consulta de evento — Pizzeria Las Mesas`, `Nombre: ${data.get('eventName')}`, `Contacto: ${data.get('eventContact')}`, `Tipo de evento: ${data.get('type')}`, `Fecha aproximada: ${data.get('eventDate')}`, `Personas: ${data.get('eventPeople')}`, `Detalles: ${data.get('details')}`];
    window.open(`https://wa.me/${whatsapp}?text=${encodeURIComponent(lines.join('\n'))}`, '_blank', 'noopener,noreferrer');
    const message = 'Se ha preparado tu mensaje de WhatsApp. Revísalo y pulsa «Enviar» para hacernos llegar la solicitud. No es una reserva confirmada.';
    kind === 'reserva' ? setReservationStatus(message) : setEventStatus(message);
  }

  if (esPanel) return (
    <Suspense fallback={<p role="status">Cargando panel…</p>}>
      <Paneles rutaActual={rutaActual} />
    </Suspense>
  );

  // ===== Portada: pedidos, reservas y la información del local =====
  const agregarDesdeCarta: NonNullable<React.ComponentProps<typeof ProductCard>['onAddToCart']> = (product) => {
    addToCart({
      id: String(product.id || product.name),
      name: product.name,
      price: product.price,
      image: product.image,
      opciones: product.opciones ?? [],
      nota: product.nota ?? '',
    });
    setCartOpen(true);
  };

  const paginaCarta = (
    <>
      <section className="menu-section section-pad" id="carta" tabIndex={-1}>
        <div className="shell">
          <div className="menu-heading"><div><p className="eyebrow"><span className="gold-dot" /> {t('carta.titulo')}</p><h2>{t('carta.titulo')}<span>.</span></h2><p className="section-lede">{t('carta.desc')}</p></div><a className="button button-outline" href="/assets/carta-las-mesas.pdf" download="carta-las-mesas.pdf" data-testid="link-download-menu">{t('carta.descargar')} <ArrowDown size={16} /></a></div>
          {mesaActual ? (
            <p className="menu-order-table">{t('home.order.table')} {mesaActual}</p>
          ) : (
            <fieldset className="menu-order-mode">
              <legend>{t('carrito.tipoEntrega')}</legend>
              <div>
                {(reparto ? ['domicilio','recogida'] as const : ['recogida'] as const).map((tipo) => (
                  <label key={tipo}>
                    <input type="radio" name="tipo-entrega-carta" value={tipo} checked={tipoEntrega === tipo} onChange={() => setEntregaElegida(tipo)} />
                    <span>{t(`carrito.${tipo}`)}</span>
                  </label>
                ))}
              </div>
              {tipoEntrega === 'domicilio' && <p className="section-lede mt-2 max-w-xl text-sm">{t('carrito.avisoDomicilio')}</p>}
            </fieldset>
          )}
          <div className="menu-experience">
            <div
              className="category-list overflow-x-auto whitespace-nowrap px-4 min-w-0"
              role="tablist"
              aria-label="Categorías de la carta"
              aria-orientation="vertical"
            >
              {categorias.map((category, index) => <button key={category.slug} className={activeCategory.slug === category.slug ? 'category-tab active' : 'category-tab'} role="tab" tabIndex={activeCategory.slug === category.slug ? 0 : -1} id={`tab-${index}`} aria-selected={activeCategory.slug === category.slug} aria-controls="menu-panel" onClick={() => setActiveSlug(category.slug)} onKeyDown={(e) => { const next = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? (index + 1) % categorias.length : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? (index - 1 + categorias.length) % categorias.length : -1; if (next >= 0) { e.preventDefault(); document.getElementById(`tab-${next}`)?.focus(); setActiveSlug(categorias[next].slug); } }} data-testid={`tab-category-${index}`}><span>{String(index + 1).padStart(2, '0')}</span>{category.name}<ArrowRight size={14} /></button>)}
              <p className="menu-download-note">{t('carta.download')}</p>
            </div>
            <div className="menu-panel" role="tabpanel" id="menu-panel" aria-labelledby={`tab-${categorias.findIndex((c) => c.slug === activeCategory.slug)}`} key={activeCategory.slug}>
              <div className="panel-title"><div><span className="eyebrow">{t('carta.enMesa')}</span><h3>{activeCategory.name}</h3></div><span className="dish-count" aria-live="polite">{productosFiltrados.length} {textoBusqueda ? t(productosFiltrados.length === 1 ? 'carta.resultado' : 'carta.resultados') : t(productosFiltrados.length === 1 ? 'carta.producto' : 'carta.productos')}</span></div>
              <div className="carta-busqueda-wrap">
                <label className="carta-busqueda">
                  <Search size={18} aria-hidden="true" />
                  <input
                    type="search"
                    value={busquedaCarta}
                    onChange={(event) => setBusquedaCarta(event.target.value)}
                    placeholder={t('carta.buscar')}
                    aria-label={t('carta.buscarAria')}
                    data-testid="input-buscar-carta"
                  />
                  {busquedaCarta && <button type="button" onClick={() => setBusquedaCarta('')} aria-label={t('carta.borrarBusqueda')}>×</button>}
                </label>
              </div>
              <div className="dish-list dish-grid grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
                {productosFiltrados.slice(0, productosVisibles).map((producto) => (
                  <ProductCard
                    key={producto.id}
                    product={producto}
                    onAddToCart={agregarDesdeCarta}
                    showSizeSelector={false}
                  />
                ))}
                {productosFiltrados.length === 0 && (
                  <div className="carta-sin-resultados">
                    <strong>{t('carta.noEncontrado')}</strong>
                    <span>{t('carta.pruebaBusqueda')}</span>
                    {busquedaCarta && <button type="button" onClick={() => setBusquedaCarta('')}>{t('carta.verCategoria')}</button>}
                  </div>
                )}
              </div>

              {productosFiltrados.length > productosVisibles && (
                <div className="carta-mas-wrap">
                  <button
                    type="button"
                    className="button button-outline carta-mas"
                    onClick={() => setProductosVisibles((n) => n + 12)}
                    data-testid="button-cargar-mas"
                  >
                    Ver más ({productosFiltrados.length - productosVisibles} restantes) <ArrowDown size={16} />
                  </button>
                </div>
              )}
              <p className="allergen-note"><b>{t('carta.alergenos.texto')}</b> · G = gluten · H = huevo · L = lácteos · P = pescado · CR = crustáceos · MO = moluscos · S = sulfitos · MZ = mostaza.<br />Información orientativa. Si tienes alergia o intolerancia, avísanos para confirmar los ingredientes.</p>
              {activeCategory.slug === 'bocadillos-calientes' && <p className="allergen-note">{t('carta.bocadillos')}</p>}
              <p className="allergen-note">{t('carta.asteriscos')}</p>
            </div>
          </div>
        </div>
      </section>
    </>
  );

  const paginaInicio = (
    <>
    <section className="home-hero" aria-labelledby="home-title">
      <div className="home-hero-content">
        <h1 className="home-hero-title" id="home-title">
          {t('home.hero.titulo1')}<br /><em>{t('home.hero.titulo2')}</em>
        </h1>
        <p className="home-hero-desc">{t('home.hero.desc2')}</p>
        <button type="button" className="home-hero-cta" data-testid="link-ver-carta-inicio"
          onClick={() => {
            const carta = document.getElementById('carta');
            carta?.focus({ preventScroll: true });
            carta?.scrollIntoView({ block: 'start', behavior: 'instant' });
          }}>
          {t('home.order.now')} <ArrowRight size={18} aria-hidden="true" />
        </button>
        <div className="home-hero-links">
          <Link href="/reservas" data-testid="link-reservar-inicio">{t('home.acceso.reserva')}</Link>
          <Link href="/celebraciones" data-testid="link-celebraciones-inicio">{t('home.acceso.celebraciones')}</Link>
        </div>
      </div>
      <div className="home-hero-scene" aria-hidden="true">
        <img className="home-hero-scene-image" src="/assets/portada-1120.webp" width="1120" height="840"
          srcSet="/assets/portada-640.webp 640w, /assets/portada-1120.webp 1120w" sizes="(max-width: 800px) 100vw, 79vw" alt="" fetchPriority="high" />
      </div>
    </section>
    {paginaCarta}
    <section className="home-about section-pad" id="conocenos" aria-labelledby="home-about-title">
      <div className="shell home-about-grid">
        <figure className="home-about-photo">
          <img src="/assets/local-billar-1.webp" alt="Mesas y billar en el interior de Pizzeria Las Mesas" width="896" height="1195" loading="lazy" decoding="async" />
          <figcaption>{t('home.galeria.billar')} <span>· Las Mesas, Gran Canaria</span></figcaption>
        </figure>
        <div className="home-about-copy">
          <p className="eyebrow"><span className="gold-dot" /> {t('casa.titulo')}</p>
          <h2 id="home-about-title">{t('local.volver.cena')}<br /><em>{t('local.quedate')}</em></h2>
          <p>{t('local.esencia.p1')}</p>
          {reparto && <p>{t('local.esencia.p2')}</p>}
          <div className="home-about-tags"><span>{t('home.galeria.compartir')}</span><span>{t('home.galeria.billar')}</span><span>Las Mesas · Gran Canaria</span></div>
          <Link className="home-about-more" href="/local">{t('home.acceso.conocenos')}</Link>
        </div>
      </div>
    </section>
    <section className="home-visit section-pad" id="como-llegar" aria-labelledby="home-visit-title">
      <div className="shell">
        <div className="home-visit-heading">
          <div><p className="eyebrow"><span className="gold-dot" /> {t('contacto.titulo')}</p><h2 id="home-visit-title">{t('contacto.ven')}<span>.</span></h2><p>{t('contacto.intro')}</p></div>
        </div>
        <div className="home-visit-grid">
          <article className="home-visit-card home-visit-address">
            <div>
              <span className="home-visit-icon"><MapPin size={22} aria-hidden="true" /></span>
              <p className="eyebrow">{t('contacto.direccion')}</p>
              <address>{address}</address>
              <div className="home-visit-actions">
                <a className="home-visit-directions" href={directionsUrl} target="_blank" rel="noreferrer">
                  {t('contacto.comoLlegar')} <ArrowUpRight size={16} aria-hidden="true" />
                </a>
                <a className="home-visit-call" href={phoneHref}>
                  <Phone size={16} aria-hidden="true" /> {t('home.visita.llamar')}
                </a>
              </div>
            </div>
            {visitFacadePhoto && <img className="home-visit-facade" src={visitFacadePhoto} alt={t('home.visita.fachada')} loading="lazy" decoding="async" />}
          </article>
          <article className="home-visit-card home-visit-hours" id="horario-inicio">
            <div className="home-visit-card-title"><span className="home-visit-icon"><Clock3 size={22} aria-hidden="true" /></span><div><p className="eyebrow">{t('contacto.horario')}</p><p className={`hours-status ${estadoHorario.abierto ? 'is-open' : 'is-closed'}`} role="status" aria-live="polite"><span aria-hidden="true" />{textoEstadoHorario}</p></div></div>
            <dl className="home-visit-schedule" id="home-visit-weekly-hours" data-expanded={horarioSemanalVisible}>
              {hours.map(([day, time], index) => {
                const esHoy = index === horarioHoy.dia;
                return (
                  <div className={esHoy ? 'hours-row is-today' : 'hours-row'} key={day} aria-current={esHoy ? 'date' : undefined}>
                    <dt>{t(day)}{esHoy && <span className="home-visit-today">{t('home.visita.hoy')}</span>}</dt>
                    <dd>{esHoy ? textoHorarioHoy : time}</dd>
                  </div>
                );
              })}
            </dl>
            <button className="home-visit-hours-toggle" type="button" aria-expanded={horarioSemanalVisible}
              aria-controls="home-visit-weekly-hours" onClick={() => setHorarioSemanalVisible((visible) => !visible)}>
              {t(horarioSemanalVisible ? 'home.visita.ocultarSemana' : 'home.visita.verSemana')}
              <ArrowDown size={16} aria-hidden="true" />
            </button>
            {listaFestivos}
          </article>
        </div>
      </div>
    </section>
    {reviewsUrl && <section className="home-review section-pad" aria-labelledby="home-review-title">
      <div className="shell">
        <div className="home-review-card">
          <span className="home-review-star" aria-hidden="true"><Star size={27} /></span>
          <div className="home-review-copy">
            <p className="eyebrow">{t('home.resenas.eyebrow')}</p>
            <h2 id="home-review-title">{t('home.resenas.titulo')}</h2>
            <p>{t('home.resenas.desc')}</p>
          </div>
          <a className="social-review-cta home-review-cta" href={reviewsUrl} target="_blank" rel="noopener noreferrer" aria-label={t('home.resenas.boton')}>
            <Star size={17} fill="currentColor" aria-hidden="true" />
            <span>{t('home.resenas.boton')}</span>
            <ArrowUpRight size={16} aria-hidden="true" />
          </a>
        </div>
      </div>
    </section>}
    </>
  );

  const paginaLocal = (
    <>
      <section className="essence section-pad" id="esencia" aria-labelledby="esencia-title">
        <div className="shell essence-grid">
          <div className="section-index">01 <span>— LA CASA</span></div>
          <div className="essence-title"><p className="eyebrow">{t('casa.titulo')}</p><h2 id="esencia-title">{t('local.volver.cena')}<br /><em>{t('local.quedate')}</em></h2></div>
          <div className="essence-text"><p>{t('local.esencia.p1')}</p>{reparto && <p>{t('local.esencia.p2')}</p>}<a className="text-link dark-link" href="#contacto">{t('local.contacto')} <ArrowRight size={15} /></a></div>
        </div>
      </section>
      <section className="gallery-section section-pad" id="local-galeria" aria-labelledby="gallery-title">
        <div className="shell">
          <div className="gallery-heading">
            <div><p className="eyebrow"><span className="gold-dot" /> Una mesa para cada plan</p><h2 id="gallery-title">{t('home.galeria.titulo')}<span>.</span></h2></div>
            <p>{t('home.galeria.desc')}</p>
          </div>
          <div className="gallery-grid">
            <figure className="gallery-card gallery-card-tall">
              <img src="/assets/local-billar-1.webp" alt="Mesa de billar y mesas del comedor de Las Mesas" width="896" height="1195" loading="lazy" decoding="async" />
              <figcaption><span>{t('casa.billar')}</span><small>{t('home.galeria.billar')}</small></figcaption>
            </figure>
            <figure className="gallery-card">
              <img src="/assets/platos-compartir.jpg" alt="Selección fotografiada de platos para compartir de la carta" width="550" height="440" loading="lazy" decoding="async" />
              <figcaption><span>{t('casa.compartir')}</span><small>Platos de la carta</small></figcaption>
            </figure>
            </div>
          <p className="gallery-note">{t('home.galeria.desc')}</p>
          <div className="house-note"><span className="note-mark">LM</span><p>«La mejor jugada<br />{t('cita.sub')}»</p><span className="note-rule" /><span className="eyebrow">Las Mesas · Gran Canaria</span></div>
        </div>
      </section>
      <section className="contact-section section-pad" id="contacto" aria-labelledby="contacto-title">
        <div className="shell">
          <div className="contact-heading"><div><p className="eyebrow"><span className="gold-dot" /> {t('contacto.titulo')}</p><h2 id="contacto-title">{t('contacto.ven')}<span>.</span></h2><p className="contact-lede">{t('contacto.intro')}</p></div><a className="button button-outline" href={mapsUrl} target="_blank" rel="noreferrer" data-testid="link-maps">{t('contacto.comoLlegar')} <ArrowUpRight size={16} /></a></div>
          <div className="contact-grid">
            <div className="address-block"><MapPin size={21} aria-hidden="true" /><span className="eyebrow">{t('contacto.direccion')}</span><address className="break-words">{address}</address></div>
            <div className="hours-block" id="horario" aria-labelledby="horario-title"><Clock3 size={21} aria-hidden="true" /><h3 className="eyebrow" id="horario-title">{t('contacto.horario')}</h3><dl className="hours-list">{hours.map(([day, time]) => <div className="hours-row" key={day}><dt>{t(day)}</dt><dd>{time}</dd></div>)}</dl>{listaFestivos}<p className={`hours-status ${estadoHorario.abierto ? 'is-open' : 'is-closed'}`} role="status" aria-live="polite" aria-atomic="true"><span aria-hidden="true" />{textoEstadoHorario}</p></div>
            <div className="phone-block"><Phone size={21} aria-hidden="true" /><span className="eyebrow">{t('contacto.llamanos')}</span><a href={phoneHref} data-testid="link-call-footer">{phone}</a><p>{t('contacto.llamamos.desc')}</p></div>
          </div>
          {/* La URL de las reseñas NO se imprime: se muestra como enlace para
              que no aparezca el texto gigante que rompía el móvil. */}
          {(instagramUrl || reviewsUrl) && <div className="social-editable">
            <span className="eyebrow">{t('contacto.social')}</span>
            <p>{t('contacto.redes')}</p>
            {instagramUrl && <span className="min-w-0 break-words">
              {t('contacto.instagram')}: {' '}
              <a href={instagramUrl} target="_blank" rel="noreferrer">{t('contacto.verPerfil')}</a>
            </span>}
            {facebookUrl && <span className="min-w-0 break-words">
              {t('contacto.facebook')}: <a href={facebookUrl} target="_blank" rel="noreferrer">{t('contacto.verPerfil')}</a>
            </span>}
            {reviewsUrl && <a className="social-review-cta" href={reviewsUrl} target="_blank" rel="noreferrer" aria-label={t('contacto.escribirResena')}>
              <Star size={16} fill="currentColor" aria-hidden="true" />
              <span>{t('contacto.escribirResena')}</span>
              <ArrowUpRight size={15} aria-hidden="true" />
            </a>}
          </div>}
        </div>
      </section>
    </>
  );

  const paginaCelebraciones = (
    <>
      <section className="celebration section-pad" id="celebraciones">
        <div className="shell celebration-grid">
          <div className="celebration-copy"><p className="eyebrow"><span className="gold-dot" /> Un motivo para juntarse</p><h2>{t('celebrar.titulo2')}<br /><em>{t('celebrar.titulo3')}</em></h2><p>{t('celebrar.desc')}</p><div className="celebration-tags"><span>{t('form.cumple')}</span><span>Cenas de empresa</span><span>Otros encuentros</span></div></div>
          <form className="form-card event-form" onSubmit={(e) => void enviarCelebracion(e)}>
            <span className="eyebrow">{t('celebrar.boton')}</span><h3>{t('celebrar.submit')}</h3>
            <div className="field-grid">
              <label>{t('form.nombre')}<input name="eventName" required autoComplete="name" placeholder={t('form.nombre.ph')} data-testid="input-event-name" /></label>
              <label>{t('form.contacto')}<input name="eventContact" required autoComplete="on" pattern="(?:[^@ ]+@[^@ ]+\\.[^@ ]+|\\+?[0-9][0-9 .()\\-]{7,})" title={t('form.contacto.title')} placeholder={t('form.contacto.ph')} data-testid="input-event-contact" /></label>
              <label>{t('form.tipoEvento')}<select name="type" defaultValue="" required data-testid="select-event-type"><option value="" disabled>{t('form.elige')}</option><option>{t('form.cumple')}</option><option>{t('form.cenaEmpresa')}</option><option>{t('form.otro')}</option></select></label>
              <label>{t('form.fecha')}<input type="date" name="eventDate" min={minDate} required data-testid="input-event-date" /></label>
              <label>{t('form.personas')}<input type="number" min="1" max="100" name="eventPeople" required placeholder={t('form.personas.ph')} data-testid="input-event-people" /></label>
              <label className="full-field">{t('form.detalles')}<textarea name="details" required rows={3} placeholder={t('form.detalles.ph')} data-testid="input-event-details" /></label>
            </div>
            <ControlSolicitud key={intentoEvento} accion="celebracion" />
            <button className="button button-gold form-submit" type="submit" disabled={enviandoCelebracion} data-testid="button-event-submit">
              {enviandoCelebracion ? 'Enviando…' : 'Enviar solicitud'}
              <ArrowRight size={16} />
            </button>
            <p className="form-disclaimer">{t('form.celebrar.desc')}</p>
            {eventStatus && <p className="form-status" role="status" data-testid="status-event">{eventStatus}</p>}
          </form>
        </div>
      </section>
    </>
  );

  const paginaReservas = (
    <>
      <section className="reservation section-pad" id="reserva">
        <div className="shell reservation-grid">
          <div className="reservation-intro"><p className="eyebrow">{t('reserva.titulo1')}</p><h2>{t('reserva.titulo2')}<br /><em>{t('reserva.titulo3')}</em></h2><p>Cuéntanos cuándo vienes y cuántos sois. Guardaremos tu solicitud y el equipo te confirmará la disponibilidad.</p><div className="direct-call"><span>{t('reserva.prefieres')}</span><a href={phoneHref} data-testid="link-call-reservation"><Phone size={16} /> {phone}</a></div></div>
          <form className="form-card reservation-form" onSubmit={(e) => void enviarReserva(e)}>
            <span className="eyebrow">{t('reserva.submit')}</span>
            <div className="field-grid">
              <label>{t('form.nombre')}<input name="name" required autoComplete="name" placeholder={t('form.nombre.ph')} data-testid="input-reservation-name" /></label>
              <label>{t('form.contacto')}<input name="contact" required autoComplete="on" pattern="(?:[^@ ]+@[^@ ]+\\.[^@ ]+|\\+?[0-9][0-9 .()\\-]{7,})" title="Introduce un teléfono válido o un correo electrónico." placeholder={t('form.nombre.ph')} data-testid="input-reservation-contact" /></label>
              <label>{t('form.fechaReserva')}<input type="date" name="date" min={minDate} required value={reservationDate} onChange={(event) => { setReservationDate(event.target.value); setReservationTime(''); }} data-testid="input-reservation-date" /></label>
              <label>{t('form.hora')}<select name="time" required value={reservationTime} onChange={(event) => setReservationTime(event.target.value)} disabled={!reservationDate || !reservationTimes.length} data-testid="select-reservation-time"><option value="" disabled>{!reservationDate ? 'Elige primero una fecha' : reservationTimes.length ? 'Elige una hora' : t('form.horaNoDisponible')}</option>{reservationTimes.map((time) => <option key={time}>{time}</option>)}</select></label>
              {reservationTime && <small role="status">{instanteCanario(reservationDate, reservationTime)?.avisoHorario}</small>}
              <label>{t('form.personas')}<input type="number" min="1" max="20" name="people" required placeholder="Ej. 4" data-testid="input-reservation-people" /></label>
              <label className="full-field">{t('form.comentarios')} <span className="optional">{t('form.opcional')}</span><textarea name="comments" rows={2} placeholder={t('form.comentarios.ph')} data-testid="input-reservation-comments" /></label>
            </div>
            <ControlSolicitud key={intentoReserva} accion="reserva" />
            <button className="button button-gold form-submit" type="submit" disabled={enviandoReserva} data-testid="button-reservation-submit">{enviandoReserva ? 'Enviando…' : 'Enviar solicitud'} <ArrowRight size={16} /></button>
            <p className="form-disclaimer">Recibirás un aviso de que la solicitud llegó. La reserva solo queda confirmada cuando el local te responda.</p>
            {reservationStatus && <p className="form-status" role="status" data-testid="status-reservation">{reservationStatus}</p>}
          </form>
        </div>
      </section>
    </>
  );

  return (
    <>
      <a className="skip-link" href="#contenido-principal">{t('accesibilidad.saltar')}</a>
      {avisoPedido && (
        <div className={`pedido-aviso pedido-aviso-${avisoPedido.tipo}`} role="status" data-testid="pedido-aviso">
          <div className="pedido-aviso-inner">
            {avisoPedido.tipo === 'verificando' && <strong>Estamos verificando tu pago…</strong>}
            {avisoPedido.tipo === 'pendiente' && (
              <div><strong>Pago pendiente de confirmación</strong>
                <p>Evita pagar otra vez. Si el cargo aparece en tu banco, consulta con el local.</p>
                <button type="button" onClick={()=>window.location.reload()}>Volver a comprobar</button>
              </div>
            )}
            {avisoPedido.tipo === 'confirmado' && (
              <>
                <span className="pedido-aviso-icon" aria-hidden="true">✓</span>
                <div>
                  <strong>{t('pedido.confirmado')}</strong>
                  <p>
                    {avisoPedido.mesa
                      ? `Tu pedido para la mesa ${avisoPedido.mesa} está confirmado.`
                      : 'Hemos confirmado tu pago.'}
                    {avisoPedido.codigo && <>{' '}{t('pedido.codigo')} <b>{avisoPedido.codigo}</b>.</>}
                    {avisoPedido.idPedido && <>{' '}{t('pedido.referencia')} <b>{avisoPedido.idPedido}</b>.</>}
                    {avisoPedido.total && <>{' '}{t('pedido.total')} <b>{avisoPedido.total} €</b>.</>}
                    {avisoPedido.articulos.length > 0 && (
                      <> {' '}{avisoPedido.articulos.map((a) => `${a.qty} × ${a.name}`).join(', ')}.</>
                    )}
                  </p>
                </div>
                <button type="button" onClick={() => setAvisoPedido(null)} aria-label="Cerrar aviso">×</button>
              </>
            )}
            {avisoPedido.tipo === 'cancelado' && (
              <>
                <span className="pedido-aviso-icon" aria-hidden="true">!</span>
                <div>
                  <strong>{t('pedido.cancelado')}</strong>
                  <p>{t('pedido.cancelado2')}</p>
                </div>
                <button type="button" onClick={() => setAvisoPedido(null)} aria-label="Cerrar aviso">×</button>
              </>
            )}
            {avisoPedido.tipo === 'error' && (
              <>
                <span className="pedido-aviso-icon" aria-hidden="true">!</span>
                <div>
                  <strong>{t('pedido.error')}</strong>
                  <p>{avisoPedido.mensaje} Si se ha realizado el cargo, escríbenos y lo revisamos.</p>
                </div>
                <button type="button" onClick={() => setAvisoPedido(null)} aria-label="Cerrar aviso">×</button>
              </>
            )}
          </div>
        </div>
      )}
      {(mesaActual && !servicios?.mesaPermitida) || (!mesaActual && solicitada === 'domicilio' && !reparto) ? (
        <main className="lm-servicio lm-aviso-local" role="status">
          <strong>Las Mesas · Café Bar</strong>
          {servicios === undefined ? <p>Comprobando disponibilidad…</p> : mesaActual ? <>
            <h1>Mesa {mesaActual}</h1>
            <p>{servicios ? 'Conéctate a la wifi de clientes del local para pedir en mesa.' : 'No hemos podido comprobar la conexión. Inténtalo de nuevo o avisa al camarero.'}</p>
            <button onClick={()=>window.location.reload()}>Volver a comprobar</button>
            <a href="/carta">Consultar la carta</a>
          </> : <>
            <h1>Recogida en el local</h1>
            <p>El reparto no está disponible. Conservamos tus productos para que puedas revisar el total antes de pagar.</p>
            <button onClick={()=>{setEntregaElegida('recogida');navegar('/carta?entrega=recogida',{replace:true});}}>Elegir recogida</button>
            <a href="/">Volver al inicio</a>
          </>}
        </main>
      ) : <>
      <div className="topline"><span>Pizzeria Las Mesas · Gran Canaria</span><span>{t('home.hero.desc2')}</span><a href={phoneHref} data-testid="link-call-top">{phone}</a></div>
      <div className="site-topbar">
      <header className={compactHeader ? 'site-header compact' : 'site-header'}>
        <a href="/" className="brand" aria-label="Pizzeria Las Mesas, inicio" onClick={() => setMobileOpen(false)}>
          <img className="brand-seal" src="/images/marca-200.webp" alt="" width="48" height="48" />
          <span className="brand-wordmark">
            <strong>Las Mesas</strong>
            <small>Pizzería · Café Bar</small>
          </span>
        </a>

        {!esInicio && <button
          type="button"
          className={mobileOpen ? 'mobile-toggle is-open' : 'mobile-toggle'}
          aria-label={mobileOpen ? 'Cerrar menú' : 'Abrir menú'}
          aria-expanded={mobileOpen}
          aria-controls="menu-principal"
          onClick={() => setMobileOpen(!mobileOpen)}
          data-testid="button-mobile-menu"
        >
          <span className="hamb-linea" /><span className="hamb-linea" /><span className="hamb-linea" />
        </button>}


        <div className="header-controles">
          <SelectorIdioma idioma={idioma} cambiarIdioma={cambiarIdioma} principal />
          <button className="theme-toggle" onClick={alternarTema} aria-label={tema === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'} title={tema === 'dark' ? 'Modo claro' : 'Modo oscuro'} data-testid="button-theme">
            {tema === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
          </button>
          {!mostrarCarritoFlotante && <button className="cart-toggle" onClick={() => setCartOpen(true)} aria-label={`Abrir carrito${cartCount ? `, ${cartCount} artículos` : ''}`} data-testid="button-cart">
            <ShoppingBag size={20} />
            {cartCount > 0 && <span className="cart-badge">{cartCount}</span>}
          </button>}
        </div>
      </header>

        {!esInicio && <nav id="menu-principal" ref={menuRef} className={mobileOpen ? 'main-nav open' : 'main-nav'} aria-label="Navegación principal">
          <div className="nav-cabecera-movil">
            <img className="logo-3d" src="/images/marca-200.webp" alt="" />
            <strong>Pizzeria Las Mesas</strong>
            <button type="button" className="nav-cerrar" aria-label="Cerrar menú" onClick={() => setMobileOpen(false)}>×</button>
          </div>
          <ul className="nav-lista">
            <li><Link href="/" className={location === '/' ? 'nav-link activo' : 'nav-link'} aria-current={location === '/' ? 'page' : 'false'} onClick={() => setMobileOpen(false)} data-testid="nav-inicio">{t('nav.inicio')}<span className="nav-subrayado" /></Link></li>
            <li><Link href="/carta" className={location === '/carta' ? 'nav-link activo' : 'nav-link'} aria-current={location === '/carta' ? 'page' : 'false'} onClick={() => setMobileOpen(false)} data-testid="nav-carta">{t('nav.carta2')}<span className="nav-subrayado" /></Link></li>
            <li><Link href="/local" className={location === '/local' ? 'nav-link activo' : 'nav-link'} aria-current={location === '/local' ? 'page' : 'false'} onClick={() => setMobileOpen(false)} data-testid="nav-nosotros">{t('nav.nosotros')}<span className="nav-subrayado" /></Link></li>
            <li><Link href="/local#horario" className={location === '/local#horario' ? 'nav-link activo' : 'nav-link'} aria-current={location === '/local#horario' ? 'page' : 'false'} onClick={() => setMobileOpen(false)} data-testid="nav-horario">{t('nav.horario')}<span className="nav-subrayado" /></Link></li>
            <li><Link href="/local#contacto" className={location === '/local#contacto' ? 'nav-link activo' : 'nav-link'} aria-current={location === '/local#contacto' ? 'page' : 'false'} onClick={() => setMobileOpen(false)} data-testid="nav-contacto">{t('nav.contacto')}<span className="nav-subrayado" /></Link></li>
          </ul>
          <Link className="nav-cta" href="/reservas" onClick={() => setMobileOpen(false)}>{t('nav.reserva')} <ArrowUpRight size={15} /></Link>
          <div className="nav-controles-inferiores">
            <SelectorIdioma idioma={idioma} cambiarIdioma={cambiarIdioma} />
            <button className="theme-toggle" onClick={alternarTema} aria-label={tema === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}>
              {tema === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
            </button>
          </div>
        </nav>}
      </div>

      <main id="contenido-principal" tabIndex={-1}>
      <Switch>
        <Route path="/">{paginaInicio}</Route>
        <Route path="/carta">{paginaCarta}</Route>
        <Route path="/local">{paginaLocal}</Route>
        <Route path="/celebraciones">{paginaCelebraciones}</Route>
        <Route path="/reservas">{paginaReservas}</Route>
        <Route path="/condiciones-de-venta"><Suspense fallback={<p role="status">Cargando…</p>}><CondicionesVenta /></Suspense></Route>
        <Route path="/politica-de-cookies"><Suspense fallback={<p role="status">Cargando…</p>}><PoliticaCookies /></Suspense></Route>
        <Route path="/privacidad"><Suspense fallback={<p role="status">Cargando…</p>}><AvisoPrivacidad /></Suspense></Route>
        <Route path="/accesibilidad"><Suspense fallback={<p role="status">Cargando…</p>}><DeclaracionAccesibilidad /></Suspense></Route>
        <Route>{paginaInicio}</Route>
      </Switch>
      </main>
      <Bienvenida ruta={location} />

      <footer className="site-footer site-footer-compact">
        <div className="shell">
          <nav aria-label="Información legal">
            <a href="/condiciones-de-venta">Condiciones de venta</a>
            <a href="/privacidad">Privacidad</a>
            <a href="/politica-de-cookies">Cookies</a>
            <a href="/accesibilidad">Accesibilidad</a>
            <button className="footer-privacy-settings" type="button" onClick={() => window.dispatchEvent(new Event('lm:abrir-preferencias-privacidad'))}>Preferencias de privacidad</button>
          </nav>
          {reparto && <p>Condiciones de envío: Los precios de la carta son para consumo en local o recogida. Los pedidos a domicilio tienen un recargo del 25% sobre el precio de los productos y un coste de envío de 1,50 €/km (máximo 8 km).</p>}
        </div>
      </footer>
      {mostrarCarritoFlotante && !cartOpen && (
        <button type="button" className="cart-floating" onClick={() => setCartOpen(true)}
          aria-label={`${t('carrito.titulo')} (${cartCount})`} data-testid="button-cart">
          <ShoppingCart size={22} aria-hidden="true" />
          {cartCount > 0 && <span aria-hidden="true">{cartCount}</span>}
        </button>
      )}
      {(cartOpen || carritoMontado) && <Suspense fallback={cartOpen ? <p className="cart-floating" role="status" aria-live="polite">Cargando carrito…</p> : null}>
        <CartSidebar catalogo={cartaConfirmada ? productos : null} open={cartOpen} onClose={() => setCartOpen(false)} mesaUrl={mesaActual}
          tipoEntrega={tipoEntrega} />
      </Suspense>}
      {cargarRuleta && <Suspense fallback={null}><RuletaPremio revisionCarta={revisionVista} onAbrirCarrito={() => setCartOpen(true)} /></Suspense>}
      </>}
      <AvisoCookies />
    </>
  );
}

export default App;
