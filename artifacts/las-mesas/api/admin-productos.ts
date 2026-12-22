import { conexionTLS } from './_neon-tls.js';
import { proteger, entrada } from './_entrada.js';
import {prepararCaja,tablaCaja,cobrarEfectivo,recordar} from './_efectivo.js';
import { entregar } from './_pagos.js';
import { createHash, randomBytes } from 'node:crypto';
import { operarJornadas } from './_jornada-diaria.js';
import { prepararPartes, repartirPedidos } from './_pedido-partes.js';
import { accionBarra, accionCocina, finalizado, tipoPedido } from './_pedido-operativo.js';
// API del panel de inventario (/admin/inventario).
//
//   GET   -> lista de productos con su disponibilidad
//   PATCH  -> { id, is_available } cambia la disponibilidad de un producto
//
// Administración gestiona productos; Barra y Cocina solo acceden a sus vistas
// operativas. El token se valida contra Supabase Auth.
// Authorization: Bearer <token> y se valida contra Supabase Auth.
//
// Los productos viven en NEON, en la tabla `products`
// (id, name, description, price, image_url, is_available, category_id).
import { origenDelMismoSitio, puedeEntrar, rolDeUsuario, sesionTemporalmenteNoVerificable, usuarioDeSolicitud } from './_admin-auth.js';
import { estadoAvisoDePanel, probarAvisoPanel } from './_aviso-comanda.js';
import { operarComandas } from './_comandas.js';
import { autorizarDispositivo, idDispositivoAutorizado } from './_staff-devices.js';

type Global = Record<string, any>;

const g = globalThis as unknown as Global;

interface Req {
  method?: string;
  headers?:
    | { get?: (nombre: string) => string | null }
    | Record<string, string | string[] | undefined>;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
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

const SUPABASE_URL_POR_DEFECTO = 'https://fohxajfpnriusuybdteu.supabase.co';
function urlSupabase(): string {
  const configurada = String(entorno().SUPABASE_URL ?? '').trim();
  if (/^https?:\/\/[^\s]+$/.test(configurada)) return configurada.replace(/\/+$/, '');
  return SUPABASE_URL_POR_DEFECTO;
}
function claveSupabase(): string {
  const variables = entorno();
  return variables.SUPABASE_SECRET_KEY ?? variables.SUPABASE_SERVICE_ROLE_KEY ?? '';
}

function responder(res: Res, cuerpo: unknown, estado = 200): void {
  res.status(estado);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.json(cuerpo);
}

function leerCuerpo(req: Req): Record<string, any> {
  const body = req?.body;
  if (typeof body === 'string') {
    try {
      return JSON.parse(body) as Record<string, any>;
    } catch {
      return {};
    }
  }
  return (body ?? {}) as Record<string, any>;
}

// ── Neon ──

let poolNeon: any = null;

async function poolDeNeon(): Promise<any | null> {
  const url = String(entorno().DATABASE_URL ?? entorno().NEON_DATABASE_URL ?? '').trim();
  if (!url) return null;
  if (poolNeon) return poolNeon;
  try {
    const pg: any = await import('pg');
    const Pool = pg?.default?.Pool ?? pg?.Pool;
    if (!Pool) return null;
    poolNeon = new Pool({
      connectionString: conexionTLS(url),
      max: 2,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
    });
    return poolNeon;
  } catch (error) {
    g.console?.error?.('[admin] no se pudo cargar pg:');
    return null;
  }
}

async function consultarNeon(sql: string, valores: unknown[] = []): Promise<any[]> {
  const pool = await poolDeNeon();
  if (!pool) return [];
  try {
    const r = await pool.query(sql, valores);
    return r?.rows ?? [];
  } catch (error) {
    g.console?.error?.('[admin] error en Neon:');
    return [];
  }
}

export default async function handler(req: Req, res: Res): Promise<void> {
  await proteger(req,res,'admin-productos',()=>atender(req,res));
}

async function atender(req: Req, res: Res): Promise<void> {
  if (!entrada(req, res, 'GET POST PATCH DELETE')) return;
  if (req.query?.vista === 'comandas') { await operarComandas(req,res); return; }
  const metodo = String(req?.method ?? 'GET').toUpperCase();
  if (metodo !== 'GET' && !origenDelMismoSitio(req)) {
    responder(res, { error: 'Origen no autorizado.' }, 403);
    return;
  }
  const cuerpo = metodo === 'POST' ? leerCuerpo(req) : {};
  if (req.query?.vista === 'repartidor') {
    if (!await autorizarDispositivo(req, 'repartidor')) {
      responder(res, { error: 'Autoriza este móvil con un código de repartidor.' }, 403);
      return;
    }
    const permiso = typeof cuerpo.permiso === 'string' ? cuerpo.permiso : '';
    const accion = cuerpo.accion;
    if (metodo !== 'POST' || !/^[a-f0-9]{64}$/.test(permiso) || (accion !== 'ver' && accion !== 'entregar')) {
      responder(res, { error: 'Enlace de reparto inválido.' }, 400);
      return;
    }
    try {
      const pool = await poolDeNeon();
      if (!pool) { responder(res, { error: 'Reparto no disponible.' }, 503); return; }
      const hash = createHash('sha256').update(permiso).digest('hex');
      if (accion === 'entregar') {
        await pool.query(
          "update public.pedidos set estado_cocina='entregado' where reparto_token_hash=$1 and reparto_expira>now() and estado_cocina='en_reparto'",
          [hash],
        );
      }
      const { rows } = await pool.query(
        "select id_pedido as codigo, case when estado_cocina='en_reparto' then direccion end as direccion, estado_cocina as estado from public.pedidos where reparto_token_hash=$1 and reparto_expira>now() and estado_cocina in ('en_reparto','entregado')",
        [hash],
      );
      if (!rows.length) { responder(res, { error: 'Este enlace ha caducado o ya no está disponible.' }, 404); return; }
      responder(res, { pedido: rows[0] });
    } catch {
      responder(res, { error: 'No se pudo consultar el reparto.' }, 503);
    }
    return;
  }
  const accion = String(cuerpo.accion ?? '').toLowerCase();
  const vistaPedidos = Array.isArray(req.query?.vista) ? req.query?.vista[0] : req.query?.vista;
  const vistaCelebraciones = Array.isArray(req.query?.vista) ? req.query?.vista[0] : req.query?.vista;
  const vistaReservas = Array.isArray(req.query?.vista) ? req.query?.vista[0] : req.query?.vista;
  const usuario = await usuarioDeSolicitud(req, res);
  let rol = rolDeUsuario(usuario);
  const sesionTemporal = !usuario && sesionTemporalmenteNoVerificable(req);
  const sesionNoDisponible = () => responder(res, {error:'No se pudo comprobar la sesión. Vuelve a intentarlo.'}, 503);
  const solicitaGestionCocina = req.query?.gestion === '1' && (vistaPedidos === 'cocina' || accion === 'actualizar_cocina');
  if (solicitaGestionCocina && sesionTemporal) { sesionNoDisponible(); return; }
  if (solicitaGestionCocina && rol !== 'admin') { responder(res, {error:'Acceso exclusivo de Administración.'}, usuario ? 403 : 401); return; }
  if (solicitaGestionCocina && metodo === 'POST' && entorno().VERCEL_ENV === 'preview') { responder(res, {error:'En la vista de prueba no se cambian pedidos reales.'}, 403); return; }
  if (req.query?.vista === 'panel-resumen') {
    if (sesionTemporal) { sesionNoDisponible(); return; }
    if (rol !== 'admin') { responder(res, {error:'Acceso exclusivo de Administración.'}, usuario ? 403 : 401); return; }
    if (metodo !== 'GET') { responder(res, {error:'Método no permitido.'}, 405); return; }
    const pool = await poolDeNeon();
    if (!pool) { responder(res, {error:'Neon no está disponible.'}, 503); return; }
    const [r,d] = await Promise.allSettled([
      pool.query(`select count(*)::int as total from public.solicitudes_reserva
        where fecha = (now() at time zone 'Atlantic/Canary')::date and estado is distinct from 'cancelada'`),
      pool.query(`select panel, count(*)::int as vinculados, max(last_seen)::text as ultima
        from public.staff_panel_devices where panel in ('barra','cocina') and revoked_at is null group by panel`),
    ]);
    responder(res, { reservas: r.status === 'fulfilled' ? Number(r.value.rows[0]?.total ?? 0) : null,
      dispositivos: d.status === 'fulfilled' ? d.value.rows : null });
    return;
  }
  if(req.query?.vista==='jornada'){
    if(sesionTemporal){sesionNoDisponible();return;}
    if(rol!=='admin'){responder(res,{error:'Acceso exclusivo de Administración.'},usuario?403:401);return;}
    const pool=await poolDeNeon();
    if(!pool){responder(res,{error:'Neon no está disponible.'},503);return;}
    if(metodo==='POST' && entorno().VERCEL_ENV==='preview'){responder(res,{error:'Vista de prueba: no se modifican jornadas ni cobros reales.'},403);return;}
    await operarJornadas(pool,req,cuerpo,String(usuario?.id??'administración'),(respuesta,estado)=>responder(res,respuesta,estado));
    return;
  }
  let panelSolicitado: 'barra' | 'cocina' | null = null;
  if (metodo === 'GET' && (vistaPedidos === 'barra' || vistaPedidos === 'cocina')) panelSolicitado = vistaPedidos;
  if (metodo === 'POST' && (accion === 'registrar_push' || accion === 'eliminar_push' || accion === 'comprobar_push' || accion === 'probar_push')) {
    const panelPush = String(cuerpo.panel ?? '').toLowerCase();
    if (panelPush === 'barra' || panelPush === 'cocina') panelSolicitado = panelPush;
  }
  if (metodo === 'POST' && accion === 'actualizar_cocina') panelSolicitado = 'cocina';
  if (metodo === 'POST' && ['marcar_barra_lista','actualizar_entrega','cobrar_efectivo'].includes(accion)) panelSolicitado = 'barra';
  if (rol !== 'admin' && panelSolicitado && await autorizarDispositivo(req, panelSolicitado)) rol = panelSolicitado;
  if (!rol) {
    if (sesionTemporal && !panelSolicitado) { sesionNoDisponible(); return; }
    responder(res, { error: usuario ? 'Esta cuenta no está autorizada para usar los paneles' : 'El dispositivo no está autorizado.' }, usuario ? 403 : 401);
    return;
  }
  if (rolDeUsuario(usuario) === null && !panelSolicitado) {
    responder(res, { error: 'Esta cuenta no está autorizada para usar los paneles' }, 403);
    return;
  }

  // Vista de cocina dentro de la misma función para no superar el límite de
  // funciones serverless del proyecto.
  if ((!req?.method || req.method === 'GET') && (vistaPedidos === 'cocina' || vistaPedidos === 'barra')) {
    if (!puedeEntrar(rol, vistaPedidos)) {
      responder(res, { error: 'Esta cuenta no tiene acceso a este panel' }, 403);
      return;
    }
    if (!(solicitaGestionCocina && rol === 'admin') && !await autorizarDispositivo(req, vistaPedidos)) {
      responder(res, { error: 'Este dispositivo no está autorizado para recibir pedidos de este panel.' }, 403);
      return;
    }
    const esVistaBarra = vistaPedidos === 'barra';
    const pool = await poolDeNeon();
    if (!pool) {
      responder(res, { error: 'Neon no está configurado (falta DATABASE_URL)' }, 503);
      return;
    }
    try {
      await prepararPartes(pool); await prepararCaja(pool);
      // Recupera entregas si Stripe agota los reintentos o el pago se confirmó desde el retorno.
      await recordar(pool).catch(()=>console.warn('Recordatorio pendiente'));
      await entregar(pool).catch((e)=>{if(e.code!=='42P01') console.warn('Aviso de pago pendiente');});
      const resultado = await pool.query(
        `select p.id, p.id_pedido, p.cliente_nombre, p.cliente_telefono, p.direccion,
                p.productos, p.total, p.tipo_entrega, p.estado, p.estado_cocina, p.barra_listo, p.fecha,
                coalesce(e.mesa::text,to_jsonb(p)->>'mesa',to_jsonb(p)->>'mesa_id', '') as mesa, e.creado as efectivo_desde, e.cobrado as efectivo_cobrado, now()>=e.creado+interval '5 minutes' as vencido
         from public.pedidos p left join ${tablaCaja} e on e.pedido=p.id and not e.anulado
         where coalesce(p.fecha, now()) >= now() - interval '${esVistaBarra ? '30 days' : '3 days'}'
           and (lower(btrim(coalesce(p.estado, ''))) in ('pagado', 'paid') or (p.estado='pendiente' and e.pedido is not null and e.cobrado is null))
         order by (e.pedido is not null and e.cobrado is null) desc,p.fecha desc nulls last, p.id desc
         limit ${esVistaBarra ? 500 : 150}`,
      );
      const pedidos = (await repartirPedidos(pool,resultado.rows)).map((fila: any) => {
        return {
          id: Number(fila.id),
          codigo: String(fila.id_pedido ?? fila.id ?? ''),
          cliente: String(fila.cliente_nombre ?? ''),
          telefono: String(fila.cliente_telefono ?? ''),
          direccion: String(fila.direccion ?? ''),
          mesa: String(fila.mesa ?? ''),
          productos: fila.productos,
          requiereCocina: fila.requiereCocina,
          requiereBarra: fila.requiereBarra,
          barraLista: fila.barraLista,
          total: Number(fila.total ?? 0),
          tipoEntrega: tipoPedido({tipoEntrega:fila.tipo_entrega,mesa:fila.mesa}),
          estadoPago: fila.efectivo_desde ? (fila.efectivo_cobrado?'efectivo_cobrado':'efectivo_pendiente') : String(fila.estado ?? '').toLowerCase(),
          vencido: Boolean(fila.vencido),
          estadoCocina: String(fila.estado_cocina ?? 'pendiente').toLowerCase(),
          fecha: fila.fecha ? new Date(fila.fecha).toISOString() : null,
        };
      });
      responder(res, esVistaBarra
        ? { pedidos, pushPublicKey: String(entorno().VAPID_PUBLIC_KEY ?? '').trim() || null }
        : { pedidos, pushPublicKey: String(entorno().VAPID_PUBLIC_KEY ?? '').trim() || null });
    } catch (error) {
      g.console?.error?.('[admin] no se pudieron cargar los pedidos de cocina:');
      responder(res, { error: 'No se pudieron cargar los pedidos de cocina' }, 502);
    }
    return;
  }

  // Avanza únicamente el estado operativo de cocina; el estado de pago se
  // conserva aparte en `pedidos.estado`.
  if (req?.method === 'POST') {
    const body = leerCuerpo(req);
    const accion = String(body.accion ?? '').toLowerCase();
    if (accion === 'registrar_push' || accion === 'eliminar_push' || accion === 'comprobar_push' || accion === 'probar_push') {
      const panelPush = String(body.panel ?? '').toLowerCase();
      if ((panelPush !== 'barra' && panelPush !== 'cocina') || !puedeEntrar(rol, panelPush)) {
        responder(res, { error: 'Esta cuenta no puede gestionar los avisos de ese panel' }, 403);
        return;
      }
      const deviceId = await idDispositivoAutorizado(req, panelPush);
      if (!deviceId) { responder(res, { error: 'Este dispositivo no está autorizado para los avisos de ese panel.' }, 403); return; }
      const subscription = body.subscription && typeof body.subscription === 'object' ? body.subscription : null;
      const endpoint = String(subscription?.endpoint ?? '').trim();
      if (!endpoint || !/^https:\/\//i.test(endpoint)) {
        responder(res, { error: 'La suscripción de notificaciones no es válida' }, 400);
        return;
      }
      const pool = await poolDeNeon();
      if (!pool) {
        responder(res, { error: 'Neon no está configurado (falta DATABASE_URL)' }, 503);
        return;
      }
      try {
        if (accion === 'probar_push') {
          const estado = await probarAvisoPanel(pool, subscription, panelPush, deviceId, undefined, undefined, 6000);
          responder(res,{estado});
          return;
        }
        if (accion === 'comprobar_push') {
          const estado = await estadoAvisoDePanel(pool, endpoint, subscription?.keys, panelPush, deviceId);
          responder(res, estado);
          return;
        }
        await pool.query(`create table if not exists public.cocina_push_subscriptions (
          endpoint text primary key,
          subscription jsonb not null,
          paneles text[] not null default array['cocina']::text[],
          created_at timestamptz not null default now(),
          last_seen timestamptz not null default now(),
          device_id text
        )`);
        await pool.query(`alter table public.cocina_push_subscriptions
          add column if not exists paneles text[] not null default array['cocina']::text[]`);
        await pool.query(`alter table public.cocina_push_subscriptions add column if not exists device_id text`);
        await pool.query(`alter table public.cocina_push_subscriptions add column if not exists panel_device_ids jsonb not null default '{}'::jsonb`);
        if (accion === 'registrar_push') {
          await pool.query(
            `insert into public.cocina_push_subscriptions as push_actual (endpoint, subscription, paneles, device_id, panel_device_ids)
             values ($1, $2::jsonb, array[$3]::text[], $4, jsonb_build_object($3::text,$4::text))
             on conflict (endpoint) do update set
               subscription = excluded.subscription,
               paneles = case when $3 = any(push_actual.paneles)
                 then push_actual.paneles
                 else array_append(push_actual.paneles, $3) end,
               panel_device_ids = coalesce((select jsonb_build_object(d.panel,d.device_id) from public.staff_panel_devices d
                    where d.device_id=push_actual.device_id and d.revoked_at is null and d.panel=any(push_actual.paneles)), '{}'::jsonb)
                    || push_actual.panel_device_ids || excluded.panel_device_ids,
               device_id = excluded.device_id,
               last_seen = now()`,
            [endpoint, JSON.stringify(subscription), panelPush, deviceId],
          );
          responder(res, { ok: true, activo: true });
        } else {
          await pool.query(
            `update public.cocina_push_subscriptions
             set paneles = array_remove(paneles, $2::text), panel_device_ids = panel_device_ids - $2::text, last_seen = now()
             where endpoint = $1 and $2 = any(paneles) and coalesce(panel_device_ids ->> $2::text, device_id) = $3`,
            [endpoint, panelPush, deviceId],
          );
          await pool.query(
            'delete from public.cocina_push_subscriptions where endpoint = $1 and cardinality(paneles) = 0',
            [endpoint],
          );
          responder(res, { ok: true, activo: false });
        }
      } catch (error) {
        g.console?.error?.('[admin] no se pudo guardar la suscripción push de cocina:');
        responder(res, { error: 'No se pudo guardar la configuración de avisos' }, 502);
      }
      return;
    }
    if (accion === 'cobrar_efectivo') {
      if(!puedeEntrar(rol,'barra')||!await autorizarDispositivo(req,'barra'))return responder(res,{error:'Se requiere autorización de barra.'},403);
      const id=Number(body.id), centimos=Number(body.centimos);
      if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(centimos)||centimos<1||body.confirmado!==true)
        return responder(res,{error:'Confirma el importe recibido.'},400);
      try {
        const pool=await poolDeNeon();
        if(!await cobrarEfectivo(pool,id,centimos,String(usuario?.id || 'Barra autorizada')))
          return responder(res,{error:'El pedido ha cambiado. Revisa el cobro.'},409);
        return responder(res,{ok:true});
      } catch {return responder(res,{error:'Revisa el estado del pedido antes de volver a cobrar.'},503);}
    }
    if (accion === 'marcar_barra_lista') {
      if(!puedeEntrar(rol,'barra')||!await autorizarDispositivo(req,'barra')){
        responder(res,{error:'Este dispositivo no está autorizado para Barra.'},403);return;
      }
      const id=Number(body.id);
      if(!Number.isSafeInteger(id)||id<1){responder(res,{error:'Pedido no válido.'},400);return;}
      try{
        const pool=await poolDeNeon();
        if(!pool){responder(res,{error:'No se pudo abrir la base.'},503);return;}
        await prepararPartes(pool); await prepararCaja(pool);
        const r=await pool.query(`select productos,estado_cocina,barra_listo from public.pedidos
          where id=$1 and (lower(btrim(coalesce(estado,''))) in ('pagado','paid') or (estado='pendiente' and exists(select 1 from ${tablaCaja} e where e.pedido=$1 and e.cobrado is null and not e.anulado)))`,[id]);
        const [pedido]=await repartirPedidos(pool,r.rows);
        if(!pedido||!pedido.requiereBarra||finalizado(pedido.estado_cocina)||pedido.estado_cocina==='en_reparto'){
          responder(res,{error:'Este pedido no tiene bebidas pendientes para Barra.'},409);return;
        }
        const guardado=await pool.query(`update public.pedidos set barra_listo=true where id=$1
          and (lower(btrim(coalesce(estado,''))) in ('pagado','paid') or (estado='pendiente' and exists(select 1 from ${tablaCaja} e where e.pedido=$1 and e.cobrado is null and not e.anulado)))
          and estado_cocina not in ('servido','entregado','en_reparto') returning id`,[id]);
        if(!guardado.rows.length){responder(res,{error:'El pedido cambió. Actualiza la lista.'},409);return;}
        responder(res,{ok:true,barraLista:true});
      }catch{responder(res,{error:'No se pudo guardar el estado de Barra.'},503);}
      return;
    }
    if (accion === 'actualizar_cocina' || accion === 'actualizar_entrega') {
      const panel = accion === 'actualizar_entrega' ? 'barra' : 'cocina';
      if (!puedeEntrar(rol, panel)) {
        responder(res, { error: 'Esta cuenta no tiene permiso para actualizar ese estado.' }, 403);
        return;
      }
      if (!(panel === 'cocina' && solicitaGestionCocina && rol === 'admin') && !await autorizarDispositivo(req, panel)) {
        responder(res, { error: 'Este dispositivo no está autorizado para ese panel.' }, 403);
        return;
      }
      const id = Number(body.id);
      const siguiente = String(body.estado_cocina ?? '').toLowerCase();
      const estadosValidos = new Set(['confirmado', 'preparando', 'listo', 'servido', 'en_reparto', 'entregado']);
      if (!Number.isInteger(id) || id <= 0 || !estadosValidos.has(siguiente)) {
        responder(res, { error: 'Datos de pedido no válidos' }, 400);
        return;
      }
      const pool = await poolDeNeon();
      if (!pool) {
        responder(res, { error: 'Neon no está configurado (falta DATABASE_URL)' }, 503);
        return;
      }
      try {
        await prepararPartes(pool); await prepararCaja(pool);
        const actual=await pool.query(`select p.estado_cocina,p.tipo_entrega,p.barra_listo,p.productos,
          coalesce(to_jsonb(p)->>'mesa',to_jsonb(p)->>'mesa_id','') as mesa
          from public.pedidos p where p.id=$1 and (lower(btrim(coalesce(p.estado,''))) in ('pagado','paid') or (p.estado='pendiente' and exists(select 1 from ${tablaCaja} e where e.pedido=$1 and e.cobrado is null and not e.anulado)))`,[id]);
        const [pedido]=await repartirPedidos(pool,actual.rows);
        if (!pedido) {
          responder(res, { error: 'No se encontró el pedido' }, 404);
          return;
        }
        const estadoActual = String(pedido.estado_cocina ?? 'pendiente').toLowerCase();
        const accionPermitida=(panel==='barra'?accionBarra:accionCocina)({...pedido,tipoEntrega:pedido.tipo_entrega,estadoCocina:estadoActual});
        if(accionPermitida?.estado!==siguiente){
          responder(res, { error: 'Ese cambio de estado no está permitido' }, 409);
          return;
        }
        const permiso = siguiente === 'en_reparto' ? randomBytes(32).toString('hex') : null;
        if (permiso) {
          await pool.query('alter table public.pedidos add column if not exists reparto_token_hash text, add column if not exists reparto_expira timestamptz');
        }
        const asignacion = permiso ? ", reparto_token_hash = $5, reparto_expira = now() + interval '24 hours'" : '';
        const valores = [id, siguiente, estadoActual, panel === 'barra' && pedido.requiereBarra];
        const actualizado = await pool.query(
          `update public.pedidos set estado_cocina = $2${asignacion}
           where id = $1 and estado_cocina = $3
           and (lower(btrim(coalesce(estado,''))) in ('pagado','paid') or (estado='pendiente' and exists(select 1 from ${tablaCaja} e where e.pedido=$1 and e.cobrado is null and not e.anulado)))
           and (not $4::boolean or barra_listo is true) returning id, estado_cocina`,
          permiso ? [...valores, createHash('sha256').update(permiso).digest('hex')] : valores,
        );
        if (!actualizado.rows?.length) {
          responder(res, { error: 'El pedido cambió mientras lo actualizabas. Actualiza la lista.' }, 409);
          return;
        }
        responder(res, { ok: true, id, estadoCocina: siguiente, ...(permiso ? { permisoReparto: permiso } : {}) });
      } catch (error) {
        g.console?.error?.('[admin] no se pudo actualizar el estado de cocina:');
        responder(res, { error: 'No se pudo actualizar el pedido' }, 502);
      }
      return;
    }
  }

  if (rol !== 'admin') {
    responder(res, { error: 'Solo Administración puede gestionar productos y opciones' }, 403);
    return;
  }

  if (metodo === 'GET' && vistaReservas === 'reservas') {
    const pool = await poolDeNeon();
    if (!pool) { responder(res, { error: 'Neon no está configurado (falta DATABASE_URL)' }, 503); return; }
    try {
      await pool.query(`create table if not exists public.solicitudes_reserva (
        id serial primary key, codigo text, nombre varchar(120) not null, contacto varchar(120) not null,
        fecha date not null, hora time not null, numero_personas integer not null, comentarios text,
        estado text not null default 'pendiente', fecha_creacion timestamp without time zone not null default now(),
        actualizada_en timestamptz)`);
      await pool.query(`alter table public.solicitudes_reserva
        add column if not exists codigo text,
        add column if not exists estado text not null default 'pendiente',
        add column if not exists actualizada_en timestamptz`);
      await pool.query(`update public.solicitudes_reserva
        set codigo = 'RES-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))
        where codigo is null or btrim(codigo) = ''`);
      await pool.query(`create unique index if not exists solicitudes_reserva_codigo_idx
        on public.solicitudes_reserva (codigo)`);
      const resultado = await pool.query(`select id, codigo, nombre, contacto, fecha::text as fecha,
        to_char(hora, 'HH24:MI') as hora, numero_personas, comentarios, estado, fecha_creacion, actualizada_en
        from public.solicitudes_reserva order by fecha_creacion desc nulls last, id desc limit 250`);
      responder(res, { reservas: resultado.rows ?? [] });
    } catch (error) {
      g.console?.error?.('[admin] no se pudieron cargar las reservas:');
      responder(res, { error: 'No se pudieron cargar las solicitudes de reserva' }, 502);
    }
    return;
  }

  if (metodo === 'GET' && vistaCelebraciones === 'celebraciones') {
    const pool = await poolDeNeon();
    if (!pool) {
      responder(res, { error: 'Neon no está configurado (falta DATABASE_URL)' }, 503);
      return;
    }
    try {
      await pool.query(`alter table public.solicitudes_celebracion
        add column if not exists codigo text,
        add column if not exists estado text not null default 'nueva',
        add column if not exists recordatorio_enviado boolean not null default false,
        add column if not exists actualizada_en timestamptz`);
      await pool.query(`alter table public.solicitudes_celebracion
        alter column codigo set default ('CEL-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)))`);
      await pool.query(`update public.solicitudes_celebracion
        set codigo = 'CEL-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))
        where codigo is null or btrim(codigo) = ''`);
      await pool.query(`create unique index if not exists solicitudes_celebracion_codigo_idx
        on public.solicitudes_celebracion (codigo)`);
      const resultado = await pool.query(`select id, codigo, nombre, contacto, tipo_evento,
          fecha_aproximada, numero_personas, detalles, estado, fecha_creacion, actualizada_en
        from public.solicitudes_celebracion
        order by fecha_creacion desc nulls last, id desc
        limit 250`);
      responder(res, { solicitudes: resultado.rows ?? [] });
    } catch (error) {
      g.console?.error?.('[admin] no se pudieron cargar las celebraciones:');
      responder(res, { error: 'No se pudieron cargar las solicitudes de celebración' }, 502);
    }
    return;
  }

  // 2) Listar
  if (!req?.method || req.method === 'GET') {
    const filas = await consultarNeon(
      'select id, name, description, price, image_url, is_available, category_id, option_group_ids from products order by name',
    );
    responder(
      res,
      filas.map((f) => ({
        id: f.id,
        nombre: String(f.name ?? ''),
        descripcion: f.description ?? '',
        precio: Number(f.price ?? 0),
        imagen: f.image_url ?? null,
        categoria_id: f.category_id ?? null,
        disponible: f.is_available !== false,
        option_group_ids: f.option_group_ids ?? [],
      })),
    );
    return;
  }

  // 3) Guardar un producto (crear o actualizar) o borrarlo.
  //
  //   { accion: 'guardar', id?, name, description, price, image_url,
  //     category_id, is_available? }
  //   { accion: 'borrar', id }
  if (req.method === 'POST' || req.method === 'DELETE') {
    const body = leerCuerpo(req);
    const accion = String(body.accion ?? '').toLowerCase();

    if (accion === 'actualizar_reserva') {
      const id = typeof body.id === 'number' || (typeof body.id === 'string' && /^[1-9]\d*$/.test(body.id)) ? Number(body.id) : NaN;
      const estado = typeof body.estado === 'string' ? body.estado : '';
      const estadosPermitidos = ['pendiente', 'confirmada', 'rechazada'];
      if (!Number.isSafeInteger(id) || id < 1 || !estadosPermitidos.includes(estado)) {
        responder(res, { error: 'La reserva o el estado no son válidos' }, 400);
        return;
      }
      const pool = await poolDeNeon();
      if (!pool) { responder(res, { error: 'Neon no está configurado (falta DATABASE_URL)' }, 503); return; }
      try {
        const r = await pool.query(`update public.solicitudes_reserva
          set estado = $2, actualizada_en = now()
          where id = $1 returning id, estado, actualizada_en`, [id, estado]);
        if (!r.rows?.length) { responder(res, { error: 'No se encontró esa reserva' }, 404); return; }
        responder(res, { ok: true, solicitud: r.rows[0] });
      } catch (error) {
        g.console?.error?.('[admin] no se pudo actualizar la reserva:');
        responder(res, { error: 'No se pudo actualizar el estado de la reserva' }, 502);
      }
      return;
    }

    if (accion === 'actualizar_celebracion') {
      const id = Number(body.id);
      const estado = String(body.estado ?? '');
      const estadosPermitidos = ['nueva', 'contactada', 'propuesta_enviada', 'confirmada', 'no_concretada'];
      if (!Number.isInteger(id) || id < 1 || !estadosPermitidos.includes(estado)) {
        responder(res, { error: 'La solicitud o el estado no son válidos' }, 400);
        return;
      }
      const pool = await poolDeNeon();
      if (!pool) {
        responder(res, { error: 'Neon no está configurado (falta DATABASE_URL)' }, 503);
        return;
      }
      try {
        const r = await pool.query(`update public.solicitudes_celebracion
          set estado = $2, actualizada_en = now()
          where id = $1 returning id, estado, actualizada_en`, [id, estado]);
        if (!r.rows?.length) {
          responder(res, { error: 'No se encontró esa solicitud' }, 404);
          return;
        }
        responder(res, { ok: true, solicitud: r.rows[0] });
      } catch (error) {
        g.console?.error?.('[admin] no se pudo actualizar la celebración:');
        responder(res, { error: 'No se pudo actualizar el estado de la solicitud' }, 502);
      }
      return;
    }

    // ---- Borrar ----
    if (accion === 'borrar') {
      const id = Number(body.id);
      if (!Number.isFinite(id)) {
        responder(res, { error: 'Falta el id del producto' }, 400);
        return;
      }
      const pool = await poolDeNeon();
      if (!pool) {
        responder(res, { error: 'Neon no está configurado (falta DATABASE_URL)' }, 503);
        return;
      }
      try {
        const r = await pool.query('delete from products where id = $1 returning id', [id]);
        if (!r?.rows?.length) {
          responder(res, { error: 'No se encontró ese producto' }, 404);
          return;
        }
        responder(res, { ok: true, borrado: id });
      } catch (error) {
        g.console?.error?.('[admin] no se pudo borrar el producto:');
        responder(res, { error: 'No se pudo borrar el producto de Neon' }, 502);
      }
      return;
    }

    // ---- Guardar ----
    if (accion === 'guardar') {
      const pool = await poolDeNeon();
      if (!pool) {
        responder(res, { error: 'Neon no está configurado (falta DATABASE_URL)' }, 503);
        return;
      }

      const nombre = String(body.name ?? '').trim();
      const precio = Number(body.price ?? 0);
      if (!nombre) {
        responder(res, { error: 'El nombre del producto no puede estar vacío' }, 400);
        return;
      }
      if (!Number.isFinite(precio) || precio < 0) {
        responder(res, { error: 'El precio no es válido' }, 400);
        return;
      }

      const descripcion = body.description ? String(body.description) : null;
      const imagen = body.image_url ? String(body.image_url) : null;
      const categoriaId =
        body.category_id === null || body.category_id === undefined || body.category_id === ''
          ? null
          : Number(body.category_id);
      const disponible = body.is_available === undefined ? true : body.is_available !== false;
      // Grupos de opciones asociados (solo ids existentes, como TEXT[])
      const idsGrupos: string[] = Array.isArray(body.option_group_ids)
        ? body.option_group_ids.map((x: any) => String(x))
        : [];
      const id =
        body.id === undefined || body.id === null || body.id === '' ? null : Number(body.id);

      try {
        if (id !== null && Number.isFinite(id)) {
          const r = await pool.query(
            'update products set name = $2, description = $3, price = $4, image_url = $5, category_id = $6, is_available = $7, option_group_ids = $8 where id = $1 returning id, name, description, price, image_url, category_id, is_available, option_group_ids',
            [id, nombre, descripcion, precio, imagen, categoriaId, disponible, idsGrupos],
          );
          if (!r?.rows?.length) {
            responder(res, { error: 'No se encontró ese producto' }, 404);
            return;
          }
          responder(res, { ok: true, creado: false, producto: r.rows[0] });
          return;
        }

        // Producto nuevo: el id se calcula aqui (max + 1) para no depender
        // de que la columna tenga un default.
        const siguiente = await pool.query(
          'select coalesce(max(id), 0) + 1 as id from public.products',
        );
        const idNuevo = Number(siguiente?.rows?.[0]?.id ?? 1);
        const r = await pool.query(
          'insert into products (id, name, description, price, image_url, category_id, is_available, option_group_ids) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id, name, description, price, image_url, category_id, is_available, option_group_ids',
          [idNuevo, nombre, descripcion, precio, imagen, categoriaId, disponible, idsGrupos],
        );
        responder(res, { ok: true, creado: true, producto: r?.rows?.[0] ?? null });
      } catch (error) {
        g.console?.error?.('[admin] no se pudo guardar el producto:');
        responder(res, { error: 'No se pudo guardar el producto en Neon' }, 502);
      }
      return;
    }
  }

  // 4) Importar la carta desde Supabase a la tabla `products` de Neon.
  //
  // Los ids se copian tal cual para que coincidan con los que usa el flujo
  // de n8n. Si el producto ya existe en Neon se actualiza (nombre, precio y
  // disponibilidad), sin tocar la foto ni la descripcion que se hayan puesto
  // a mano.
  if (req.method === 'POST') {
    const body = leerCuerpo(req);
    if (String(body.accion ?? '').toLowerCase() !== 'importar') {
      responder(res, { error: 'Acción no válida' }, 400);
      return;
    }

    const key = claveSupabase();
    if (!key) {
      responder(res, { error: 'Supabase no está configurado' }, 503);
      return;
    }

    let origen: any[] = [];
    try {
      const r = await g.fetch(
        urlSupabase() +
          '/rest/v1/productos?select=id,nombre,precio,categoria,disponible&order=id',
        { headers: { apikey: key, Authorization: 'Bearer ' + key, Accept: 'application/json' } },
      );
      if (!r.ok) throw new Error('Supabase respondió ' + r.status);
      origen = await r.json();
    } catch (error) {
      g.console?.error?.('[admin] no se pudo leer la carta de Supabase:');
      responder(res, { error: 'No se pudo leer la carta de origen' }, 502);
      return;
    }

    if (!Array.isArray(origen) || !origen.length) {
      responder(res, { error: 'La carta de origen está vacía' }, 400);
      return;
    }

    const pool = await poolDeNeon();
    if (!pool) {
      responder(res, { error: 'Neon no está configurado (falta DATABASE_URL)' }, 503);
      return;
    }

    let insertados = 0;
    let actualizados = 0;
    try {
      for (const p of origen) {
        const id = Number(p.id);
        if (!Number.isFinite(id)) continue;
        const nombre = String(p.nombre ?? '');
        const precio = Number(p.precio ?? 0);
        const disponible = p.disponible !== false;
        // Primero se busca si ya existe (para no depender de que
        // `id` sea clave primaria) y se actualiza o se inserta.
        const existe = await pool.query('select id from products where id = $1', [id]);
        if (existe?.rowCount) {
          await pool.query(
            'update products set name = $2, price = $3, is_available = $4 where id = $1',
            [id, nombre, precio, disponible],
          );
          actualizados += 1;
        } else {
          await pool.query(
            'insert into products (id, name, description, price, image_url, is_available, category_id) values ($1, $2, $3, $4, $5, $6, $7)',
            [
              id,
              nombre,
              p.descripcion ?? null,
              precio,
              p.image_url ?? null,
              disponible,
              p.categoria_id ?? null,
            ],
          );
          insertados += 1;
        }
      }
    } catch (error) {
      g.console?.error?.('[admin] error importando la carta:');
      responder(res, { error: 'No se pudo escribir la carta en Neon' }, 502);
      return;
    }

    const total = await consultarNeon('select count(*)::int as total from products');
    responder(res, {
      ok: true,
      insertados,
      actualizados,
      total: total?.[0]?.total ?? 0,
    });
    return;
  }

  // 4) Cambiar la disponibilidad
  if (req.method === 'PATCH') {
    const body = leerCuerpo(req);
    const id = Number(body.id);
    const disponible = body.is_available === true || body.is_available === 'true';

    if (!Number.isFinite(id)) {
      responder(res, { error: 'Falta el id del producto' }, 400);
      return;
    }

    const filas = await consultarNeon(
      'update products set is_available = $2 where id = $1 returning id, name, is_available',
      [id, disponible],
    );
    if (!filas.length) {
      responder(res, { error: 'No se encontró ese producto' }, 404);
      return;
    }
    responder(res, {
      ok: true,
      id: filas[0].id,
      nombre: filas[0].name,
      disponible: filas[0].is_available !== false,
    });
    return;
  }

  responder(res, { error: 'Método no permitido' }, 405);
}
