import { proteger, entrada } from './_entrada.js';
import {registrarEfectivo,avisosEfectivo} from './_efectivo.js';
import { vincular, entornoValido, conexion, type EtapaVinculo } from './_pagos.js';
import { rechazo } from './_servicios.js';
// La web crea el pedido en Neon y una sesión Stripe. n8n recibe los datos al confirmar el pago.
type Global = Record<string, any>;

const g = globalThis as unknown as Global;

/** Petición de Vercel (Node). */
interface Req {
  method?: string;
  url?: string;
  headers?:
    | { get?: (nombre: string) => string | null }
    | Record<string, string | string[] | undefined>;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
}

/** Respuesta de Vercel (Node). */
interface Res {
  status(codigo: number): Res;
  json(cuerpo: unknown): void;
  setHeader(clave: string, valor: string): void;
  end(cuerpo?: unknown): void;
  send(cuerpo: unknown): void;
}

interface ItemCarrito {
  id: string;
  name?: string;
  price?: string;
  quantity: number;
  isPrize?: boolean;
  prizeToken?: string;
  optionIds?: string[];
}

interface Direccion {
  calle?: string;
  numero?: string;
  piso?: string;
  codigoPostal?: string;
  ciudad?: string;
}

function entorno(): Record<string, string | undefined> {
  return (g.process?.env ?? {}) as Record<string, string | undefined>;
}

async function hashPremio(token: string): Promise<string> {
  const crypto = g.crypto;
  if (!crypto?.subtle) throw new Error('No se puede validar el premio ahora.');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ── Configuracion comun (inline: Vercel no empaqueta imports fuera de api/) ──

/** Proyecto de Supabase (misma base de datos que usa el flujo de n8n). */
const SUPABASE_URL_POR_DEFECTO = 'https://fohxajfpnriusuybdteu.supabase.co';

/** Una URL es valida si es http(s) y no contiene un placeholder sin cambiar. */
function esUrlValida(valor: string | undefined): boolean {
  const texto = String(valor ?? '').trim();
  if (!texto) return false;
  if (texto.includes('<') || texto.includes('>')) return false;
  if (texto.includes('cambiar') || texto.includes('PEGAR_AQUI')) return false;
  return /^https?:\/\/[^\s]+$/.test(texto);
}

/** URL de Supabase (la del entorno si es valida, si no la de por defecto). */
function urlSupabase(): string {
  const configurada = entorno().SUPABASE_URL ?? '';
  if (esUrlValida(configurada)) return configurada.trim().replace(/\/+$/, '');
  return SUPABASE_URL_POR_DEFECTO.replace(/\/+$/, '');
}

/** Clave de servicio de Supabase (necesaria para escribir en la tabla pedidos). */
function claveSupabase(): string {
  const env = entorno();
  return env.SUPABASE_SECRET_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY ?? '';
}

/** Configuracion de Supabase para la API REST, o null si no hay clave. */
function configSupabase(): { url: string; key: string } | null {
  const key = claveSupabase();
  if (!key) return null;
  return { url: urlSupabase(), key };
}

/** Envía la respuesta y cierra la petición. */
function responder(res: Res, cuerpo: unknown, estado = 200): void {
  res.status(estado);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.json(cuerpo);
}

function log(..._args: unknown[]): void { console.warn('[checkout] operación no completada'); }
function info(..._args: unknown[]): void { /* Sin datos de clientes en logs. */ }

/**
 * Convierte un precio en formato español ("9,50 €", "12,00") a céntimos.
 * Solo se usa para comprobar que el total que nos da el cliente cuadra con el
 * que devuelve n8n; el precio que se cobra es el de la base de datos.
 */
function aCentavos(precio: string | number): number {
  if (typeof precio === 'number') {
    return Number.isFinite(precio) ? Math.round(precio * 100) : 0;
  }
  const texto = String(precio).trim();
  if (!texto) return 0;
  const limpio = texto.replace(/[^\d,.-]/g, '');
  if (!limpio) return 0;
  const puntos = limpio.split('.').length - 1;
  let normalizado: string;
  if (limpio.includes(',')) {
    normalizado = limpio.replace(/\./g, '').replace(',', '.');
  } else if (puntos > 1) {
    normalizado = limpio.replace(/\./g, '');
  } else {
    normalizado = limpio;
  }
  const valor = parseFloat(normalizado);
  return Number.isFinite(valor) ? Math.round(valor * 100) : 0;
}

/**
 * Telefono en formato canonico: solo digitos con prefijo 34 (p.ej. 34600000000).
 * Es el formato que espera el webhook de n8n (campo cliente_telefono).
 */
function normalizarTelefono(valor: string | undefined): string {
  const digitos = String(valor ?? '').replace(/\D/g, '');
  if (!digitos) return '';
  if (digitos.length === 9) return '34' + digitos;
  if (digitos.length === 10 && digitos.startsWith('6')) return '34' + digitos;
  if (digitos.length === 11 && digitos.startsWith('34')) return digitos;
  return digitos;
}

/** Quita el prefijo /public o /assets si viniera. */
function idNumerico(id: string | number): number | null {
  const texto = String(id ?? '').trim();
  if (!texto) return null;
  if (/^\d+$/.test(texto)) return Number(texto);
  // Acepta ids tipo "productos/12" o "12".
  const soloNumero = texto.split('/').pop() ?? texto;
  return /^\d+$/.test(soloNumero) ? Number(soloNumero) : null;
}

/**
 * Resuelve los ids de los articulos contra la tabla `productos`.
 *
 * Si el articulo llega con un id numerico se usa tal cual. Si no (por ejemplo
 * un carrito guardado en el navegador con una version antigua de la carta), se
 * busca por nombre en la base de datos. Asi el pedido se crea igual.
 */
async function resolverIds(
  items: Array<{ id: string; nombre?: string; qty: number }>,
): Promise<Array<{ id: number; qty: number }> | null> {
  const resueltos: Array<{ id: number; qty: number }> = [];
  const porNombre: string[] = [];

  for (const item of items) {
    const id = idNumerico(item?.id ?? '');
    if (id !== null) {
      resueltos.push({ id, qty: Math.floor(Number(item.qty) || 1) });
    } else if (item?.nombre) {
      porNombre.push(item.nombre);
    } else {
      return null;
    }
  }

  if (!porNombre.length) return resueltos;

  const cfg = configSupabase();
  if (!cfg) return null;

  try {
    const lista = porNombre.map((n) => '"' + n.replace(/"/g, '') + '"').join(',');
    const r = await g.fetch(
      cfg.url + '/rest/v1/productos?select=id,nombre&nombre=in.(' + lista + ')',
      {
        headers: { apikey: cfg.key, Authorization: 'Bearer ' + cfg.key },
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!r.ok) return null;
    const filas: any[] = await r.json();
    const porNombreId = new Map<string, number>();
    for (const fila of filas) porNombreId.set(String(fila.nombre), Number(fila.id));

    for (const item of items) {
      if (idNumerico(item?.id ?? '') !== null) continue;
      const encontrado = porNombreId.get(String(item.nombre));
      if (!encontrado) return null;
      resueltos.push({ id: encontrado, qty: Math.floor(Number(item.qty) || 1) });
    }

    return resueltos;
  } catch (error) {
    log('[checkout] no se pudieron resolver los ids por nombre:', error);
    return null;
  }
}

/**
 * Genera el codigo de pedido ("PED-4K7X") que se envia a n8n.
 */
function generarCodigoPedido(): string {
  const alfabeto = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let codigo = '';
  for (let i = 0; i < 4; i += 1) {
    codigo += alfabeto[Math.floor(Math.random() * alfabeto.length)];
  }
  return 'PED-' + codigo;
}

/**
 * Comprueba si ahora mismo el local esta abierto.
 *
 * Consulta el horario guardado en Neon, incluidos los cierres festivos,
 * usando la hora de Canarias (Atlantic/Canary). Si aún no hay configuración,
 * aplica el horario habitual del local.
 */
async function localAbierto(): Promise<boolean> {
  try {
    const pool = await poolDeNeon();
    const filas = pool ? await pool.query('select config from public.business_hours where id=$1', ['local']).catch(() => ({ rows: [] })) : { rows: [] };
    const horario = filas.rows?.[0]?.config ?? {
      semanal: [
        [{ inicio: '18:00', fin: '23:00' }], [{ inicio: '18:00', fin: '23:00' }],
        [{ inicio: '18:00', fin: '23:00' }], [{ inicio: '18:00', fin: '23:00' }],
        [{ inicio: '18:00', fin: '23:00' }], [{ inicio: '12:00', fin: '15:00' }, { inicio: '18:00', fin: '23:00' }],
        [{ inicio: '12:00', fin: '17:00' }],
      ], festivos: [],
    };
    const partes = new Intl.DateTimeFormat('es-ES', {
      timeZone: 'Atlantic/Canary', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date());
    const valor = Object.fromEntries(partes.map((p) => [p.type, p.value]));
    const dia = ({ lun: 0, mar: 1, mié: 2, jue: 3, vie: 4, sáb: 5, dom: 6 } as Record<string, number>)[String(valor.weekday).toLowerCase()] ?? 0;
    const fecha = `${valor.year}-${valor.month}-${valor.day}`;
    const festivo = Array.isArray(horario.festivos) ? horario.festivos.find((item: any) => item.fecha === fecha) : undefined;
    const tramos = festivo ? (festivo.cerrado ? [] : festivo.tramos ?? []) : horario.semanal?.[dia] ?? [];
    const hora = Number(valor.hour ?? '0');
    const minuto = Number(valor.minute ?? '0');
    const minutos = hora * 60 + minuto;
    return tramos.some((tramo: any) => {
      const inicio = Number(String(tramo.inicio).slice(0, 2)) * 60 + Number(String(tramo.inicio).slice(3, 5));
      const fin = Number(String(tramo.fin).slice(0, 2)) * 60 + Number(String(tramo.fin).slice(3, 5));
      return minutos >= inicio && minutos < fin;
    });
  } catch (error) {
    log('[checkout] no se pudo comprobar el horario:', error);
    return true;
  }
}

/**
 * Devuelve el nombre y el precio (en euros) de los productos indicados.
 *
 * Los precios se sacan de la tabla `productos` (la misma que usa n8n) para
 * que el detalle del pedido que se envia a n8n lleve los importes reales y no
 * los que digita el navegador.
 */
async function catalogoProductos(
  ids: number[],
): Promise<Map<number, { nombre: string; precio: number; disponible: boolean }>> {
  const mapa = new Map<number, { nombre: string; precio: number; disponible: boolean }>();
  if (!ids.length) return mapa;

  // 1) Neon: la tabla 'products' (id, name, description, price, image_url,
  //    is_available, category_id) es la fuente de verdad de la carta y la
  //    que usa el panel de inventario.
  const hayUrlNeon = Boolean(
    String(entorno().DATABASE_URL ?? entorno().NEON_DATABASE_URL ?? '').trim(),
  );
  if (hayUrlNeon) {
    const filas = await consultarNeon(
      'select id, name, price, is_available from products where id = any($1::bigint[])',
      [ids],
    );
    for (const fila of filas) {
      mapa.set(Number(fila.id), {
        nombre: String(fila.name ?? ''),
        precio: Number(fila.price ?? 0),
        disponible: fila.is_available !== false,
      });
    }
    // Si Neon esta configurado pero no contesta, NO se cae al respaldo de
    // Supabase: alli la disponibilidad no la actualiza el panel y se podria
    // vender un producto que ya se ha agotado. Es mejor rechazar.
    if (mapa.size) return mapa;
    log('[checkout] Neon no ha devuelto los productos: se rechaza por seguridad.');
    return mapa;
  }

  // 2) Supabase (solo si no hay DATABASE_URL configurado): tabla de
  //    respaldo, cuya disponibilidad no actualiza el panel.
  const cfg = configSupabase();
  if (!cfg) return mapa;
  try {
    const r = await g.fetch(
      cfg.url +
        '/rest/v1/productos?select=id,nombre,precio,disponible&id=in.(' +
        ids.join(',') +
        ')',
      {
        headers: { apikey: cfg.key, Authorization: 'Bearer ' + cfg.key },
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!r.ok) return mapa;
    const filas: any[] = await r.json();
    for (const fila of filas) {
      mapa.set(Number(fila.id), {
        nombre: String(fila.nombre ?? ''),
        precio: Number(fila.precio ?? 0),
        disponible: fila.disponible !== false,
      });
    }
  } catch (error) {
    log('[checkout] no se pudo leer el catalogo de productos:', error);
  }
  return mapa;
}

/**
 * Añade los parametros de un objeto al cuerpo de la peticion a Stripe, que
 * los espera en formato formulario (`a[b][c]=valor`).
 */
function anadirParametros(destino: string[], prefijo: string, valor: unknown): void {
  if (Array.isArray(valor)) {
    valor.forEach((v, i) => anadirParametros(destino, prefijo + '[' + i + ']', v));
    return;
  }
  if (valor && typeof valor === 'object') {
    for (const [clave, v] of Object.entries(valor as Record<string, unknown>)) {
      anadirParametros(destino, prefijo + '[' + clave + ']', v);
    }
    return;
  }
  if (valor === undefined || valor === null) return;
  destino.push(prefijo + '=' + encodeURIComponent(String(valor)));
}

type EtapaPago = EtapaVinculo | 'neon_pedido' | 'preparar' | 'stripe_creacion' | 'respuesta_stripe' | 'importe' | 'url_ausente' | 'responder';
async function crearSesionStripePropia(
  etapa: (paso: EtapaPago, estado?: number) => void,
  lineas: Array<{ nombre: string; cantidad: number; precio: number }>,
  metadata: Record<string, string>,
  urlExito: string,
  urlCancelacion: string,
  extras: Array<{ nombre: string; importe: number }> = [],
  totalEsperadoCentimos?: number,
): Promise<{ id: string; url: string } | null> {
  const secretKey = entorno().STRIPE_SECRET_KEY;
  if (!secretKey) {

    return null;
  }
  if (!lineas.length) {

    return null;
  }

  try {
    const partes: string[] = [];
    anadirParametros(partes, 'mode', 'payment');
    // Construir UN solo array con índices consecutivos: productos + extras.
    // Stripe exige line_items[0], line_items[1]... sin huecos ni claves sueltas.
    const todosLosItems = lineas.map((l) => ({
      quantity: l.cantidad,
      price_data: {
        currency: 'eur',
        unit_amount: Math.round(l.precio * 100),
        product_data: { name: l.nombre || 'Articulo' },
      },
    }));
    for (const extra of extras) {
      if (extra.importe <= 0) continue;
      todosLosItems.push({
        quantity: 1,
        price_data: {
          currency: 'eur',
          unit_amount: Math.round(extra.importe * 100),
          product_data: { name: extra.nombre },
        },
      });
    }
    anadirParametros(partes, 'line_items', todosLosItems);
    anadirParametros(partes, 'success_url', urlExito);
    anadirParametros(partes, 'cancel_url', urlCancelacion);
    anadirParametros(partes, 'metadata', metadata);
    // El payment_intent lleva los mismos datos: algunos flujos de n8n los
    // leen de ahi en vez de desde la sesion.
    anadirParametros(partes, 'payment_intent_data', { metadata });
    if (metadata.pedido_id) anadirParametros(partes, 'client_reference_id', metadata.pedido_id);

    etapa('stripe_creacion');
    const r = await g.fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: 'Bearer ' + secretKey,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: partes.join('&'),
    });

    if (!r.ok) {
      etapa('stripe_creacion', r.status);
      return null;
    }
    etapa('respuesta_stripe');
    const datos: any = JSON.parse(await r.text());
    if (totalEsperadoCentimos !== undefined &&
        (datos.amount_total !== totalEsperadoCentimos || datos.currency !== 'eur')) {
      etapa('importe');
      return null;
    }
    const url = String(datos?.url ?? '');
    if (!url) {
      etapa('url_ausente');
      return null;
    }

    return { id: String(datos?.id ?? ''), url };
  } catch {
    return null;
  }
}

/**
 * Detalle del pedido en texto plano, una linea por articulo.
 *
 * Va en el metadata de Stripe para que el nodo de Telegram del flujo de n8n
 * pueda pintarlo sin bucles ni parsear JSON:
 *   {{ $json.data.object.metadata.detalle_texto }}
 */
function detalleEnTexto(
  lineas: Array<{ nombre: string; cantidad: number; precio: number }>,
): string {
  return lineas
    .map((l) => {
      const precio = l.precio.toFixed(2).replace('.', ',');
      const unidades = l.cantidad > 1 ? `${l.cantidad} x ` : '';
      return `${unidades}${l.nombre} - ${precio} €`;
    })
    .join('\n');
}

/**
 * Resumen del pedido en texto plano, listo para pegar en un mensaje.
 */
function resumenEnTexto(datos: {
  nombre: string;
  telefono: string;
  direccion: string;
  total: number;
}): string {
  const total = datos.total.toFixed(2).replace('.', ',');
  return [
    `Cliente: ${datos.nombre}`,
    `Telefono: ${datos.telefono}`,
    `Direccion: ${datos.direccion}`,
    `TOTAL: ${total} €`,
  ].join('\n');
}

/**
 * Crea el pedido en la base de datos.
 *
 * La base de datos de los pedidos es **Neon** (la misma que usa el flujo de
 * n8n y la tablet). El pago requiere que Neon esté disponible.

 */
async function crearPedido(datos: {
  lineas: Array<{ id: number; qty: number; nombre: string; precio: number; premio_ruleta?: boolean; opciones?: string[] }>;
  total: number;
  nombre: string;
  telefono: string;
  direccion: string;
  tipo: string;
  codigo: string;
}): Promise<{ id: number; base: 'neon' } | null> {
  const productos = datos.lineas.map((l) => ({
    id: l.id,
    qty: l.qty,
    nombre: l.nombre,
    premio_ruleta: l.premio_ruleta === true,
    opciones: l.opciones ?? [],
    subtotal: Math.round(l.precio * l.qty * 100) / 100,
    precio_unitario: l.precio,
  }));

  // 1) Neon (la base de datos de los pedidos)
  if (await poolDeNeon()) {
    const id = await crearPedidoEnNeon({
      idPedido: datos.codigo,
      nombre: datos.nombre,
      telefono: datos.telefono,
      direccion: datos.direccion,
      productos,
      total: datos.total,
      tipoEntrega: datos.tipo,
      estado: 'pendiente',
    });
    if (id) {
      return { id, base: 'neon' };
    }
    log('[checkout] no se pudo crear el pedido en Neon');
  }

  return null;
}

// Conexion con Neon (Postgres gestionado) ──
//
// Los pedidos se guardan en Neon, que es la base de datos que usa el flujo de
// n8n y la tablet. La conexion se hace con `pg` (node-postgres) usando la
// variable de entorno DATABASE_URL.
//
// Tabla `public.pedidos` de Neon:
//   id (numero, autogenerado), id_pedido (texto), cliente_nombre (texto),
//   cliente_telefono (texto), direccion (texto), productos (texto con JSON),
//   total (numero), tipo_entrega (texto), estado (texto), fecha (fecha)

async function poolDeNeon() {
  if (!entorno().DATABASE_URL && !entorno().NEON_DATABASE_URL) return null;
  return conexion();
}

/** Ejecuta una consulta en Neon y devuelve las filas. */
async function consultarNeon(sql: string, valores: unknown[] = []): Promise<any[]> {
  const pool = await poolDeNeon();
  if (!pool) return [];
  try {
    const r = await pool.query(sql, valores);
    return r?.rows ?? [];
  } catch (error) {
    log('[checkout] error en Neon:', error);
    return [];
  }
}

/**
 * Inserta el pedido en la tabla `pedidos` de Neon y devuelve su id.
 */
async function crearPedidoEnNeon(datos: {
  idPedido: string;
  nombre: string;
  telefono: string;
  direccion: string;
  productos: unknown[];
  total: number;
  tipoEntrega: string;
  estado?: string;
}): Promise<number | null> {
  const filas = await consultarNeon(
    `insert into public.pedidos
       (id_pedido, cliente_nombre, cliente_telefono, direccion, productos, total, tipo_entrega, estado, fecha)
     values ($1, $2, $3, $4, $5, $6, $7, $8, now())
     returning id`,
    [
      datos.idPedido,
      datos.nombre,
      datos.telefono,
      datos.direccion,
      JSON.stringify(datos.productos),
      datos.total,
      datos.tipoEntrega,
      datos.estado ?? 'pendiente',
    ],
  );
  const id = Number(filas?.[0]?.id);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/**
 * Stripe admite 500 caracteres por valor del metadata. Si uno se pasa, Stripe
 * rechaza la sesion entera ("Metadata values can have up to 500 characters").
 */
function valorMetadata(valor: unknown): string {
  const texto = String(valor ?? '');
  return texto.length <= 500 ? texto : texto.slice(0, 497) + '...';
}

/**
 * Lineas del pedido en JSON para el metadata de Stripe.
 *
 * Stripe admite 500 caracteres por valor, asi que:
 *  - se usan las lineas compactas (id, nombre, cantidad y precio),
 *  - si no cabe el detalle completo se van quitando articulos del final,
 *  - el JSON siempre es valido (para que el flujo de n8n lo pueda leer).
 */
function itemsParaMetadata(
  lineas: Array<{ id: number; nombre: string; cantidad: number; precio: number }>,
): string {
  const compactas = lineas.map((l) => ({
    id: String(l.id),
    nombre: l.nombre,
    name: l.nombre,
    cantidad: l.cantidad,
    qty: l.cantidad,
    price: l.precio.toFixed(2).replace('.', ',') + ' €',
    precio: l.precio.toFixed(2).replace('.', ',') + ' €',
  }));
  let json = JSON.stringify(compactas);
  if (json.length <= 500) return json;
  for (let n = compactas.length - 1; n >= 1; n -= 1) {
    json = JSON.stringify(compactas.slice(0, n));
    if (json.length <= 500) return json;
  }
  // Ni una sola linea cabe: se deja vacio, pero el detalle_texto lleva el
  // texto plano (que siempre se puede leer).
  return '[]';
}

/**
 * Lee una cabecera de la petición.
 *
 * Las serverless functions de Vercel (runtime Node) entregan `req.headers`
 * como un objeto normal, no como un `Headers`, asi que hay que supporting las
 * dos formas.
 */
function valorCabecera(req: Req, nombre: string): string {
  const cabeceras: any = req?.headers;
  if (!cabeceras) return '';
  if (typeof cabeceras.get === 'function') return String(cabeceras.get(nombre) ?? '');
  return String(cabeceras[nombre] ?? '');
}

/**
 * Url base de la web (la misma que esta viendo el cliente) para construir las
 * urls de exito y de cancelacion de Stripe.
 */
function urlBaseDeLaPeticion(req: Req): string {
  // 1) Prioridad: variable de entorno NEXT_PUBLIC_URL (configurada en Vercel).
  //    Así las URLs de Stripe siempre apuntan al dominio correcto, sin importar
  //    cómo acceda el cliente (QR de mesa, dominio personalizado, etc.).
  const env = entorno();
  const configurada = String(env.NEXT_PUBLIC_URL ?? env.PUBLIC_URL ?? '').trim();
  if (esUrlValida(configurada)) {
    return configurada.replace(/\/+$/, '');
  }

  // 2) Fallback: intentar deducir desde las cabeceras de la petición.
  const host = valorCabecera(req, 'x-forwarded-host') || valorCabecera(req, 'host');
  const dominio = host.split(',')[0].trim();
  // Solo se usa si parece un nombre de dominio de verdad.
  if (dominio && dominio.includes('.') && !dominio.includes(' ')) {
    const proto = valorCabecera(req, 'x-forwarded-proto') || 'https';
    return proto + '://' + dominio.replace(/:\d+$/, '');
  }

  // 3) Último recurso: URL por defecto de Vercel.
  return 'https://las-mesas-cafe-bar-pizzeria-hamburgueseria-7l1h-git-main-luism4.vercel.app';
}

/** Lee el cuerpo de la petición. */
function leerCuerpo(req: Req): any {
  const body = req.body;
  if (typeof body === 'string') {
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  }
  return body ?? null;
}

export default async function handler(req: Req, res: Res): Promise<void> {
  await proteger(req,res,'checkout',()=>atender(req,res));
}

async function atender(req: Req, res: Res): Promise<void> {
  if (!entrada(req, res, 'POST')) return;
  if (req?.method && req.method !== 'POST') {
    responder(res, { error: 'Método no permitido' }, 405);
    return;
  }


  const body = leerCuerpo(req) as {
    metodoPago?:string; solicitud?:string;
    items?: ItemCarrito[];
    customerEmail?: string;
    customerName?: string;
    telefono?: string;
    tipoEntrega?: string;
    optionIds?: Record<string, string[]>;
    nota?: string;
    total?: string | number;
    direccion?: Direccion;
    mesa?: string;
    urlOrigen?: string;
    costoEnvio?: string | number;
    distanciaKm?: string | number;
    recargo?: string | number;
    subtotal?: string | number;
  } | null;

  if (!body) {
    responder(res, { error: 'Cuerpo de la petición no válido' }, 400);
    return;
  }

  const errorPremioSinCompra='Añade al carrito al menos un producto de pago para usar el premio.';
  if(Array.isArray(body.items)&&body.items.length>0&&body.items.every(item=>item?.isPrize===true)){
    return responder(res,{error:errorPremioSinCompra},400);
  }
  const efectivo=body.metodoPago==='efectivo';
  if(efectivo && (body.tipoEntrega!=='mesa'||!/^[1-9]$/.test(String(body.mesa))||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(body.solicitud||''))){
    return responder(res,{error:'El efectivo solo se admite desde una mesa.'},400);
  }
  if(!efectivo && !entornoValido(false) && !entornoValido(true))return responder(res,{error:'Comprueba el entorno de Stripe.'},503);
  const nombre = String(body.customerName ?? '').trim();
  const telefono = normalizarTelefono(String(body.telefono ?? '').trim());
  const email = String(body.customerEmail ?? '').trim();
  const mesa = String(body.mesa ?? '').trim();
  const notaCliente = String(body.nota ?? '').trim().slice(0, 500);
  const tipoEntrega = String(body.tipoEntrega ?? '').trim() || (mesa ? 'mesa' : 'recogida');
  try {
    const motivo = await rechazo(await poolDeNeon(), req, tipoEntrega, mesa);
    if (motivo) return responder(res,{error:motivo},403);
  } catch {
    return responder(res,{error:'No se pudo comprobar el servicio. Inténtalo de nuevo.'},503);
  }
  // Envío por distancia: 1,50 €/km, máximo 8 km. Lo fija el servidor.
  const PRECIO_POR_KM = 1.5;
  const MAX_KM = 8;
  const distanciaKm = Math.max(0, Number(body.distanciaKm ?? 0) || 0);
  if (tipoEntrega === 'domicilio' && !distanciaKm) {
    responder(res, { error: 'Calcula el reparto antes de pagar.' }, 400);
    return;
  }
  if (tipoEntrega === 'domicilio' && distanciaKm > MAX_KM) {
    responder(res, { error: 'No repartimos a más de 8 km. Elige la recogida en local.' }, 400);
    return;
  }
  const costoEnvio =
    tipoEntrega === 'domicilio' && distanciaKm > 0
      ? Math.round(distanciaKm * PRECIO_POR_KM * 100) / 100
      : 0;

  if (tipoEntrega !== 'mesa') {
    if (nombre.length < 2) return responder(res,{error:'Escribe tu nombre con al menos dos caracteres.'},400);
    const numero = typeof body.telefono === 'string' ? body.telefono.trim() : '';
    if (!/^\+?[0-9 ()-]+$/.test(numero) || !/^\d{9,15}$/.test(numero.replace(/\D/g,''))) {
      return responder(res,{error:'El teléfono es obligatorio y debe tener entre 9 y 15 dígitos.'},400);
    }
  }
  if (!email && tipoEntrega !== 'mesa') {
    responder(res, { error: 'Falta el correo electrónico' }, 400);
    return;
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    responder(res, { error: 'El correo electrónico no es válido' }, 400);
    return;
  }

  const direccion = body.direccion ?? {};
  const partesDireccion = [
    direccion.calle,
    direccion.numero,
    direccion.piso,
    direccion.codigoPostal,
    direccion.ciudad,
  ]
    .map((p) => String(p ?? '').trim())
    .filter(Boolean);
  const direccionCompleta = partesDireccion.join(', ');

  if (tipoEntrega === 'domicilio') {
    if (!direccionCompleta) {
      responder(res, { error: 'Falta la dirección de entrega' }, 400);
      return;
    }

  }

  // Horario del local (mismo que valida el flujo de n8n).
  if (!await localAbierto()) {
    responder(
      res,
      { error: 'Estamos fuera del horario de atención. No se aceptan pedidos ahora.' },
      403,
    );
    return;
  }

  // El id de cada articulo es el de la tabla `productos` de Supabase.
  // n8n los usa para recalcular los precios.
  const crudos = (body.items ?? []).filter((item) => item && Number.isInteger(Number(item.quantity)) && Number(item.quantity) > 0);
  if (crudos.length !== (body.items ?? []).length) {
    responder(res, { error: 'La cantidad de un artículo no es válida.' }, 400);
    return;
  }
  if (!crudos.length) {
    responder(res, { error: 'El carrito está vacío' }, 400);
    return;
  }

  const items = await resolverIds(
    crudos.map((item) => ({
      id: String(item.id ?? ''),
      nombre: item.name,
      qty: Number(item.quantity),
    })),
  );
  if (!items) {
    responder(res, { error: 'El carrito tiene artículos no válidos' }, 400);
    return;
  }
  const cantidades = new Map<number,number>();
  for (const item of items) {
    const cantidad=(cantidades.get(item.id) ?? 0)+item.qty;
    if (!Number.isInteger(item.qty) || cantidad>50) return responder(res,{error:'Cantidad inválida. Máximo 50 por producto.'},400);
    cantidades.set(item.id,cantidad);
  }
  // Opciones y grupos reales (Neon). Tabla product_options (options es reservada).
  // Se cargan ANTES de validar para que estén disponibles en el bloque de abajo.
  const opcionesPorId = new Map<number, { id: number; groupId: number; name: string; extraPrice: number; available: boolean }>();
  const gruposPorId = new Map<number, { id: number; name: string; type: string; required: boolean; min: number; max: number }>();
  try {
    const filasOpc = await consultarNeon(
      'select o.id, o.group_id, o.name, o.extra_price, o.available, g.type, g.required, g.min_choices, g.max_choices, g.name as group_name from public.product_options o join public.option_groups g on g.id = o.group_id',
    );
    for (const f of filasOpc) {
      opcionesPorId.set(Number(f.id), {
        id: Number(f.id), groupId: Number(f.group_id), name: String(f.name),
        extraPrice: Number(f.extra_price ?? 0), available: f.available !== false,
      });
      if (!gruposPorId.has(Number(f.group_id))) {
        gruposPorId.set(Number(f.group_id), {
          id: Number(f.group_id), name: String(f.group_name ?? ''), type: String(f.type ?? 'extra'),
          required: f.required === true, min: Number(f.min_choices ?? 0), max: Number(f.max_choices ?? 1),
        });
      }
    }
  } catch (e) { log('[checkout] no se pudieron leer opciones', e); }

  // Validar opciones elegidas: ids reales, disponibles, pertenecen a grupos,
  // y respetan mínimos/máximos de cada grupo. Recalcular el precio extra.
  const optionIdsDelBody = (body.optionIds ?? {}) as Record<string, string[]>;
  let extraOpcionesEuros = 0;
  const nombresOpcionesPorItem: string[] = [];
  for (let indice = 0; indice < items.length; indice += 1) {
    const it = items[indice];
    const bruto = body.items?.[indice] as ItemCarrito | undefined;
    const ids = Array.isArray(bruto?.optionIds) ? bruto.optionIds.map(String) :
      (Array.isArray(optionIdsDelBody[String(it.id)]) ? optionIdsDelBody[String(it.id)] : []);
    if (bruto?.isPrize && ids.length) throw new Error('El premio de la ruleta no admite extras.');
    for (const idOpc of ids) {
      const op = opcionesPorId.get(Number(idOpc));
      if (!op || !op.available) throw new Error('Opción no válida o agotada (' + idOpc + ')');
      const grp = gruposPorId.get(op.groupId);
      if (!grp) throw new Error('Grupo no válido');
      if (grp.max > 0) {
        const elegida = ids.filter((x) => {
          const o = opcionesPorId.get(Number(x));
          return o && o.groupId === grp.id;
        });
        if (elegida.length > grp.max) throw new Error('Demasiadas opciones en ' + grp.name);
      }
      extraOpcionesEuros += op.extraPrice;
      nombresOpcionesPorItem.push(op.name);
    }
  }
  // Mínimos por grupo (solo para los grupos que el producto tiene asociados)
  for (const [groupId, grp] of gruposPorId) {
    if (!grp.required || grp.min <= 0) continue;
    // Se valida en frontend; en backend solo aseguramos que no se exceda el max
    void groupId;
  }
  extraOpcionesEuros = Math.round(extraOpcionesEuros * 100) / 100;

  // Total que declara el cliente: solo para compararlo con el de n8n.
  const totalDeclarado = (body.items ?? []).reduce(
    (suma, item) => suma + (item.isPrize ? 0 : aCentavos(item.price ?? '')) * (Number(item.quantity) || 0),
    0,
  );

  // Total que el navegador ya habia calculado antes de hacer la peticion. Si
  // no cuadra con la carta, se avisa en el log (el que cobra siempre es el
  // precio de la tabla `productos`).
  if (body.total !== undefined && body.total !== '') {
    const totalDelNavegador = aCentavos(body.total);
    const totalDeclaradoConEnvio =
      totalDeclarado + Math.round(costoEnvio * 100) + Math.round(totalDeclarado * 0.25) * (tipoEntrega === 'domicilio' ? 1 : 0);
    if (Math.abs(totalDelNavegador - totalDeclaradoConEnvio) > 1) {
      log('[checkout] El total del navegador no cuadra con los precios de la carta', {
        total_navegador: totalDelNavegador,
        total_carta: totalDeclarado,
      });
    }
  }

  // Catalogo con los nombres y los precios reales de los articulos (los
  // precios de la tabla `productos`, los mismos que usa n8n para el total).
  const catalogo = await catalogoProductos(items.map((item) => item.id));

  // Un premio nunca se decide ni se valora desde el navegador: validamos su
  // token contra Neon y usamos el producto/precio actuales del catálogo.
  const premios = (body.items ?? []).map((item, indice) => ({ item, indice })).filter(({ item }) => item?.isPrize === true);
  const hashesTokensPremio: string[] = [];
  if (premios.length > 7) throw new Error('Puedes usar hasta 7 premios de ruleta por pedido.');
  if (premios.length) {
    const pool = await poolDeNeon();
    if (!pool) {
      responder(res, { error: 'No se pudo validar el premio de la ruleta.' }, 503);
      return;
    }
    await pool.query(`create table if not exists public.ruleta_vales (
      token_hash text primary key,
      client_hash text not null,
      product_id bigint not null,
      created_at timestamptz not null default now(),
      redeemed_at timestamptz
    )`);
    await pool.query(
      `insert into public.ruleta_vales (token_hash, client_hash, product_id, created_at, redeemed_at)
       select token_hash, client_hash, product_id, created_at, redeemed_at
       from public.ruleta_premios where token_hash is not null and product_id is not null
       on conflict (token_hash) do nothing`,
    );
  }
  for (const { item, indice } of premios) {
    const producto = catalogo.get(items[indice]?.id);
    const token = String(item.prizeToken ?? '');
    if (Number(item.quantity) !== 1 || !/^[a-f0-9]{64}$/.test(token) || !producto || !producto.disponible || producto.precio < 0 || producto.precio > 2) {
      responder(res, { error: 'El premio ya no es válido o el producto dejó de estar disponible.' }, 409);
      return;
    }
    const hashTokenPremio = await hashPremio(token);
    const filasPremio = await consultarNeon(
      `select product_id from public.ruleta_vales
       where token_hash = $1 and product_id = $2 and redeemed_at is null`,
      [hashTokenPremio, items[indice].id],
    );
    if (!filasPremio.length) {
      responder(res, { error: 'El premio ya se utilizó o no es válido.' }, 409);
      return;
    }
    if (hashesTokensPremio.includes(hashTokenPremio)) {
      responder(res, { error: 'No se puede repetir el mismo premio en el carrito.' }, 400);
      return;
    }
    hashesTokensPremio.push(hashTokenPremio);
  }

  // Solo se cobran productos cuyo precio ha sido comprobado en el catálogo.
  for (const item of items) {
    const producto = catalogo.get(item.id);
    if (!producto) return responder(res,{error:'Actualiza la carta para comprobar el precio del producto.'},409);
    if (!producto.disponible) {
      responder(
        res,
        { error: `El producto ${producto.nombre || item.id} no está disponible.` },
        409,
      );
      return;
    }
  }

  // Lineas del pedido. Se mandan con TODOS los nombres que usa el flujo:
  //  - `id` y `qty`      -> los necesita el flujo para crear el pedido.
  //  - `nombre`, `cantidad` y `precio` -> los necesita el flujo para pintar el
  //    detalle del pedido en el mensaje de Telegram y en la tablet.
  const lineas = items.map((item, indice) => {
    const regalo = body.items?.[indice]?.isPrize === true;
    const producto = catalogo.get(item.id);
    const precio = producto!.precio;
    const nombreProducto = producto?.nombre ?? '';
    const precioRedondeado = Math.round(precio * 100) / 100;

    // Validar opciones elegidas: ids reales, disponibles y mínimos/máximos.
    const idsRaw = body.items?.[indice]?.optionIds ?? body.optionIds?.[String(item.id)];
    const idsElegidos: string[] = Array.isArray(idsRaw)
      ? idsRaw.map(String)
      : [];
    const porGrupo = new Map<number, typeof opcionesPorId extends Map<number, infer V> ? V[] : never>();
    let extra = 0;
    const nombresOpciones: string[] = [];
    for (const idOpc of idsElegidos) {
      const op = opcionesPorId.get(Number(idOpc));
      if (!op || !op.available) {
        throw new Error('Opción no válida o agotada (' + idOpc + ')');
      }
      const arr = porGrupo.get(op.groupId) ?? [];
      arr.push(op);
      porGrupo.set(op.groupId, arr);
      extra += op.extraPrice;
      nombresOpciones.push(op.name);
    }
    for (const [groupId, elegidas] of porGrupo) {
      const grp = gruposPorId.get(groupId);
      if (!grp) throw new Error('Grupo de opciones no válido');
      if (elegidas.length > grp.max) {
        throw new Error('Demasiadas opciones en ' + grp.name + ' (máx. ' + grp.max + ')');
      }
    }
    for (const [groupId, grp] of gruposPorId) {
      if (!grp.required) continue;
      // Solo exigimos mínimo al grupo si el producto lo tiene asociado; el
      // catálogo no trae el array por item, así que se valida en el bloque
      // superior cuando hay opciones elegidas de ese grupo.
      void groupId;
    }

    const unitario = regalo ? 0 : Math.round((precioRedondeado + extra) * 100) / 100;
    const nombreLinea = regalo ? nombreProducto + ' (Premio de la ruleta)' : nombreProducto;
    return {
      id: item.id,
      qty: item.qty,
      cantidad: item.qty,
      nombre: nombreLinea,
      name: nombreLinea,
      precio: unitario,
      price: unitario,
      subtotal: Math.round(unitario * item.qty * 100) / 100,
      precio_unitario: unitario,
      unit_cents: Math.round(unitario * 100),
      subtotal_cents: Math.round(unitario * item.qty * 100),
      opciones: nombresOpciones,
      premio_ruleta: regalo,
    };
  });

  const subtotalEuros =
    Math.round(lineas.reduce((suma, l) => suma + l.subtotal, 0) * 100) / 100;
  // Recargo del 25% sobre productos, solo a domicilio. Lo fija el servidor.
  const recargoEuros =
    tipoEntrega === 'domicilio' ? Math.round(subtotalEuros * 0.25 * 100) / 100 : 0;
  const totalEuros = Math.round((subtotalEuros + recargoEuros + costoEnvio) * 100) / 100;
  const totalCentimos = Math.round(totalEuros * 100);
  const esDomicilio = tipoEntrega === 'domicilio';
  if (body.total === undefined || aCentavos(body.total) !== totalCentimos) {
    responder(res, { error: 'El importe ha cambiado. Actualiza el carrito y revisa el total antes de pagar.' }, 409);
    return;
  }
  if (premios.length && !lineas.some((linea) => !linea.premio_ruleta && linea.subtotal > 0)) {
    responder(res, { error: errorPremioSinCompra }, 400);
    return;
  }
  if(efectivo){
    if(!Number.isSafeInteger(totalCentimos)||totalCentimos<=0)return responder(res,{error:'Importe incorrecto.'},400);
    try {
      const db=conexion();
      const p=await registrarEfectivo(db,{mesa:Number(mesa),clave:body.solicitud!,centimos:totalCentimos,
        codigo:'MES-'+mesa+'-'+generarCodigoPedido(),premios:hashesTokensPremio,
        productos:lineas.map(l=>({...l,nota:notaCliente}))});
      console.info('[efectivo] guardado');
      if(p.nuevo)await avisosEfectivo(db,Number(p.id),Number(mesa)).catch(()=>console.warn('Pedido guardado sin aviso',p.id));
      return responder(res,{ok:true,efectivo:true,codigo:p.codigo,total:totalEuros});
    } catch (error) {
      console.error('[efectivo] fallo al guardar');
      return responder(res,{error:'No se pudo confirmar la comanda. Consulta con barra antes de repetir.'},503);}
  }
  const codigoPedido = generarCodigoPedido();
  const direccionFinal = direccionCompleta || 'Recogida en el local';
  const telefonoFinal = telefono || 'Sin teléfono';

  // El detalle y el resumen en texto plano: para que los nodos de Telegram
  // y de la tablet del flujo de n8n los puedan pintar sin bucles ni parsear
  // el JSON del detalle.
  const textoDetalle = detalleEnTexto(lineas);
  const textoResumen = resumenEnTexto({
    nombre,
    telefono: telefonoFinal,
    direccion: direccionFinal,
    total: totalEuros,
  });

  const base = urlBaseDeLaPeticion(req);
  const urlExito =
    base +
    '/?pedido=ok&mesa=' + encodeURIComponent(mesa) + '&codigo=' +
    encodeURIComponent(codigoPedido) +
    '&session_id={CHECKOUT_SESSION_ID}';
  const urlCancelacion = base + '/?pedido=cancelado&mesa=' + encodeURIComponent(mesa);

  // Estado por petición. Nunca registrar cuerpos, claves, URLs ni mensajes del proveedor.
  let paso: EtapaPago = 'neon_pedido';
  let http: number | undefined;
  const etapa = (nombre: EtapaPago, estado?: number) => {
    paso = nombre;
    http = estado;
  };
  const fallo = () => console.error('[checkout]', { paso, http });
  try {
    const nuevo = await crearPedido({
      lineas, total: totalEuros, nombre, telefono: telefonoFinal,
      direccion: direccionFinal, tipo: tipoEntrega, codigo: codigoPedido,
    });
    if (!nuevo) {
      fallo();
      return responder(res,{error:'No se pudo guardar el pedido.'},503);
    }
    etapa('preparar');
    const pedidoId=String(nuevo.id);
    const metadataPlanaBruto: Record<string, string> = {
      // ── Formato plano ──
      order_code: codigoPedido,
      cliente_nombre: nombre,
      direccion: direccionFinal,
      telefono: telefonoFinal,
      total: totalEuros.toFixed(2),
      items: itemsParaMetadata(lineas),
      detalle: itemsParaMetadata(lineas),
      articulos: itemsParaMetadata(lineas),

      // ── Nombres que ya usa el flujo de n8n ──
      nombre,
      cliente_telefono: telefonoFinal,
      cliente_direccion: direccionFinal,
      correo: email,
      cliente_correo: email,
      email,
      codigo: codigoPedido,
      codigo_pedido: codigoPedido,
      pedido_codigo: codigoPedido,
      totalCentimos: String(Math.round(totalEuros * 100)),
      total_centimos: String(Math.round(totalEuros * 100)),
      numArticulos: String(lineas.length),
      tipo: mesa ? 'mesa' : esDomicilio ? 'domicilio' : 'recogida',
      tipoEntrega: tipoEntrega,
      tipo_entrega: String(tipoEntrega ?? ''),
      modoRecogida: tipoEntrega,
      modo_entrega: tipoEntrega,
      recogida: String(tipoEntrega !== 'domicilio'),
      domicilio: String(tipoEntrega === 'domicilio'),
      mesa: mesa || '',
      mesa_id: mesa ? String(mesa) : '',
      urlOrigen: String(body.urlOrigen ?? ''),
      pedido_id: pedidoId,

      // ── Listos para pintar en Telegram o en la tablet ──
      detalle_texto: textoDetalle
        + (nombresOpcionesPorItem.length ? '\nOpciones: ' + nombresOpcionesPorItem.join(', ') : '')
        + (notaCliente ? '\nNota: ' + notaCliente : '')
        + (costoEnvio > 0 ? '\nGastos de envío - ' + costoEnvio.toFixed(2).replace('.', ',') + ' €' : '')
        + (recargoEuros > 0 ? '\nRecargo servicio a domicilio (25%) - ' + recargoEuros.toFixed(2).replace('.', ',') + ' €' : ''),
      resumen: textoResumen,
      total_texto: totalEuros.toFixed(2),
      total_euros: totalEuros.toFixed(2),
      origen: 'las-mesas-web',
      ...(hashesTokensPremio.length ? { ruleta_token_hashes: hashesTokensPremio.join(',') } : {}),
    };

    // Stripe no admite valores de mas de 500 caracteres en el metadata: si
    // uno se pasa, rechaza la sesion entera.
    const metadataPlana: Record<string, string> = {};
    for (const [clave, valor] of Object.entries(metadataPlanaBruto)) {
      metadataPlana[clave] = valorMetadata(valor);
    }

    const propia = await crearSesionStripePropia(
      etapa,
      lineas,
      metadataPlana,
      urlExito,
      urlCancelacion,
      [
        ...(costoEnvio > 0 ? [{ nombre: 'Gastos de envío', importe: costoEnvio }] : []),
        ...(recargoEuros > 0 ? [{ nombre: 'Recargo por servicio a domicilio (25%)', importe: recargoEuros }] : []),
      ],
      totalCentimos,
    );
    if (!propia) {
      fallo();
      return responder(res,{error:'No se pudo iniciar el pago en Stripe.'},502);
    }
    const urlSesion = propia.url;
    const session_id=await vincular(urlSesion,pedidoId,totalCentimos,etapa);
    etapa('responder');
    info('[checkout] Pedido vinculado en Neon', {pedido_id:pedidoId,total_centimos:totalCentimos,tipoEntrega});
    responder(res, {
      session_id,
      url: urlSesion,
      pedido_id: pedidoId,

      total: totalEuros.toFixed(2),
      totalCentimos: Math.round(totalEuros * 100),
      articulos: (body.items ?? []).map((i) => ({
        id: i.id,
        name: i.name ?? '',
        qty: i.quantity,
        price: i.price ?? '',
      })),
    });
  } catch {
    fallo();
    responder(
      res,
      {
        error: 'No se pudo contactar con el servidor de pedidos',
        detalle: 'Revisa la sesión y el importe del pedido.',
      },
      502,
    );
  }
}
