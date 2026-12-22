import { conexionTLS } from './_neon-tls.js';
import { rolDeUsuario, usuarioDeSolicitud } from './_admin-auth.js';
import { instanteCanario } from './_hora-canaria.js';
import { proteger, entrada } from './_entrada.js';
import { informeCsp } from './_csp.js';
// Diagnostico: comprueba desde el servidor de Vercel que se puede:
//   1. Resolver y conectar con el webhook de n8n.
//   2. Leer y escribir en Supabase.
//
// Uso:  GET /api/diagnostico
type Global = Record<string, any>;

const g = globalThis as unknown as Global;

interface Req {
  method?: string;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
  headers?:
    | { get?: (nombre: string) => string | null }
    | Record<string, string | string[] | undefined>;
}

interface Res {
  status(codigo: number): Res;
  json(cuerpo: unknown): void;
  setHeader(clave: string, valor: string): void;
  end(cuerpo?: unknown): void;
  send(cuerpo: unknown): void;
}

function entorno(): Record<string, string | undefined> {
  return (g.process?.env ?? {}) as Record<string, string | undefined>;
}

/**
 * Lee una cabecera de la peticion.
 *
 * En las serverless functions de Vercel (runtime Node) req.headers es un
 * objeto plano, no un Headers, asi que headers.get() no existe.
 */
function valorCabecera(req: Req, nombre: string): string {
  const cabeceras: any = req?.headers;
  if (!cabeceras) return '';
  if (typeof cabeceras.get === 'function') return String(cabeceras.get(nombre) ?? '');
  const valor = cabeceras[nombre];
  return Array.isArray(valor) ? String(valor[0] ?? '') : String(valor ?? '');
}

/** Host de Neon (sin la contraseña), para comparar con la de n8n. */
function hostDeNeon(): string {
  const url = String(entorno().DATABASE_URL ?? entorno().NEON_DATABASE_URL ?? '').trim();
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return '(DATABASE_URL no es una URL valida)';
  }
}

// ── Configuracion comun (inline: Vercel no empaqueta imports fuera de api/) ──

/** Webhook de n8n que crea el pedido y devuelve la url de la pasarela de Stripe. */
const N8N_WEBHOOK_POR_DEFECTO =
  'https://barcafeteria.app.n8n.cloud/webhook/crear-pedido-domicilio';
/** Version de pruebas (solo responde una llamada tras "Execute workflow"). */
const N8N_WEBHOOK_TEST_POR_DEFECTO =
  'https://barcafeteria.app.n8n.cloud/webhook-test/crear-pedido-domicilio';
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


function normalizarTelefono(valor: string | undefined): string {
  const digitos = String(valor ?? '').replace(/\D/g, '');
  if (!digitos) return '';
  if (digitos.length === 9) return `34${digitos}`;
  if (digitos.length === 10 && digitos.startsWith('6')) return `34${digitos}`;
  if (digitos.length === 11 && digitos.startsWith('34')) return digitos;
  return digitos;
}

/**
 * Convierte el evento de Stripe en el pedido normalizado que recibe n8n.
 * (Misma funcion que usa /api/webhook.)
 */
function construirPedido(evento: any): Record<string, unknown> {
  const datos = (evento?.data ?? {}) as Record<string, any>;
  const objeto = (datos.object ?? evento?.object ?? {}) as Record<string, any>;
  const detalles = (objeto.customer_details ?? {}) as Record<string, any>;
  const metadata = (objeto.metadata ?? {}) as Record<string, any>;

  const envio = (objeto.shipping ?? null) as Record<string, any> | null;
  const direccionStripe = envio?.address
    ? {
        calle: [envio.address.line1, envio.address.line2].filter(Boolean).join(', '),
        codigoPostal: envio.address.postal_code ?? '',
        ciudad: envio.address.city ?? '',
        pais: envio.address.country ?? '',
      }
    : null;

  const direccion = {
    calle: metadata.calle ?? direccionStripe?.calle ?? '',
    numero: metadata.numero ?? '',
    piso: metadata.piso ?? '',
    codigoPostal: metadata.codigoPostal ?? direccionStripe?.codigoPostal ?? '',
    ciudad: metadata.ciudad ?? direccionStripe?.ciudad ?? '',
    pais: direccionStripe?.pais ?? 'ES',
  };
  const direccionCompleta =
    metadata.direccion ||
    [
      direccion.calle,
      direccion.numero,
      direccion.piso,
      direccion.codigoPostal,
      direccion.ciudad,
    ]
      .filter(Boolean)
      .join(', ');

  let articulos: any[] = [];
  try {
    articulos = metadata.items ? JSON.parse(metadata.items) : [];
  } catch {
    articulos = [];
  }

  const tipoEntrega = metadata.tipoEntrega ?? (envio ? 'domicilio' : 'recogida');
  const telefono = normalizarTelefono(
    metadata.cliente_telefono ?? metadata.telefono ?? detalles.phone ?? '',
  );

  return {
    evento: String(evento?.type ?? 'checkout.session.completed'),
    idPedido: objeto.id ?? '',
    idPago: objeto.payment_intent ?? '',
    fecha: objeto.created
      ? new Date(objeto.created * 1000).toISOString()
      : new Date().toISOString(),
    modoPrueba: evento?.livemode !== true,

    correo: metadata.correo ?? detalles.email ?? objeto.customer_email ?? '',
    nombre: metadata.nombre ?? detalles.name ?? '',
    telefono,
    cliente_telefono: telefono,

    tipoEntrega,
    recogida: tipoEntrega === 'recogida',
    domicilio: tipoEntrega === 'domicilio',
    direccion: direccionCompleta,
    direccionDetalle: direccion,
    modoRecogida:
      metadata.modoRecogida ?? (tipoEntrega === 'recogida' ? 'recogida' : 'domicilio'),
    mesa: metadata.mesa ?? '',

    total: objeto.amount_total ? (objeto.amount_total / 100).toFixed(2) : '',
    subtotal: objeto.amount_subtotal ? (objeto.amount_subtotal / 100).toFixed(2) : '',
    impuestos: objeto.total_tax_amounts?.length
      ? (objeto.total_tax_amounts[0].amount / 100).toFixed(2)
      : '0.00',
    moneda: objeto.currency ?? 'eur',
    metodoPago: objeto.payment_method_types?.[0] ?? '',

    articulos,

    urlOrigen: metadata.urlOrigen ?? '',
    restaurante: 'Las Mesas · Café & Bar',
    telefonoRestaurante: '+34 928 896 097',
    whatsappRestaurante: '346010000000',
  };
}

/** Evento de Stripe de ejemplo. */
function eventoDeEjemplo(): Record<string, unknown> {
  return {
    id: 'evt_1ABCdef',
    type: 'checkout.session.completed',
    livemode: false,
    created: 1762900000,
    data: {
      object: {
        id: 'cs_test_a1B2c3D4e5F6g7H8i9J0',
        object: 'checkout.session',
        payment_intent: 'pi_test_X9Y8Z7W6v5U4',
        amount_total: 1480,
        amount_subtotal: 1480,
        currency: 'eur',
        payment_method_types: ['card'],
        customer_email: 'cliente@ejemplo.com',
        customer_details: {
          email: 'cliente@ejemplo.com',
          name: 'Ana Pérez',
          phone: '600000000',
        },
        metadata: {
          nombre: 'Ana Pérez',
          telefono: '34600000000',
          cliente_telefono: '34600000000',
          correo: 'cliente@ejemplo.com',
          tipoEntrega: 'domicilio',
          recogida: 'false',
          domicilio: 'true',
          direccion: 'Calle Mayor, nº 24, 3º B, 35018, Las Palmas de Gran Canaria',
          calle: 'Calle Mayor',
          numero: '24',
          piso: '3º B',
          codigoPostal: '35018',
          ciudad: 'Las Palmas de Gran Canaria',
          modoRecogida: 'domicilio',
          mesa: '',
          urlOrigen: 'https://lasmesasbarcafet.com/#carta',
          items: JSON.stringify([
            { id: '3', name: 'Burger Pizza', qty: 1, price: '12,00 €' },
            { id: '62', name: 'Tropical', qty: 2, price: '1,40 €' },
          ]),
        },
        shipping: {
          address: {
            line1: 'Calle Mayor, nº 24, 3º B',
            line2: '',
            postal_code: '35018',
            city: 'Las Palmas de Gran Canaria',
            country: 'ES',
          },
        },
      },
    },
  };
}

async function debugPedidoHandler(req: Req, res: Res): Promise<void> {
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  let evento: unknown = null;
  if (req?.method === 'POST') {
    const body = req.body;
    if (typeof body === 'string') {
      try {
        evento = JSON.parse(body);
      } catch {
        evento = null;
      }
    } else if (body && typeof body === 'object') {
      evento = body;
    }
  }

  if (!evento) evento = eventoDeEjemplo();

  const pedido = construirPedido(evento);
  const articulos = (pedido.articulos ?? []) as any[];

  res.status(200);
  res.json({articulos:articulos.length});
}


export default async function handler(req: Req, res: Res): Promise<void> {
  await proteger(req,res,'diagnostico',()=>atender(req,res));
}

async function atender(req: Req, res: Res): Promise<void> {
  // El proveedor puede añadir parámetros al enlace de vista previa.
  // Esta ruta solo recibe informes y nunca despacha acciones administrativas.
  if (req.query?.vista==='csp' && req.query.__endpoint===undefined) {
    return informeCsp(req,res);
  }
  if (!entrada(req, res, 'GET POST')) return;
  if (rolDeUsuario(await usuarioDeSolicitud(req,res))!=='admin') {
    res.status(403).json({error:'Acceso restringido.'});
    return;
  }
  if (req.query?.vista==='runtime') {
    const canarias=instanteCanario('2027-06-15','20:00')?.fechaHora.endsWith('+01:00') &&
      instanteCanario('2027-01-15','20:00')?.fechaHora.endsWith('+00:00');
    const completa=(process.config.variables as {icu_small?:boolean}).icu_small===false &&
      new Intl.DateTimeFormat('es',{month:'long',timeZone:'Atlantic/Canary'}).format(new Date('2027-01-15T12:00Z'))==='enero';
    res.status(200).json({node:process.versions.node,icu:process.versions.icu,completa,canarias});
    return;
  }
  if (req.query?.vista==='esquema-reservas') {
    const {conexion}=await import('./_pagos.js');
    const {rows}=await conexion().query(
      "select column_name, data_type from information_schema.columns where table_schema='public' and table_name='solicitudes_reserva' and column_name in ('fecha','hora')");
    res.status(200).json({fechaLocal:rows.some((r:any)=>r.column_name==='fecha'&&r.data_type==='date'),
      horaLocal:rows.some((r:any)=>r.column_name==='hora'&&r.data_type==='time without time zone')});
    return;
  }
  const endpoint = req?.query?.__endpoint;
  const endpointSolicitado = Array.isArray(endpoint) ? endpoint[0] : endpoint;
  if (endpointSolicitado === 'debug-pedido') {
    await debugPedidoHandler(req, res);
    return;
  }

  const env = entorno();
  // Se muestra la URL que se usaria de verdad (con el valor por defecto si
  // la variable del entorno es un placeholder).
  const urlN8n = urlWebhookN8n(true);
  const urlSupabaseReal = urlSupabase();
  const keySupabase =
    env.SUPABASE_SECRET_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY ?? '';

  const resultado: Record<string, unknown> = {
    variables: {
      N8N_WEBHOOK_URL: urlN8n,
      SUPABASE_URL: urlSupabaseReal,
      SUPABASE_SECRET_KEY: claveSupabase() ? 'configurada' : 'FALTA',
      N8N_WEBHOOK_URL_TEST: env.N8N_WEBHOOK_URL_TEST ? 'configurada' : 'no',
      STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY ? 'configurada' : 'FALTA',
      DATABASE_URL: env.DATABASE_URL ? 'configurada' : 'FALTA (los pedidos van a Supabase)',
      NTFY_TOPIC: env.NTFY_TOPIC ? env.NTFY_TOPIC : 'FALTA (topic de ntfy para avisar a la tablet)',
      // Host de Neon (sin contraseña): sirve para comprobar que la credencial
      // de Postgres de n8n apunta a esta misma base de datos.
      NEON_HOST: env.DATABASE_URL ? hostDeNeon() : '',
      N8N_WEBHOOK_NOTIFICAR: env.N8N_WEBHOOK_NOTIFICAR ? 'configurada' : 'no',
    },
  };

  // 1) DNS + conexion con n8n
  if (urlN8n) {
    const inicio = Date.now();
    try {
      const r = await g.fetch(urlN8n, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [{ id: 4, qty: 1 }] }),
        signal: AbortSignal.timeout(20000),
      });
      const texto = await r.text();
      resultado.n8n = {
        ok: r.ok,
        estado: r.status,
        ms: Date.now() - inicio,
        respuesta: texto.slice(0, 300),
      };
    } catch (error) {
      resultado.n8n = {
        ok: false,
        ms: Date.now() - inicio,
        error: 'Servicio no disponible',
        causa: error instanceof Error ? String(error.cause ?? '') : '',
      };
    }
  }

  // 2) Supabase: lectura de la tabla productos
  if (urlSupabaseReal && claveSupabase()) {
    try {
      const r = await g.fetch(urlSupabaseReal + '/rest/v1/productos?select=id&limit=1', {
        headers: { apikey: claveSupabase(), Authorization: 'Bearer ' + claveSupabase() },
        signal: AbortSignal.timeout(15000),
      });
      const texto = await r.text();
      resultado.supabase = {
        ok: r.ok,
        estado: r.status,
        respuesta: texto.slice(0, 200),
      };
    } catch (error) {
      resultado.supabase = {
        ok: false,
        error: 'Servicio no disponible',
      };
    }
  }

  // 3) Neon (base de datos de los pedidos): conexion y estado de la tabla
  const urlNeon = String(env.DATABASE_URL ?? env.NEON_DATABASE_URL ?? '').trim();
  if (!urlNeon) {
    resultado.neon = {
      ok: false,
      error: 'Falta DATABASE_URL: los pedidos se guardan en Supabase en vez de en Neon.',
    };
  } else {
    try {
      const pg: any = await import('pg');
      const Pool = pg?.default?.Pool ?? pg?.Pool;
      const pool = new Pool({
        connectionString: conexionTLS(urlNeon),
        max: 1,
        connectionTimeoutMillis: 10000,
      });
      const inicio = Date.now();
      try {
        const r = await pool.query(
          "select count(*)::int as total from information_schema.tables where table_schema = 'public' and table_name = 'pedidos'",
        );
        const existe = Number(r?.rows?.[0]?.total ?? 0) > 0;
        let columnas = '';
        if (existe) {
          const c = await pool.query(
            "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'pedidos' order by ordinal_position",
          );
          columnas = (c?.rows ?? []).map((x: any) => x.column_name).join(', ');
        }
        const pedidos = existe
          ? await pool.query('select count(*)::int as total from public.pedidos')
          : null;
        // Claves primarias: hacen falta para saber si se puede usar
        // "on conflict" al importar productos.
        const pk = await pool.query(
          "select tc.table_name, kcu.column_name from information_schema.table_constraints tc join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema where tc.table_schema = 'public' and tc.constraint_type = 'PRIMARY KEY'",
        );
        // La tabla de productos (la carta) y su numero de filas.
        const tablas = await pool.query(
          "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
        );
        const existeProductos = (tablas?.rows ?? []).some(
          (t: any) => t.table_name === 'products',
        );
        let productos = null;
        let columnasProductos = '';
        if (existeProductos) {
          const cp = await pool.query(
            "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'products' order by ordinal_position",
          );
          columnasProductos = (cp?.rows ?? []).map((x: any) => x.column_name).join(', ');
          const np = await pool.query('select count(*)::int as total from public.products');
          productos = np?.rows?.[0]?.total ?? 0;
        }
        // Detalle de la tabla products: tipo, si admite null y el default.
        let detalleProductos = '';
        if (existeProductos) {
          try {
            const dc = await pool.query(
              "select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = 'products' order by ordinal_position",
            );
            detalleProductos = (dc?.rows ?? [])
              .map((x: any) => `${x.column_name}:${x.data_type}${x.is_nullable === 'YES' ? '?' : ''}${x.column_default ? '=' + String(x.column_default).slice(0, 22) : ''}`)
              .join(' | ');
          } catch (error) {
            detalleProductos = 'error: ' + ('Servicio no disponible');
          }
        }

        // Prueba real de escritura: se inserta un producto de prueba y se
        // borra. Si esto funciona, la importacion del panel tambien.
        let pruebaProductos = 'no se pudo comprobar';
        if (existeProductos) {
          try {
            const r = await pool.query(
              "insert into products (id, name, description, price, image_url, is_available, category_id) values (-999, 'prueba', null, 0, null, true, null) returning id",
            );
            const idInsertado = r?.rows?.[0]?.id;
            await pool.query('delete from products where id = $1', [idInsertado ?? -999]);
            pruebaProductos = 'ok (se puede escribir y borrar en products)';
          } catch (error) {
            pruebaProductos =
              'FALLO: ' + ('Servicio no disponible').slice(0, 300);
          }
        }

        // ── Prueba final de "Agotado" ──
        // Se marca un producto como no disponible, se comprueba que la API
        // publica lo dice y que el checkout lo rechaza, y se deja como
        // estaba. Asi se verifica toda la cadena sin tocar nada.
        let pruebaAgotado: any = 'no se pudo comprobar';
        if (existeProductos) {
          try {
            const idPrueba = 4;
            const original = await pool.query(
              'select is_available from products where id = $1',
              [idPrueba],
            );
            const disponibilidadOriginal = original?.rows?.[0]?.is_available !== false;

            await pool.query('update products set is_available = false where id = $1', [idPrueba]);

            const host =
              valorCabecera(req, 'x-forwarded-host') || valorCabecera(req, 'host');
            const proto = valorCabecera(req, 'x-forwarded-proto') || 'https';
            const fallback = String(entorno().NEXT_PUBLIC_URL ?? '').trim();
            const base = host
              ? proto + '://' + host
              : /^https?:\/\//.test(fallback)
                ? fallback.replace(/\/+$/, '')
                : '';

            let laApiLoDice = false;
            let elCheckoutLoRechaza = false;
            let codigoCheckout = 0;
            let detalle = '';

            // La fila de Neon, para confirmar que el cambio se guardo.
            const fila = await pool.query(
              'select id, name, is_available from public.products where id = $1',
              [idPrueba],
            );
            const agotadoEnNeon = fila?.rows?.[0]?.is_available === false;

            if (base) {
              const catalogo = await g.fetch(base + '/api/productos');
              const lista = await catalogo.json();
              const producto = (Array.isArray(lista) ? lista : []).find(
                (x: any) => Number(x.id) === idPrueba,
              );
              laApiLoDice = producto?.disponible === false;

              const pedido = await g.fetch(base + '/api/checkout', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  items: [{ id: String(idPrueba), name: 'prueba', price: '6,50 EUR', quantity: 1 }],
                  customerEmail: 'prueba@lasmesas.com',
                  customerName: 'Prueba de inventario',
                  telefono: '600000000',
                  tipoEntrega: 'recogida',
                  total: '6.50',
                  direccion: { calle: '', numero: '', piso: '', codigoPostal: '', ciudad: '' },
                }),
              });
              const texto = await pedido.text();
              codigoCheckout = pedido.status;
              // 409 = "no esta disponible" (lo que buscamos). 403 = el local
              // esta cerrado ahora mismo, que tambien es un rechazo correcto.
              elCheckoutLoRechaza = pedido.status === 409 || pedido.status === 403;
              detalle = texto.slice(0, 200);
            }

            await pool.query('update products set is_available = $2 where id = $1', [
              idPrueba,
              disponibilidadOriginal,
            ]);

            pruebaAgotado = {
              producto: idPrueba,
              agotadoEnNeon,
              laApiPublicaLoMarcaComoAgotado: laApiLoDice,
              elCheckoutLoRechaza,
              codigoCheckout,
              respuestaCheckout: detalle,
              restaurado: true,
              nota:
                codigoCheckout === 403
                  ? 'El checkout ha rechazado por horario (403). El rechazo por producto agotado (409) se ve en horario de apertura.'
                  : '',
            };
          } catch (error) {
            pruebaAgotado =
              'FALLO: ' + ('Servicio no disponible').slice(0, 300);
          }
        }

        // ── Tabla de solicitudes de celebracion ──
        // Se muestran las columnas y las ultimas filas insertadas. Sirve
        // para saber que expresiones tienen que usar los nodos de n8n: el
        // nodo de Postgres devuelve las COLUMNAS de la tabla, no el JSON
        // que envio la web.
        let detalleCelebracion: any = null;
        const existeCelebracion = (tablas?.rows ?? []).some(
          (t: any) => t.table_name === 'solicitudes_celebracion',
        );
        if (existeCelebracion) {
          try {
            const dc = await pool.query(
              "select column_name, data_type, is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'solicitudes_celebracion' order by ordinal_position",
            );
            const filas = await pool.query(
              'select * from public.solicitudes_celebracion order by id desc limit 5',
            );
            detalleCelebracion = {
              columnas: (dc?.rows ?? []).map(
                (x: any) =>
                  `${x.column_name}:${x.data_type}${x.is_nullable === 'YES' ? '?' : ''}`,
              ),
              totalFilas: filas?.rows?.length ?? 0,
              filas: filas?.rows ?? [],
            };
          } catch (error) {
            detalleCelebracion =
              'error: ' + ('Servicio no disponible');
          }
        }

        resultado.neon = {
          ok: true,
          ms: Date.now() - inicio,
          pruebaProductos,
          pruebaAgotado,
          detalleCelebracion,
          tablas: (tablas?.rows ?? []).map((t: any) => t.table_name),
          clavesPrimarias: (pk?.rows ?? []).map(
            (x: any) => x.table_name + '.' + x.column_name,
          ),
          tablaPedidos: existe,
          columnas,
          pedidos: pedidos?.rows?.[0]?.total ?? null,
          tablaProductos: existeProductos,
          columnasProductos,
          detalleProductos,
          productos,
        };
      } finally {
        await pool.end().catch(() => {});
      }
    } catch (error) {
      resultado.neon = {
        ok: false,
        error: 'Servicio no disponible',
        causa: error instanceof Error ? String(error.cause ?? '') : '',
      };
    }
  }

  // ── Prueba de ntfy: se manda un mensaje real al topic de la tablet ──
  // El topic se puede indicar con ?ntfy=mi-topic o con NTFY_TOPIC en el
  // entorno. Si no hay ninguno, se usa uno de pruebas.
  const pedido = req?.query?.ntfy;
  const topicPedido = Array.isArray(pedido) ? pedido[0] : pedido;
  const topicNtfy = String(topicPedido ?? entorno().NTFY_TOPIC ?? 'las-mesas-prueba').trim();
  try {
    // El cuerpo es exactamente el que manda el nodo de n8n: texto plano y sin
    // cabeceras (asi se prueba tambien que ntfy lo acepta sin Content-Type).
    const mensaje = [
      '---------------------------------',
      'Pedido: PED-PRUEBA',
      '---------------------------------',
      'Detalles:',
      '1 x Producto de prueba - 6,50 EUR',
      '---------------------------------',
      'Total: 6,50 EUR',
    ].join('\n');
    const r = await g.fetch('https://ntfy.sh/' + encodeURIComponent(topicNtfy), {
      method: 'POST',
      body: mensaje,
    });
    const texto = await r.text();
    resultado.ntfy = {
      topic: topicNtfy,
      estado: r.status,
      ok: r.ok,
      respuesta: texto.slice(0, 400),
    };
  } catch (error) {
    resultado.ntfy = {
      topic: topicNtfy,
      ok: false,
      error: 'Servicio no disponible',
    };
  }

  res.status(200);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const estado=(v:unknown)=>(v as {ok?:boolean} | undefined)?.ok===true;
  res.json({n8n:estado(resultado.n8n),supabase:estado(resultado.supabase),neon:estado(resultado.neon),ntfy:estado(resultado.ntfy)});
}
