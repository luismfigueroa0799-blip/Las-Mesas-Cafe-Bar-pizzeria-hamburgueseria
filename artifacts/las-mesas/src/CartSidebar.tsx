import { useEffect, useMemo, useRef, useState } from 'react';
import { useCart } from '@/CartContext';
import { X } from 'lucide-react';
import { formatearPrecio, precioANumero } from '@/precio';
import { normalizarTelefono, telefonoValido } from '@/telefono';
import { extraerUrlStripe } from '@/stripe-url';
import { useI18n } from '@/I18nContext';

import type { Product } from '@/products';

type TipoEntrega = 'recogida' | 'domicilio' | 'mesa';

// Local: Pintor Antonio Padrón, 59, 35018 Las Mesas Bajas, Las Palmas
const LOCAL_LAT = 28.0991469;
const LOCAL_LON = -15.4976894;
const PRECIO_POR_KM = 1.5;
const MAX_KM = 8;

// Distancia en km entre dos puntos (fórmula de Haversine)
function calcularDistanciaKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
// Recargo por servicio a domicilio (25% sobre el subtotal de productos)
const RECARGO_DOMICILIO = 0.25;

interface SugerenciaDireccion {
  calle: string;
  poblacion: string;
  codigoPostal: string;
  etiqueta: string;
}

interface DatosCliente {
  nombre: string;
  telefono: string;
  email: string;
  mesa: string;
  calle: string;
  numero: string;
  piso: string;
  codigoPostal: string;
  ciudad: string;
}

// Correo: obligatorio y con dominio real (algo@dominio.tld).
const EMAIL_VALIDO = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const vacio: DatosCliente = {
  nombre: '',
  telefono: '',
  email: '',
  mesa: '',
  calle: '',
  numero: '',
  piso: '',
  codigoPostal: '',
  ciudad: '',
};

interface CartSidebarProps {
  open: boolean;
  onClose: () => void;
  mesaUrl: string;
  catalogo: Product[] | null;
  tipoEntrega: Exclude<TipoEntrega, 'mesa'>;
}
const CartSidebar: React.FC<CartSidebarProps> = ({ open, onClose, mesaUrl, tipoEntrega, catalogo }) => {
  const { cart: guardado, removeFromCart, clearCart, total } = useCart();
  const { cart, desactualizado } = useMemo(() => {
    if (!catalogo) return { cart: guardado, desactualizado: guardado.length > 0 };
    const porId = new Map(catalogo.map(p => [p.id, p]));
    let hayProblema = false;
    const items = guardado.map(item => {
      const actual = porId.get(item.id);
      if (!actual || actual.disponible === false) { hayProblema = true; return item; }
      const opciones = item.opciones.map(o => {
        const grupo = actual.optionGroups?.find(g => g.id === o.groupId);
        const vigente = grupo?.options.find(op => op.id === o.optionId && op.available);
        if (!vigente) { hayProblema = true; return o; }
        return { ...o, optionName: vigente.name, extraPrice: vigente.extraPrice };
      });
      return { ...item, name: actual.name, price: actual.price, opciones };
    });
    return { cart: items, desactualizado: hayProblema };
  }, [guardado, catalogo]);
  const { t } = useI18n();
  const soloPremio = cart.some(item => item.isPrize === true) && !cart.some(item =>
    item.isPrize !== true && item.quantity > 0 &&
    Math.round((precioANumero(item.price) + item.opciones.reduce((n, o) => n + o.extraPrice, 0)) * 100) > 0);
  const requiereCompra = t('carrito.premioRequiereCompra');
  const [datos, setDatos] = useState<DatosCliente>(vacio);
  const envio=useRef(false);
  const [recibo,setRecibo]=useState('');
  const [estado, setEstado] = useState('');
  const [cargando, setCargando] = useState(false);
  const [sugerencias, setSugerencias] = useState<SugerenciaDireccion[]>([]);
  const [buscandoDir, setBuscandoDir] = useState(false);
  const ultimaCalleElegida = useRef('');
  const [distanciaCalculada, setDistanciaCalculada] = useState<number | null>(null);
  const [pidiendoUbicacion, setPidiendoUbicacion] = useState(false);
  const [ubicacionError, setUbicacionError] = useState('');

  const mesa = mesaUrl || datos.mesa || '';
  const tipoEntregaActiva: TipoEntrega = mesaUrl ? 'mesa' : tipoEntrega;

  const errores = useMemo(() => {
    const lista: string[] = [];
    if (tipoEntregaActiva !== 'mesa') {
      if (datos.nombre.trim().length < 2) lista.push('Escribe tu nombre con al menos dos caracteres.');
      if (!datos.telefono.trim()) lista.push('El teléfono es obligatorio.');
      else if (!telefonoValido(datos.telefono)) lista.push('Introduce un teléfono de 9 a 15 dígitos.');
    }
    // El correo es obligatorio y tiene que incluir el dominio.
    if (!datos.email.trim() && tipoEntregaActiva !== 'mesa') {
      lista.push('El correo electrónico es obligatorio.');
    } else if (!EMAIL_VALIDO.test(datos.email.trim()) && tipoEntregaActiva !== 'mesa') {
      lista.push('El correo no es válido: usa el formato nombre@dominio.com.');
    }
    if (tipoEntregaActiva === 'domicilio') {
      if (!datos.calle.trim()) lista.push('La calle es obligatoria.');
      if (!datos.numero.trim()) lista.push('El número es obligatorio.');
      if (!datos.codigoPostal.trim()) lista.push('El código postal es obligatorio.');
    }
    return lista;
  }, [datos, tipoEntregaActiva]);

  // Autocompletado de calles: buscar en Nominatim al escribir en el campo Calle.
  useEffect(() => {
    if (tipoEntregaActiva !== 'domicilio' || datos.calle.trim().length < 3) {
      setSugerencias([]);
      return;
    }
    if (datos.calle.trim() === ultimaCalleElegida.current) {
      setSugerencias([]);
      return;
    }
    const controlador = new AbortController();
    const temporizador = window.setTimeout(async () => {
      setBuscandoDir(true);
      try {
        // No incluir el CP en la búsqueda: una calle puede estar en un CP distinto
        // al que el cliente escribió. La ciudad + viewbox acotan suficiente.
        const partes = [datos.calle.trim()];
        if (datos.ciudad.trim()) partes.push(datos.ciudad.trim());
        else partes.push('Las Palmas de Gran Canaria');
        partes.push('Spain');
        const url = 'https://nominatim.openstreetmap.org/search?q=' +
          encodeURIComponent(partes.join(', ')) +
          '&format=jsonv2&addressdetails=1&limit=8' +
          '&viewbox=-15.52,28.18,-15.38,28.05&bounded=1';
        const respuesta = await fetch(url, { signal: controlador.signal });
        const crudo = await respuesta.json();
        const vistos = new Set<string>();
        const sugerido: SugerenciaDireccion[] = [];
        if (Array.isArray(crudo)) {
          for (const item of crudo) {
            const addr = item.address || {};
            const calle = String(addr.road || addr.pedestrian || addr.footway || '').trim();
            if (!calle) continue;
            const poblacion = String(addr.city || addr.town || addr.village || addr.municipality || addr.county || '').trim();
            const cpItem = String(addr.postcode || '').trim();
            const etiqueta = [calle, cpItem, poblacion].filter(Boolean).join(', ');
            const clave = calle.toLowerCase();
            if (vistos.has(clave)) continue;
            vistos.add(clave);
            sugerido.push({ calle, poblacion, codigoPostal: cpItem, etiqueta });
          }
        }
        setSugerencias(sugerido);
      } catch {
        setSugerencias([]);
      } finally {
        setBuscandoDir(false);
      }
    }, 400);
    return () => {
      window.clearTimeout(temporizador);
      controlador.abort();
    };
  }, [datos.calle, datos.codigoPostal, datos.ciudad, tipoEntregaActiva]);

  const alElegirDireccion = (s: SugerenciaDireccion) => {
    ultimaCalleElegida.current = s.calle;
    setDatos((previo) => ({
      ...previo,
      calle: s.calle || previo.calle,
      ciudad: s.poblacion || previo.ciudad,
      codigoPostal: s.codigoPostal || previo.codigoPostal,
    }));
    setSugerencias([]);
    setEstado('');
  };



  const solicitudGps = useRef(0);
  useEffect(() => {
    setDistanciaCalculada(null);
    setUbicacionError('');
    setPidiendoUbicacion(false);
    return () => { solicitudGps.current++; };
  }, [open, soloPremio, tipoEntregaActiva]);

  function calcularEnvio() {
    if (!open || soloPremio || tipoEntregaActiva !== 'domicilio' || pidiendoUbicacion) return;
    const solicitud = ++solicitudGps.current;
    setDistanciaCalculada(null);
    if (!navigator.geolocation) {
      setUbicacionError('Tu navegador no permite obtener la ubicación.');
      return;
    }
    setPidiendoUbicacion(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (solicitud !== solicitudGps.current) return;
        const d = calcularDistanciaKm(LOCAL_LAT, LOCAL_LON, pos.coords.latitude, pos.coords.longitude);
        setDistanciaCalculada(Math.round(d * 10) / 10);
        setUbicacionError('');
        setPidiendoUbicacion(false);
      },
      () => {
        if (solicitud !== solicitudGps.current) return;
        setUbicacionError('No se pudo obtener tu ubicación. Activa el permiso del navegador.');
        setPidiendoUbicacion(false);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }

  const distanciaNum = distanciaCalculada ?? 0;
  const distanciaValida = distanciaCalculada !== null && distanciaNum > 0;
  const demasiadoLejos = tipoEntregaActiva === 'domicilio' && distanciaValida && distanciaNum > MAX_KM;
  const costoEnvio =
    tipoEntregaActiva === 'domicilio' && distanciaValida && !demasiadoLejos
      ? Math.round(distanciaNum * PRECIO_POR_KM * 100) / 100
      : 0;

  const cpCliente = datos.codigoPostal.trim();

  const subtotal = cart.reduce((suma, item) => suma + (item.isPrize ? 0 : precioANumero(item.price) + item.opciones.reduce((n, o) => n + o.extraPrice, 0)) * item.quantity, 0);
  const recargo =
    tipoEntregaActiva === 'domicilio' ? Math.round(subtotal * RECARGO_DOMICILIO * 100) / 100 : 0;

  const totalPedido = subtotal + recargo + costoEnvio;
  const totalPendiente = tipoEntregaActiva === 'domicilio' &&
    (!distanciaValida || demasiadoLejos || pidiendoUbicacion);
  const totalVisible = totalPendiente ? t('carrito.totalPendiente') : formatearPrecio(totalPedido);

  const listo =
    cart.length > 0 && !soloPremio && !desactualizado &&
    errores.length === 0 &&
    !demasiadoLejos &&
    !pidiendoUbicacion &&
    !totalPendiente;

  useEffect(()=>{if(cart.length)setRecibo('');},[cart.length]);
  if (!open) return null;

  function actualizar(campo: keyof DatosCliente, valor: string) {
    setDatos((previo) => ({ ...previo, [campo]: valor }));
    setEstado('');
  }

  // Ir a la pasarela de pago de Stripe.
  //
  // Patron (igual que el sitio estatico que ya funciona): se pide la sesion
    // a nuestra API, que tiene la STRIPE_SECRET_KEY y devuelve la url
    // de la sesion de pago de Stripe.
    // Esta web es autonoma: no comparte backend con la app de hamburgueseria.
  async function irAlPago(efectivo=false) {
    if (!cart.length) return;
    if (soloPremio) { setEstado(requiereCompra); return; }
    if (!listo) {
      // Se listan los campos concretos que faltan para que se sepa qué corregir.
      setEstado(
        errores.length
          ? `Falta completar: ${errores.join(' ')}`
          : 'Revisa los campos marcados antes de pagar.',
      );
      return;
    }
    if(envio.current)return;
    const llave='lm-caja-'+mesaUrl;
    let solicitud='';
    if(efectivo){
      if(!mesaUrl)return;
      try {
        const firma=JSON.stringify([cart,totalPedido]);
        const anterior=JSON.parse(sessionStorage.getItem(llave)||'null');
        solicitud=anterior?.firma===firma?anterior.id:crypto.randomUUID();
        sessionStorage.setItem(llave,JSON.stringify({firma,id:solicitud}));
      } catch {setEstado('Activa el almacenamiento del navegador para enviar la comanda.');return;}
    }
    envio.current=true;
    setCargando(true);
    setEstado(efectivo?'Enviando comanda…':'Redirigiendo al pago seguro…');

    const controlador = new AbortController();
    const temporizador = window.setTimeout(() => controlador.abort(), 20000);

    // Los productos y el total se calculan ANTES de llamar a la API y se
    // mandan ya calculados en el cuerpo de la peticion.
    //
    // IMPORTANTE: el carrito NO se vacia aqui. Se vacia en la pagina de
    // confirmacion, cuando Stripe ya ha confirmado el pago. Si se vaciara
    // antes, el pedido se enviaria sin productos y con total 0.
    const articulos = cart.map((item) => ({
      id: item.id,
      name: item.name,
      price: item.price,
      quantity: item.quantity,
      optionIds: (item.opciones ?? []).map((o) => o.optionId),
      isPrize: item.isPrize === true,
      prizeToken: item.prizeToken,
      nota: item.nota ?? '',
    }));

    // Al servidor van SOLO ids de opciones y la nota (nunca precios).
    const optionIds: Record<string, string[]> = {};
    for (const item of cart) {
      optionIds[item.id] = (item.opciones ?? []).map((o) => o.optionId);
    }
    const notaCocina = cart.map((i) => i.nota).filter(Boolean).join(' | ').slice(0, 500);

    const direccionCompleta =
      tipoEntregaActiva === 'domicilio'
        ? [
            datos.calle.trim(),
            datos.numero.trim(),
            datos.piso.trim(),
            datos.codigoPostal.trim(),
            datos.ciudad.trim(),
          ]
            .filter(Boolean)
            .join(', ')
        : '';

    // Esta web es autonoma: la sesion de pago la crea nuestra propia API.
    // (La app de hamburgueseria/pizzeria usa su propio webhook de n8n,
    //  que es un proyecto aparte y no se comparte.)
    const esMesaPorQR = !!mesaUrl;
    const rutas: Array<{ etiqueta: string; url: string; body: unknown }> = [];
    rutas.push({
      etiqueta: esMesaPorQR && !efectivo ? '/api/checkout-mesa' : '/api/checkout',
      url: esMesaPorQR && !efectivo ? '/api/checkout-mesa' : '/api/checkout',
      body: {
        ...(efectivo?{metodoPago:'efectivo',solicitud}:{}),
        items: articulos,
        optionIds,
        nota: notaCocina,
        customerEmail: datos.email.trim(),
        customerName: datos.nombre.trim(),
        telefono: normalizarTelefono(datos.telefono.trim()),
        tipoEntrega: esMesaPorQR ? 'mesa' : tipoEntregaActiva,
        total: totalPedido.toFixed(2),
        subtotal: subtotal.toFixed(2),
        recargo: recargo.toFixed(2),
        costoEnvio: costoEnvio.toFixed(2),
        envio: costoEnvio.toFixed(2),
        distanciaKm: tipoEntregaActiva === 'domicilio' && distanciaValida ? String(distanciaNum) : '',
        direccion: esMesaPorQR
          ? ''
          : {
              calle: datos.calle.trim(),
              numero: datos.numero.trim(),
              piso: datos.piso.trim(),
              codigoPostal: datos.codigoPostal.trim(),
              ciudad: datos.ciudad.trim(),
            },
        mesa: esMesaPorQR ? mesaUrl : mesa,
        urlOrigen: window.location.href,
      },
    });

    const fallos: string[] = [];

    try {
      for (const ruta of rutas) {
        try {
          const respuesta = await fetch(ruta.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controlador.signal,
            body: JSON.stringify(ruta.body),
          });

          const texto = await respuesta.text();
          let datosRespuesta: any = null;
          try {
            datosRespuesta = JSON.parse(texto);
          } catch {
            datosRespuesta = null;
          }

          if (!respuesta.ok) {
            const base =
              datosRespuesta?.error?.message ||
              datosRespuesta?.error ||
              datosRespuesta?.message ||
              `HTTP ${respuesta.status}`;
            // El detalle es el motivo real del fallo (lo devuelve la API).
            const detalle = datosRespuesta?.detalle || datosRespuesta?.stripe || '';
            fallos.push(detalle ? `${base}: ${detalle}` : base);
            continue;
          }

          if(efectivo){
            if(!datosRespuesta?.efectivo||!datosRespuesta?.codigo)throw Error('Consulta con barra antes de repetir.');
            setRecibo('Mesa '+mesaUrl+' · Pedido '+datosRespuesta.codigo+' enviado. Quedan '+totalVisible+' por pagar en efectivo al personal.');
            setEstado('');
            clearCart();
            try{sessionStorage.removeItem(llave);}catch{}
            return;
          }
          const urlSesion = extraerUrlStripe(datosRespuesta);
          if (!urlSesion) {
            fallos.push(
              `${ruta.etiqueta}: la respuesta no trae la url de Stripe. ` +
                "Contenido recibido: " + texto.slice(0, 220),
            );
            continue;
          }

          try {
            sessionStorage.setItem('lmCheckout', JSON.stringify({id:datosRespuesta.session_id,fecha:Date.now(),mesa:mesaUrl || ''}));
          } catch { /* Stripe también puede incluir el identificador en el retorno. */ }
          window.location.assign(urlSesion);
          return;
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') throw error;
          fallos.push(efectivo ? 'No pudimos confirmar el envío. Consulta con barra antes de repetir.' : `${ruta.etiqueta}: ${(error as Error)?.message ?? 'error'}`);
        }
      }

      // Se muestra el error real que devuelve el servidor, no un mensaje
      // generico: asi se puede saber que ha fallado exactamente.
      setEstado(
        fallos.length
          ? fallos.join(' | ')
          : 'No se pudo iniciar el pago. Revisa tus datos e intentalo de nuevo.',
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        setEstado(efectivo ? 'No pudimos confirmar el envío. Consulta con barra antes de repetir.' : 'El servidor no ha respondido. Revisa tu conexion e intentalo de nuevo.');
      } else {
        setEstado(
          fallos.length
            ? fallos.join(' | ')
            : 'No se pudo iniciar el pago, revisa tus datos.',
        );
      }
    } finally {
      envio.current=false;
      setCargando(false);
      window.clearTimeout(temporizador);
    }
  }
  return (
    <>
      <div className="cart-overlay" onClick={onClose} aria-hidden="true" />
      {/* El ancho lo lleva el CSS: 100% en movil y 410px a partir de 600px. */}
      <aside className="cart-drawer" aria-label="Carrito de compra">
        <header className="cart-drawer-head shrink-0">
          <h2 className="cart-drawer-title">{t('carrito.titulo')}</h2>
          <button type="button" onClick={onClose} aria-label="Cerrar carrito" className="cart-close">
            <X size={20} />
          </button>
        </header>

        {cart.length === 0 ? (
          <div className="cart-drawer-body">
            <p className="cart-empty" role="status">{recibo || t('carrito.vacio2')}</p>
          </div>
        ) : (
          <>
            {/* El contenido scrollea solo, para que el botón de pago y el
                total se vean siempre sin tener que bajar. */}
            <div className="cart-drawer-body flex-1 min-h-0 overflow-y-auto">
              <ul className="cart-items">
                {cart.map((item) => (
                  <li key={item.key} className={item.isPrize ? 'cart-item cart-item-prize' : 'cart-item'}>
                    {item.image ? (
                      <img src={item.image} alt={item.name} className="cart-item-img" width="56" height="56" loading="lazy" />
                    ) : (
                      <span className="cart-item-img cart-item-mono" aria-hidden="true">
                        {item.name.slice(0, 2).toUpperCase()}
                      </span>
                    )}
                    <div className="cart-item-info">
                      <strong>{item.name}</strong>
                      {item.isPrize && <span className="cart-prize-label">🎁 Premio de la ruleta</span>}
                      {(item.opciones ?? []).length > 0 && (
                        <span className="cart-item-opciones">
                          {item.opciones!.map((o) => o.optionName).join(' · ')}
                        </span>
                      )}
                      {item.nota && <span className="cart-item-nota">“{item.nota}”</span>}
                      <span>{item.isPrize ? 'Gratis · 0,00 €' : `${item.quantity} × ${item.price}`}</span>
                    </div>
                    <button type="button" className="cart-item-remove" onClick={() => removeFromCart(item.key)} aria-label={`Quitar ${item.name}`}>
                      <X size={14} />
                    </button>
                  </li>
                ))}
              </ul>

              <div className="cart-total" style={{ fontWeight: 'normal', fontSize: '0.9em' }}>
                <span>{t('carrito.subtotal')}</span>
                <strong>{formatearPrecio(subtotal)}</strong>
              </div>
              {!soloPremio && tipoEntregaActiva === 'domicilio' && (
                <>
                  <div className="cart-total" style={{ fontWeight: 'normal', fontSize: '0.9em' }}>
                    <span>{t('carrito.recargo').replace('{subtotal}', formatearPrecio(subtotal))}</span>
                    <strong>{formatearPrecio(recargo)}</strong>
                  </div>
                  <div className="cart-total" style={{ fontWeight: 'normal', fontSize: '0.9em' }}>
                    <span>{t('carrito.reparto')}{distanciaValida && !demasiadoLejos ? ' (' + distanciaNum + ' km × ' + formatearPrecio(PRECIO_POR_KM) + ')' : ''}</span>
                    <strong>{distanciaValida && !demasiadoLejos ? formatearPrecio(costoEnvio) : t('carrito.repartoPendiente')}</strong>
                  </div>
                </>
              )}
              <div className="cart-total">
                <span>{t('carrito.total')}</span>
                <strong>{soloPremio ? formatearPrecio(0) : totalVisible}</strong>
              </div>

              {!soloPremio && !mesaUrl && (
                <>
                  {/* ---- Datos de entrega ---- */}
                  <div className="cart-form">
                <span className="cart-form-title">{t('carrito.datos')}</span>

                <label className="cart-field">
                  <span>{t('carrito.nombre')} *</span>
                  <input
                    type="text"
                    value={datos.nombre}
                    onChange={(e) => actualizar('nombre', e.target.value)}
                    placeholder={t('carrito.nombre.ph')}
                    autoComplete="name"
                    required
                    minLength={2} aria-invalid={datos.nombre.trim().length < 2}
                  />
                </label>

                <label className="cart-field">
                  <span>{t('carrito.telefono')} *</span>
                  <input
                    type="tel"
                    value={datos.telefono}
                    onChange={(e) => actualizar('telefono', e.target.value)}
                    placeholder={t('carrito.tel.ph')}
                    autoComplete="tel"
                    required
                    aria-invalid={!telefonoValido(datos.telefono)}
                  />
                </label>

                <label className="cart-field">
                  <span>{t('carrito.email')} *</span>
                  <input
                    type="email"
                    value={datos.email}
                    onChange={(e) => actualizar('email', e.target.value)}
                    placeholder={t('carrito.email.ph')}
                    autoComplete="email"
                    required
                    aria-invalid={Boolean(datos.email.trim()) && !EMAIL_VALIDO.test(datos.email.trim())}
                  />
                </label>

                {mesaUrl ? (
                  <div className="cart-field">
                    <span>{t('carrito.tipoEntrega')}</span>
                    <p className="cart-mesa">
                      🪑 {t('carrito.mesa')} {mesa} — pedido asignado automáticamente desde el QR.
                    </p>
                  </div>
                ) : (
                  <div className="cart-field">
                    <span>{t('carrito.tipoEntrega')}</span>
                    <p className="cart-mesa" data-testid="cart-tipo-entrega">
                      {t(`carrito.${tipoEntrega}`)}
                    </p>
                  </div>
                )}

                {tipoEntregaActiva === 'domicilio' && (
                  <div className="cart-address">
                    <div className="cart-field cart-field-wide">
                      <span>{t('carrito.distancia.gps')}</span>
                      <button type="button" className="cart-checkout w-full" disabled={pidiendoUbicacion || cargando} onClick={calcularEnvio}>
                        {t('carrito.distancia.calcular')}
                      </button>
                      {pidiendoUbicacion ? (
                        <p className="cart-mesa">📍 Obteniendo tu ubicación…</p>
                      ) : distanciaValida ? (
                        <p className="cart-mesa">📍 Distancia calculada: {distanciaNum} km — envío {formatearPrecio(costoEnvio)} ({distanciaNum} km × {formatearPrecio(PRECIO_POR_KM)})</p>
                      ) : ubicacionError ? (
                        <p className="cart-mesa" style={{ borderLeftColor: '#c0392b' }}>{ubicacionError}</p>
                      ) : (
                        <p className="cart-mesa">Activa la ubicación para calcular el envío (1,50 €/km, máx. {MAX_KM} km).</p>
                      )}
                    </div>
                    <label className="cart-field cart-field-wide">
                      <span>{t('carrito.calle')} *</span>
                      <input
                        type="text"
                        value={datos.calle}
                        onChange={(e) => actualizar('calle', e.target.value)}
                        placeholder={t('carrito.calle.ph')}
                        autoComplete="address-line1"
                        required
                      />
                    </label>
                    {(sugerencias.length > 0 || buscandoDir) && (
                      <div style={{ marginTop: '-6px', marginBottom: '10px' }}>
                        {buscandoDir && (
                          <div style={{ fontSize: '12px', opacity: 0.7, padding: '4px 0' }}>{t('carrito.buscando')}</div>
                        )}
                        {!buscandoDir && sugerencias.map((s, idx) => (
                          <button
                            type="button"
                            key={idx}
                            onClick={() => alElegirDireccion(s)}
                            style={{
                              display: 'block',
                              width: '100%',
                              textAlign: 'left',
                              padding: '8px 10px',
                              marginBottom: '4px',
                              background: 'rgba(255,255,255,0.06)',
                              border: '1px solid #E5E7EB',
                              borderRadius: '6px',
                              color: 'inherit',
                              fontSize: '13px',
                              cursor: 'pointer',
                            }}
                          >
                            {s.etiqueta}
                          </button>
                        ))}
                      </div>
                    )}
                    <label className="cart-field">
                      <span>{t('carrito.numero')} *</span>
                      <input
                        type="text"
                        value={datos.numero}
                        onChange={(e) => actualizar('numero', e.target.value)}
                        placeholder="24"
                        autoComplete="address-line2"
                        required
                      />
                    </label>
                    <label className="cart-field">
                      <span>{t('carrito.piso')}</span>
                      <input
                        type="text"
                        value={datos.piso}
                        onChange={(e) => actualizar('piso', e.target.value)}
                        placeholder={t('carrito.piso.ph')}
                      />
                    </label>
                    <label className="cart-field">
                      <span>{t('carrito.cp')} *</span>
                      <input
                        type="text"
                        value={datos.codigoPostal}
                        onChange={(e) => actualizar('codigoPostal', e.target.value)}
                        placeholder={t('carrito.cp.ph')}
                        autoComplete="postal-code"
                        required
                      />
                    </label>
                    <label className="cart-field">
                      <span>{t('carrito.poblacion')}</span>
                      <input
                        type="text"
                        value={datos.ciudad}
                        onChange={(e) => actualizar('ciudad', e.target.value)}
                        placeholder={t('carrito.ciudad.ph')}
                        autoComplete="address-level2"
                      />
                    </label>
                  </div>
                )}

                {mesa && !mesaUrl && (
                  <p className="cart-mesa">Pedido para la mesa {mesa}.</p>
                )}

                {errores.length > 0 && (
                  <ul className="cart-errors" role="alert">
                    {errores.map((error) => (
                      <li key={error}>{error}</li>
                    ))}
                  </ul>
                )}
              </div>
                </>
              )}
            </div>

            {/* ---- Pie fijo: el total y el pago siempre a mano ---- */}
            <div className="cart-drawer-foot">
              {soloPremio ? (
                <>
                  <p role="status">{requiereCompra}</p>
                  <button type="button" className="cart-checkout w-full" onClick={onClose}>{t('carrito.seguirComprando')}</button>
                </>
              ) : (
                <>
              {desactualizado && <p role="status">{catalogo ? 'Un producto o extra ya no está disponible. Quítalo del carrito para continuar.' : 'Comprobando los precios y la disponibilidad de la carta…'}</p>}
              {estado && <p role="status" style={{margin:"0 0 8px",color:cargando?"#542c09":"#912417",background:"#fff5da",padding:8,borderRadius:8,fontWeight:600}}>{estado}</p>}
              <button type="button" className="cart-checkout w-full" onClick={()=>void irAlPago()} disabled={cargando || !listo}>
                {cargando ? 'Procesando…' : mesaUrl ? 'Terminar de pagar' : t('carrito.pagar')}
                {listo && !cargando && <> · {totalVisible}</>}
              </button>
              {mesaUrl && <button type="button" className="cart-checkout w-full" style={{background:'#fff5da',color:'#542c09',border:'2px solid #aa731c',marginTop:8}} disabled={!listo||cargando} onClick={()=>void irAlPago(true)}>{cargando && estado.startsWith('Enviando') ? 'Enviando…' : 'Pagar en efectivo · '+totalVisible}</button>}
                </>
              )}
              <button type="button" className="cart-clear w-full" onClick={clearCart}>{t('carrito.vaciar')}</button>
            </div>
          </>
        )}
      </aside>
    </>
  );
};

export default CartSidebar;

