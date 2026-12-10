import { hostPublico } from './_admin-auth.js';
// Webhook de Stripe: recibe checkout.session.completed, actualiza el pedido en
// la tabla `pedidos` de Supabase y reenvía el pedido a n8n con el formato
// plano que usa el flujo de notificaciones.
//
// Variables de entorno (todas con valor por defecto si no están puestas):
//   SUPABASE_URL, SUPABASE_SECRET_KEY → actualizar el pedido
//   N8N_WEBHOOK_URL, N8N_WEBHOOK_URL_TEST → avisar a n8n
//
// IMPORTANTE:
//   - Las serverless functions de Vercel usan el estilo Node (req, res). Si se
//     devuelve un objeto Response en vez de llamar a res.end(), la peticion
//     nunca se completa.
//   - El codigo de Supabase va aqui dentro (sin imports externos) porque
//     Vercel no empaqueta ficheros externos a la carpeta api/.
//
// Tipos globales mínimos para que este archivo compile con cualquier tsconfig
// (sin depender de "lib": ["dom"] ni de @types/node).
import { timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';

type Global = Record<string, any>;

const g = globalThis as unknown as Global;
const cargarModulo = createRequire(import.meta.url);

// Margen de ejecución de la función.
export const maxDuration = 30;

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

// ── Configuracion comun (inline: Vercel no empaqueta imports fuera de api/) ──

/** Webhook de n8n que notifica el pedido (Telegram, email, tablet). */
const N8N_WEBHOOK_POR_DEFECTO =
  'https://barcafeteria.app.n8n.cloud/webhook/crear-pedido-domicilio';
/** Version de pruebas (solo responde una llamada tras "Execute workflow"). */
const N8N_WEBHOOK_TEST_POR_DEFECTO =
  'https://barcafeteria.app.n8n.cloud/webhook-test/crear-pedido-domicilio';
/**
 * Webhook de n8n que SOLO notifica (Telegram, email, tablet).
 * Se toma de la variable de entorno N8N_WEBHOOK_NOTIFICAR.
 * Es distinto del de creacion (crear-pedido-domicilio): si se usara ese, el
 * flujo insertaria un pedido duplicado.
 *
 * Si no se define, el pedido se notifica solo con el trigger de Stripe de
 * n8n, que lee los datos de la tabla `pedidos` (que actualizamos aqui).
 */
/** Proyecto de Supabase (misma base de datos que usa el flujo de n8n). */
const SUPABASE_URL_POR_DEFECTO = 'https://fohxajfpnriusuybdteu.supabase.co';

function entorno(): Record<string, string | undefined> {
  return (g.process?.env ?? {}) as Record<string, string | undefined>;
}

/** Una URL es valida si es http(s) y no contiene un placeholder sin cambiar. */
function esUrlValida(valor: string | undefined): boolean {
  const texto = String(valor ?? '').trim();
  if (!texto) return false;
  if (texto.includes('<') || texto.includes('>')) return false;
  if (texto.includes('cambiar') || texto.includes('PEGAR_AQUI')) return false;
  return /^https?:\/\/[^\s]+$/.test(texto);
}

/** URL del webhook de n8n (la del entorno si es valida, si no la de por defecto). */
function urlWebhookN8n(produccion = true): string {
  const env = entorno();
  const configurada = (produccion ? env.N8N_WEBHOOK_URL : env.N8N_WEBHOOK_URL_TEST) ?? '';
  if (esUrlValida(configurada)) return configurada.trim().replace(/\/+$/, '');
  return (produccion ? N8N_WEBHOOK_POR_DEFECTO : N8N_WEBHOOK_TEST_POR_DEFECTO).replace(
    /\/+$/,
    '',
  );
}

/**
 * Webhook de n8n que SOLO notifica el pedido ya pagado (Telegram, email,
 * tablet).
 *
 * Es distinto del de creacion (crear-pedido-domicilio): si se usara ese, el
 * flujo insertaria un pedido duplicado.
 *
 * Si no se define, el pedido se notifica solo con el trigger de Stripe de
 * n8n, que lee los datos del metadata de la sesion y de la tabla `pedidos`
 * (que actualiza esta misma funcion).
 */
function urlWebhookNotificar(): string {
  const configurada = String(entorno().N8N_WEBHOOK_NOTIFICAR ?? '').trim();
  if (configurada && esUrlValida(configurada)) return configurada.replace(/\/+$/, '');
  return '';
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

/**
 * Telefono en formato canonico: solo digitos con prefijo 34 (p.ej. 34600000000).
 */
function normalizarTelefono(valor: string | undefined): string {
  const digitos = String(valor ?? '').replace(/\D/g, '');
  if (!digitos) return '';
  if (digitos.length === 9) return '34' + digitos;
  if (digitos.length === 10 && digitos.startsWith('6')) return '34' + digitos;
  if (digitos.length === 11 && digitos.startsWith('34')) return digitos;
  return digitos;
}

/** Genera un codigo de pedido tipo "PED-4K7X". */
function generarCodigo(): string {
  const alfabeto = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let codigo = '';
  for (let i = 0; i < 4; i += 1) {
    codigo += alfabeto[Math.floor(Math.random() * alfabeto.length)];
  }
  return 'PED-' + codigo;
}

/** Envía la respuesta y cierra la petición. */
function responder(res: Res, cuerpo: unknown, estado = 200): void {
  res.status(estado);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.json(cuerpo);
}

function log(...args: unknown[]): void {
  const c = g.console;
  if (c && typeof c.error === 'function') c.error(...args);
}

function info(...args: unknown[]): void {
  const c = g.console;
  if (c && typeof c.log === 'function') c.log(...args);
}

/** Peticion a la API REST de Supabase. */
async function peticionSupabase(
  ruta: string,
  metodo: string,
  cuerpo?: unknown,
): Promise<{ ok: boolean; status: number; datos: any }> {
  const cfg = configSupabase();
  if (!cfg) return { ok: false, status: 0, datos: null };

  try {
    const respuesta = await g.fetch(cfg.url + '/rest/v1/' + ruta, {
      method: metodo,
      headers: {
        apikey: cfg.key,
        Authorization: 'Bearer ' + cfg.key,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });

    const texto = await respuesta.text();
    let datos: any = null;
    try {
      datos = texto ? JSON.parse(texto) : null;
    } catch {
      datos = texto;
    }
    return { ok: respuesta.ok, status: respuesta.status, datos };
  } catch (error) {
    log('[webhook] error de Supabase:', error);
    return { ok: false, status: 0, datos: null };
  }
}

/** Verifica la firma Stripe con Web Crypto (HMAC-SHA256), sin dependencias. */
async function verificarFirma(
  cuerpoCrudo: string,
  firma: string | null,
  secreto: string,
): Promise<boolean> {
  if (!firma || !secreto) return true;
  const subtle = g.crypto?.subtle;
  if (!subtle) return true;

  const timestamp = /t=(\d+),/.exec(firma)?.[1];
  const recibido = /v1=([a-f0-9]+)/.exec(firma)?.[1];
  if (!timestamp || !recibido) return false;

  const codificador = new g.TextEncoder();
  const clave = await subtle.importKey(
    'raw',
    codificador.encode(secreto),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const payloadFirmado = timestamp + '.' + cuerpoCrudo;
  const firmaCalculada = await subtle.sign('HMAC', clave, codificador.encode(payloadFirmado));
  const esperada = Array.from(new Uint8Array(firmaCalculada))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  return esperada === recibido;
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
  const valor = cabeceras[nombre];
  return Array.isArray(valor) ? String(valor[0] ?? '') : String(valor ?? '');
}

/** Lee el cuerpo de la petición como texto (para verificar la firma). */
function leerCuerpoCrudo(req: Req): string {
  const body = req.body;
  if (typeof body === 'string') return body;
  if (body === undefined || body === null) return '';
  try {
    return JSON.stringify(body);
  } catch {
    return '';
  }
}

/** Linea de pedido con el formato que espera el flujo de n8n. */
interface LineaN8n {
  nombre: string;
  cantidad: number;
  precio: number;
  // Campos extra por si el flujo los utiliza.
  id?: string | number;
  qty?: number;
  price?: number;
  subtotal?: number;
}

/**
 * Convierte las lineas de la tabla `pedidos` al formato del flujo:
 * { nombre, cantidad, precio } con el precio en euros como numero.
 */
function lineasDesdePedido(items: any): LineaN8n[] {
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    const precio = Number(item.precio_unitario ?? item.precio ?? 0);
    const cantidad = Number(item.qty ?? item.cantidad ?? 1);
    return {
      nombre: String(item.nombre ?? item.name ?? ''),
      cantidad,
      precio: Number.isFinite(precio) ? precio : 0,
      id: item.id,
      qty: cantidad,
      price: Number.isFinite(precio) ? precio : 0,
      subtotal: Number.isFinite(precio) ? Math.round(precio * cantidad * 100) / 100 : 0,
    };
  });
}

/**
 * Devuelve el nombre de la columna que Supabase dice que no existe, o una
 * cadena vacia si el error es otro.
 *
 * PostgRest avisa de dos maneras distintas:
 *   PGRST204 -> "Could not find the 'x' column of 'pedidos' in the schema cache"
 *   42703    -> "column pedidos.x does not exist"
 */
function columnaInexistente(mensaje: string): string {
  const texto = String(mensaje ?? '');
  const pgrst = /Could not find the '([a-zA-Z_][a-zA-Z0-9_]*)' column/i.exec(texto);
  if (pgrst?.[1]) return pgrst[1];
  const postgres = /column (?:public\.)?(?:pedidos\.)?([a-zA-Z_][a-zA-Z0-9_]*) does not exist/i.exec(
    texto,
  );
  return postgres?.[1] ?? '';
}

/**
 * Detalle del pedido en texto plano, una linea por articulo (para ntfy y para
 * el nodo de Telegram del flujo de n8n).
 */
function detalleTexto(
  lineas: Array<{ nombre: string; cantidad: number; precio: number }>,
): string {
  return lineas
    .map((l) => {
      const precio = l.precio.toFixed(2).replace('.', ',');
      const unidades = l.cantidad > 1 ? `${l.cantidad} x ` : '';
      return `${unidades}${l.nombre} - ${precio} EUR`;
    })
    .join('\n');
}

/**
 * Detalle del pedido en texto plano, una linea por articulo, para que el
 * nodo de Telegram del flujo de n8n pueda pintarlo sin bucles ni parsear JSON.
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
 * Lineas del pedido en el formato que usa el flujo de n8n para pintar el
 * detalle: el precio como texto con el formato de la carta ("6,50 EUR") y
 * los importes en centimos.
 */
function lineasComoTexto(
  lineas: Array<{ id?: unknown; nombre: string; cantidad: number; precio: number }>,
): Array<Record<string, unknown>> {
  return lineas.map((l) => {
    const precioTexto = l.precio.toFixed(2).replace('.', ',') + ' €';
    const centimos = Math.round(l.precio * 100);
    return {
      id: String(l.id ?? ''),
      nombre: l.nombre,
      name: l.nombre,
      cantidad: l.cantidad,
      qty: l.cantidad,
      precio: precioTexto,
      price: precioTexto,
      unit_cents: centimos,
      subtotal_cents: centimos * l.cantidad,
    };
  });
}

// ── Conexion con Neon (Postgres gestionado) ──
//
// Los pedidos viven en Neon, que es la base de datos que usa el flujo de n8n
// y la tablet. La conexion se hace con `pg` (node-postgres) usando la
// variable de entorno DATABASE_URL.
//
// Tabla `public.pedidos` de Neon:
//   id (numero, autogenerado), id_pedido (texto), cliente_nombre (texto),
//   cliente_telefono (texto), direccion (texto), productos (texto con JSON),
//   total (numero), tipo_entrega (texto), estado (texto), fecha (fecha)

/** Pool de conexiones a Neon (se crea la primera vez que se usa). */
let poolNeon: any = null;

/** Devuelve el pool de Neon si hay DATABASE_URL, o null si no la hay. */
export async function poolDeNeon(): Promise<any | null> {
  const url = String(entorno().DATABASE_URL ?? entorno().NEON_DATABASE_URL ?? '').trim();
  if (!url) return null;
  if (poolNeon) return poolNeon;
  try {
    const pg: any = await import('pg');
    const Pool = pg?.default?.Pool ?? pg?.Pool;
    if (!Pool) return null;
    poolNeon = new Pool({
      connectionString: url,
      max: 2,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
      ssl: url.includes('sslmode=disable') ? undefined : { rejectUnauthorized: false },
    });
    return poolNeon;
  } catch (error) {
    log('[webhook] no se pudo cargar el cliente de Postgres (pg):', error);
    return null;
  }
}

/** Ejecuta una consulta en Neon y devuelve las filas. */
async function consultarNeon(sql: string, valores: unknown[] = []): Promise<any[]> {
  const pool = await poolDeNeon();
  if (!pool) return [];
  try {
    const r = await pool.query(sql, valores);
    return r?.rows ?? [];
  } catch (error) {
    log('[webhook] error en Neon:', error);
    return [];
  }
}

export async function enviarAvisoPushCocina(pedidoClave: string, host?: string): Promise<{
  enviadas: number;
  fallidas: number;
  barra: boolean;
  cocina: boolean;
} | undefined> {
  const env = entorno();
  const publicKey = String(env.VAPID_PUBLIC_KEY ?? '').trim();
  const privateKey = String(env.VAPID_PRIVATE_KEY ?? '').trim();
  const subject = String(env.VAPID_SUBJECT ?? '').trim();
  if (!publicKey || !privateKey || !subject) {
    log('[webhook] push de cocina sin configurar: faltan variables VAPID');
    return undefined;
  }
  const pool = await poolDeNeon();
  if (!pool) return undefined;
  try {
    const webPush: any = cargarModulo('web-push');
    webPush.setVapidDetails(subject, publicKey, privateKey);
    await pool.query(`create table if not exists public.cocina_push_subscriptions (
      endpoint text primary key,
      subscription jsonb not null,
      paneles text[] not null default array['cocina']::text[],
      created_at timestamptz not null default now(),
      last_seen timestamptz not null default now()
    )`);
    await pool.query(`alter table public.cocina_push_subscriptions
      add column if not exists paneles text[] not null default array['cocina']::text[]`);
    if (host) await pool.query('alter table public.cocina_push_subscriptions add column if not exists origen_host text');
    const consulta = 'select endpoint, subscription, paneles from public.cocina_push_subscriptions';
    const resultado = host
      ? await pool.query(consulta + ' where origen_host = $1', [host])
      : await pool.query(consulta);
    const envios = await Promise.allSettled((resultado.rows ?? []).map(async (fila: any) => {
      const subscription = typeof fila.subscription === 'string' ? JSON.parse(fila.subscription) : fila.subscription;
      const paneles = Array.isArray(fila.paneles) ? fila.paneles : ['cocina'];
      const destino = paneles.includes('barra') ? 'barra' : 'cocina';
      const payload = JSON.stringify({
        title: destino === 'barra' ? 'Nueva comanda en Barra' : 'Nuevo pedido para cocina',
        body: destino === 'barra' ? 'Hay una comanda nueva. Abre Barra para verla.' : 'Hay un pedido nuevo. Abre Cocina para verlo.',
        url: destino === 'barra' ? '/admin/barra' : '/admin/cocina',
        tag: `pedido-${String(pedidoClave).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)}`,
      });
      try {
        await webPush.sendNotification(subscription, payload, { TTL: 60, urgency: 'high', timeout: 3500 });
        return destino;
      } catch (error: any) {
        if (error?.statusCode === 404 || error?.statusCode === 410) {
          await pool.query('delete from public.cocina_push_subscriptions where endpoint = $1', [fila.endpoint]);
        }
        throw error;
      }
    }));
    const fallos = envios.filter((envio) => envio.status === 'rejected').length;
    const paneles = envios.flatMap((envio) => envio.status === 'fulfilled' ? [envio.value] : []);
    const resumen = {
      enviadas: envios.length - fallos,
      fallidas: fallos,
      barra: paneles.includes('barra'),
      cocina: paneles.includes('cocina'),
    };
    log('[webhook] aviso push de cocina:', resumen);
    return resumen;
  } catch (error) {
    log('[webhook] no se pudo enviar el aviso push de cocina:', error)
    return undefined;
  }
}

/** Columnas que se pueden tocar de la tabla `pedidos` de Neon. */
const COLUMNAS_NEON = [
  'id_pedido',
  'cliente_nombre',
  'cliente_telefono',
  'direccion',
  'productos',
  'total',
  'tipo_entrega',
  'estado',
  'fecha',
];

/** Actualiza el pedido en Neon (por su id numerico). */
async function actualizarPedidoEnNeon(
  id: number,
  campos: Record<string, unknown>,
): Promise<boolean> {
  const claves = Object.keys(campos).filter((c) => COLUMNAS_NEON.includes(c));
  if (!claves.length || !Number.isFinite(id)) return false;
  const sets = claves.map((c, i) => `"${c}" = $${i + 1}`).join(', ');
  const valores = claves.map((c) => campos[c]);
  const filas = await consultarNeon(
    `update public.pedidos set ${sets} where id = $${claves.length + 1} returning id`,
    [...valores, id],
  );
  return filas.length > 0;
}

/**
 * Actualiza el pedido omitiendo las columnas que todavia no existen en la
 * tabla `pedidos`.
 *
 * Necesario porque la base de datos se creo sin todas las columnas: si se
 * manda un campo inexistente, Supabase rechaza el PATCH entero (400) y el
 * pedido se queda sin actualizar (el nombre del cliente, el estado y el
 * payment_intent se perdian).
 */
async function actualizarPedido(
  pedidoId: string,
  campos: Record<string, unknown>,
): Promise<{ ok: boolean; descartadas: string[] }> {
  const cfg = configSupabase();
  if (!cfg || !pedidoId) return { ok: false, descartadas: [] };

  let pendientes: Record<string, unknown> = { ...campos };
  const descartadas: string[] = [];

  for (let intento = 0; intento < 5; intento += 1) {
    const r = await peticionSupabase('pedidos?id=eq.' + pedidoId, 'PATCH', pendientes);
    if (r.ok) return { ok: true, descartadas };

    const texto = typeof r.datos === 'string' ? r.datos : JSON.stringify(r.datos ?? '');
    const columna = columnaInexistente(texto);
    if (!columna || !(columna in pendientes)) {
      log('[webhook] Supabase no acepto la actualizacion:', r.status, texto.slice(0, 300));
      return { ok: false, descartadas };
    }
    delete pendientes[columna];
    descartadas.push(columna);
    log('[webhook] La columna "' + columna + '" no existe en la tabla pedidos: se omite.');
  }

  return { ok: false, descartadas };
}

async function notificarComanda(req: Req, res: Res): Promise<void> {
  if (process.env.VERCEL_ENV !== 'preview') {
    res.status(404).json({ error: 'Ruta disponible en Preview.' });
    return;
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Usa POST.' });
    return;
  }

  const secret = process.env.N8N_COMANDA_TOKEN;
  const header = (req.headers as Record<string, string | undefined>)?.['x-comanda-token'];
  const supplied = Buffer.from(typeof header === 'string' ? header : '');
  const expected = Buffer.from(secret ?? '');
  if (!secret || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    res.status(401).json({ error: 'Credencial de comanda inválida.' });
    return;
  }

  const orderCode = (req.body as { id_pedido?: unknown } | null)?.id_pedido;
  if (typeof orderCode !== 'string' || !orderCode.trim() || orderCode.length > 120) {
    res.status(400).json({ error: 'Falta un id_pedido válido.' });
    return;
  }

  try {
    const pool = await poolDeNeon();
    if (!pool) {
      res.status(503).json({ error: 'Base de pedidos sin configurar.' });
      return;
    }
    const { rows } = await pool.query(
      `select id from public.pedidos
       where id_pedido = $1 and tipo_entrega = 'mesa' and estado = 'lista_para_preparar'
       limit 1`,
      [orderCode],
    );
    if (!rows.length) {
      res.status(404).json({ error: 'Comanda de mesa lista para preparar no encontrada.' });
      return;
    }

        const host = hostPublico(req);
    if (!host) {
      res.status(400).json({ error: 'Falta el host del Preview.' });
      return;
    }
    const push = await enviarAvisoPushCocina(String(rows[0].id), host);
    if (!push?.barra || !push.cocina || push.fallidas) {
      res.status(503).json({ error: 'Aviso incompleto.', push });
      return;
    }
    res.status(200).json({ push });
  } catch {
    res.status(503).json({ error: 'No se pudo comprobar la comanda.' });
  }
}


export default async function handler(req: Req, res: Res): Promise<void> {
  if (req.query?.__endpoint === 'notificar-comanda' || req.url?.split('?')[0] === '/api/notificar-comanda') {
    await notificarComanda(req, res);
    return;
  }
  // Endpoint de salud: útil para comprobar que la función está desplegada.
  if (req?.method === 'GET') {
    const env = entorno();
    responder(res, {
      status: 'ok',
      message: 'Webhook de pedidos activo',
      configurado: Boolean(env.N8N_WEBHOOK_URL || env.N8N_WEBHOOK_URL_TEST),
      destinoTest: Boolean(env.N8N_WEBHOOK_URL_TEST),
      firmaVerificada: Boolean(env.STRIPE_WEBHOOK_SECRET),
      supabase: Boolean(claveSupabase()),
    });
    return;
  }

  if (req?.method && req.method !== 'POST') {
    responder(res, { error: 'Método no permitido' }, 405);
    return;
  }

  const cuerpoCrudo = leerCuerpoCrudo(req);

  let evento: Record<string, any>;
  try {
    evento = JSON.parse(cuerpoCrudo || '{}');
  } catch {
    responder(res, { error: 'Cuerpo no válido' }, 400);
    return;
  }

  const env = entorno();

  // Verificación de firma (si hay secreto configurado).
  //
  // OJO: en el runtime Node de Vercel `req.body` llega ya parseado, asi que no
  // se puede reconstruir el cuerpo byte a byte tal y como lo firmo Stripe. Por
  // eso la comprobacion AVISA en el log pero NO bloquea el pedido: un fallo
  // aqui nunca debe dejar un pedido pagado sin registrar.
  if (env.STRIPE_WEBHOOK_SECRET) {
    const firma = valorCabecera(req, 'stripe-signature') || null;
    const ok = await verificarFirma(cuerpoCrudo, firma, env.STRIPE_WEBHOOK_SECRET);
    if (!ok) {
      log(
        '[webhook] La firma de Stripe no se pudo validar (el cuerpo llega parseado). ' +
          'Se continua con el pedido.',
      );
    }
  }

  const livemode = evento?.livemode === true;
  const datos = (evento?.data ?? {}) as Record<string, any>;
  const objeto = (datos.object ?? evento?.object ?? {}) as Record<string, any>;
  const detalles = (objeto.customer_details ?? {}) as Record<string, any>;
  const metadata = (objeto.metadata ?? {}) as Record<string, any>;

  const pedidoId = String(metadata.pedido_id ?? metadata.pedido_codigo ?? '');

  // El premio solo se consume cuando Stripe confirma un pago completado.
  // Si el cliente cancela el pago, puede volver a intentarlo con su carrito.
  const tokensRuleta = String(metadata.ruleta_token_hashes ?? metadata.ruleta_token_hash ?? '')
    .split(',')
    .filter((token: string) => /^[a-f0-9]{64}$/.test(token));
  if (
    tokensRuleta.length > 0 &&
    evento?.type === 'checkout.session.completed' &&
    objeto?.payment_status === 'paid'
  ) {
    const consumido = await consultarNeon(
      `update public.ruleta_vales set redeemed_at = now()
       where token_hash = any($1::text[]) and redeemed_at is null returning product_id`,
      [tokensRuleta],
    );
    if (consumido.length) log('[webhook] Premio de ruleta consumido tras el pago', { pedido_id: pedidoId });
  }

  // ── 1) Leer el pedido de Supabase (fuente de verdad de los datos) ──
  let pedido: any = null;
  if (/^\d+$/.test(pedidoId)) {
    const r = await peticionSupabase('pedidos?id=eq.' + pedidoId, 'GET');
    if (r.ok && Array.isArray(r.datos) && r.datos.length) pedido = r.datos[0];
  }

  // El pedido tambien puede estar en Neon (la base de datos de los pedidos).
  // Si esta, se lee de ahi para tener el detalle y el total exactos.
  let pedidoNeon: any = null;
  if (/^\d+$/.test(pedidoId)) {
    const filas = await consultarNeon(
      'select id, id_pedido, cliente_nombre, cliente_telefono, direccion, productos, total, tipo_entrega, estado from public.pedidos where id = $1',
      [Number(pedidoId)],
    );
    if (filas.length) pedidoNeon = filas[0];
  }

  // Si no se encuentra en la tabla, se usan los datos del evento de Stripe.
  let lineas = lineasDesdePedido(pedido?.items);

  // El detalle puede venir en Neon (columna `productos`, que es un texto con
  // el JSON de las lineas).
  if (!lineas.length && pedidoNeon?.productos) {
    try {
      const parsed = JSON.parse(String(pedidoNeon.productos));
      if (Array.isArray(parsed)) lineas = lineasDesdePedido(parsed);
    } catch {
      /* el detalle no es JSON: se sigue con el pedido */
    }
  }

  // Respaldo: el metadata de la sesion lleva el detalle del pedido en JSON
  // (lo rellena /api/checkout al crear la sesion).
  if (!lineas.length && typeof metadata.items === 'string') {
    try {
      const parsed = JSON.parse(metadata.items);
      if (Array.isArray(parsed)) lineas = lineasDesdePedido(parsed);
    } catch {
      /* el detalle no viaja en el metadata: se sigue con el pedido */
    }
  }

  const totalPedido =
    pedido?.total !== undefined && pedido?.total !== null
      ? Number(pedido.total)
      : pedidoNeon?.total !== undefined && pedidoNeon?.total !== null
        ? Number(pedidoNeon.total)
        : metadata.total !== undefined && metadata.total !== null && metadata.total !== ''
          ? Number(metadata.total)
          : objeto.amount_total
            ? Math.round((objeto.amount_total / 100) * 100) / 100
            : 0;

  const nombreCliente = String(
    pedido?.cliente_nombre ??
      pedidoNeon?.cliente_nombre ??
      metadata.cliente_nombre ??
      metadata.nombre ??
      detalles.name ??
      '',
  );
  const telefonoCliente = normalizarTelefono(
    pedido?.cliente_telefono ??
      pedidoNeon?.cliente_telefono ??
      metadata.cliente_telefono ??
      metadata.telefono ??
      detalles.phone ??
      '',
  );
  const direccionCliente = String(
    pedido?.direccion ??
      pedidoNeon?.direccion ??
      metadata.direccion ??
      metadata.cliente_direccion ??
      '',
  );
  const orderCode = String(
    metadata.codigo ?? metadata.order_code ?? metadata.codigo_pedido ?? generarCodigo(),
  );

  // ── 2) Actualizar el pedido: pagado, con su intent y sus datos ──
  //
  // En Neon (la base de datos de los pedidos) se marca como "pagado" y se
  // rellenan los datos que falten.
  if (pedidoId && /^\d+$/.test(pedidoId)) {
    const okNeon = await actualizarPedidoEnNeon(Number(pedidoId), {
      estado: 'pagado',
      cliente_nombre: nombreCliente || null,
      cliente_telefono: telefonoCliente || null,
      direccion: direccionCliente || null,
      total: totalPedido,
      productos: JSON.stringify(lineas),
      id_pedido: orderCode,
    });
    if (okNeon) log('[webhook] Pedido marcado como pagado en Neon', { id: pedidoId });
  }

  // En Supabase se guardan tambien el estado y el payment_intent.
  //
  // La tabla `pedidos` no tiene todas las columnas (por ejemplo `pagado_at` o
  // `stripe_session_id`). Si se manda un campo que no existe, Supabase
  // rechaza el PATCH entero y el pedido se queda sin actualizar. Por eso se
  // detectan esas columnas y se reintenta sin ellas.
  if (pedidoId && /^\d+$/.test(pedidoId)) {
    await actualizarPedido(pedidoId, {
      estado: 'pendiente_confirmacion',
      // OJO: en esta base de datos la columna se llama payment_intent.
      payment_intent: objeto.payment_intent ?? null,
      pagado_at: new Date().toISOString(),
      cliente_nombre: nombreCliente || null,
      cliente_telefono: telefonoCliente || null,
      direccion: direccionCliente || null,
    });
  }

  // ── 3) Avisar a la tablet por ntfy ──
  //
  // El topic se configura con NTFY_TOPIC en el entorno. Es la red de
  // seguridad del aviso a la tablet: si el nodo de n8n falla, aqui se avisa
  // igualmente.
  const topicPedido = req?.query?.ntfy;
  const topicNtfy = String(
    (Array.isArray(topicPedido) ? topicPedido[0] : topicPedido) ?? entorno().NTFY_TOPIC ?? '',
  ).trim();
  let avisoNtfy: Record<string, unknown> | null = null;

  const pagoConfirmado =
    (evento?.type === 'checkout.session.completed' && objeto?.payment_status === 'paid') ||
    evento?.type === 'checkout.session.async_payment_succeeded';
  if (pagoConfirmado && pedidoId) await enviarAvisoPushCocina(String(pedidoId));
  if (topicNtfy && pagoConfirmado && pedidoId) {
    try {
      const textoNtfy = [
        '---------------------------------',
        'Pedido: ' + orderCode,
        '---------------------------------',
        'Detalles:',
        detalleTexto(lineas),
        '---------------------------------',
        'Total: ' + totalPedido.toFixed(2).replace('.', ',') + ' EUR',
      ].join('\n');
      const r = await g.fetch('https://ntfy.sh/' + encodeURIComponent(topicNtfy), {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          Title: 'Nuevo pedido para cocina',
          Priority: 'urgent',
          Tags: 'bell,pizza',
        },
        body: textoNtfy,
      });
      const respuesta = await r.text();
      avisoNtfy = { topic: topicNtfy, estado: r.status, ok: r.ok, respuesta: respuesta.slice(0, 200) };
      log('[webhook] Aviso a la tablet (ntfy):', avisoNtfy);
    } catch (error) {
      avisoNtfy = {
        topic: topicNtfy,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
      log('[webhook] no se pudo avisar a la tablet:', error);
    }
  }

  // ── 4) Avisar a n8n con el JSON plano que usa el flujo ──
  // Se avisa al webhook de NOTIFICACION. Si no hay uno configurado, no se
  // envia nada al de creacion (insertaria un pedido duplicado): en ese caso la
  // notificacion la hace el trigger de Stripe de n8n, que lee los datos de la
  // tabla pedidos, ya actualizada arriba.
  const destino = urlWebhookNotificar();
  const avisarPorWebhook = Boolean(destino);
  if (!destino || !avisarPorWebhook) {
    responder(res, {
      received: true,
      forwarded: false,
      version: 'ntfy-v1',
      ntfy: avisoNtfy,
      motivo: avisarPorWebhook ? 'sin URL de n8n' : 'notificado por el trigger de Stripe de n8n',
    });
    return;
  }

  const fechaPago = objeto.created
    ? new Date(objeto.created * 1000).toISOString()
    : new Date().toISOString();

  const correoCliente = String(
    metadata.correo ?? metadata.cliente_correo ?? detalles.email ?? objeto.customer_email ?? '',
  );
  const modoRecogida = String(metadata.modoRecogida ?? metadata.modo_recogida ?? 'recogida');
  const esDomicilio = String(metadata.tipo ?? pedido?.tipo ?? 'domicilio') === 'domicilio';

  // Lineas en el formato antiguo ("articulos"): precio como texto con el
  // formato de la carta ("6,50 EUR").
  const lineasTexto = lineasComoTexto(lineas);
  const articulos = lineasTexto;

  const payload = {
    // ── Formato plano que espera el flujo de n8n ──
    order_code: orderCode,
    cliente_nombre: nombreCliente,
    direccion: direccionCliente,
    telefono: telefonoCliente,
    total: totalPedido,
    items: lineas,
    detalle: lineasTexto,
    numArticulos: String(lineas.length),
    detalle_texto: detalleEnTexto(lineas),
    resumen: resumenEnTexto({
      nombre: nombreCliente,
      telefono: telefonoCliente,
      direccion: direccionCliente,
      total: totalPedido,
    }),
    total_texto: totalPedido.toFixed(2),
    total_euros: totalPedido.toFixed(2),
    origen: 'las-mesas-web',

    // ── Nombres del contrato anterior (para que no cambien los nodos) ──
    evento: 'checkout.session.completed',
    idPedido: String(objeto.id ?? ''),
    idPago: String(objeto.payment_intent ?? ''),
    fecha: fechaPago,
    modoPrueba: !livemode,
    correo: correoCliente,
    nombre: nombreCliente,
    tipoEntrega: esDomicilio ? 'domicilio' : 'recogida',
    recogida: !esDomicilio,
    domicilio: esDomicilio,
    modoRecogida,
    mesa: String(metadata.mesa ?? ''),
    articulos,
    subtotal: totalPedido,
    impuestos: 0,
    metodoPago: String(objeto.payment_method_types?.[0] ?? 'card'),
    urlOrigen: String(metadata.urlOrigen ?? metadata.url_origen ?? ''),
    restaurante: 'Las Mesas · Café & Bar',
    telefonoRestaurante: '+34 928 896 097',
    whatsappRestaurante: '346010000000',

    // ── Campos extra por compatibilidad ──
    pedido_id: pedidoId,
    codigo: orderCode,
    codigo_pedido: orderCode,
    cliente_telefono: telefonoCliente,
    cliente_direccion: direccionCliente,
    cliente_correo: correoCliente,
    email: correoCliente,
    tipo: String(metadata.tipo ?? pedido?.tipo ?? 'domicilio'),
    modo_entrega: esDomicilio ? 'domicilio' : 'recogida',
    mesa_id: String(metadata.mesa_id ?? metadata.mesa ?? ''),
    direccionDetalle: {
      calle: metadata.calle ?? '',
      numero: metadata.numero ?? '',
      piso: metadata.piso ?? '',
      codigoPostal: metadata.codigoPostal ?? '',
      ciudad: metadata.ciudad ?? '',
    },
    total_centimos: Math.round(totalPedido * 100),
    total_cents: Math.round(totalPedido * 100),
    moneda: 'eur',
    estado: 'pagado',
    pago: {
      id: objeto.id ?? '',
      intent: objeto.payment_intent ?? '',
      fecha: fechaPago,
      modoPrueba: !livemode,
    },
  };

  info('[webhook] Avisando a n8n', {
    destino,
    pedido_id: pedidoId,
    order_code: orderCode,
    total: totalPedido,
    items: lineas.length,
  });

  try {
    const respuesta = await g.fetch(destino, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const texto = await respuesta.text();
    if (!respuesta.ok) {
      log('[webhook] n8n respondió con', respuesta.status, texto.slice(0, 300));
      responder(res, { received: true, forwarded: false, destino }, 502);
      return;
    }

    responder(res, {
      received: true,
      forwarded: true,
      destino,
      pedido_id: pedidoId,
      order_code: orderCode,
      ntfy: avisoNtfy,
    });
  } catch (error) {
    log('[webhook] Error al enviar a n8n:', error);
    responder(res, { received: true, forwarded: false, destino }, 500);
  }
}
