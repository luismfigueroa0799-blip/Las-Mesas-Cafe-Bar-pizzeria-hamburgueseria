import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { idDispositivoAutorizado } from './_staff-devices.js';

const cargar = createRequire(import.meta.url);
const huella = (token: string) => createHash('sha256').update(token).digest('hex');
let preparada: Promise<void> | undefined;
export async function prepararReparto(pool: any) {
  preparada ??= pool.query(`
    create table if not exists public.lm_repartos (
      pedido bigint primary key, clave text unique, vence timestamptz not null,
      publicado timestamptz, dispositivo text, aceptado timestamptz,
      lat double precision, lon double precision, actualizado timestamptz
    );
    create table if not exists public.lm_avisos_repartidor (
      dispositivo text primary key, suscripcion jsonb not null
    )`).catch((e: unknown) => { preparada = undefined; throw e; });
  await preparada;
}

export async function crearSeguimiento(pool: any, id: string) {
  if (!pool || !/^\d+$/.test(id)) throw Error('Pedido sin identificar');
  await prepararReparto(pool);
  const token = randomBytes(32).toString('hex');
  await pool.query(`insert into public.lm_repartos(pedido,clave,vence)
    values ($1,$2,now()+interval '24 hours')`, [id, huella(token)]);
  return token;
}

export async function avisarMotoristas(pool: any, id: number) {
  const { VAPID_SUBJECT:subject, VAPID_PUBLIC_KEY:publicKey, VAPID_PRIVATE_KEY:privateKey } = process.env;
  if (!subject || !publicKey || !privateKey) return;
  const {rows} = await pool.query(`select a.* from public.lm_avisos_repartidor a
    join public.repartidor_devices d on d.device_id::text=a.dispositivo where d.revoked_at is null`);
  const push = cargar('web-push');
  await Promise.allSettled(rows.map(async (row:any) => {
    try {
      await push.sendNotification(row.suscripcion, JSON.stringify({
        title:'Las Mesas · Nuevo reparto',body:'Abre el panel para aceptar el pedido.',
        tag:'reparto-'+id,url:'/admin/repartidor'
      }), {vapidDetails:{subject,publicKey,privateKey}, TTL:120, urgency:'high', timeout:4500});
    } catch (e:any) {
      if ([404,410].includes(e.statusCode)) await pool.query(
        'delete from public.lm_avisos_repartidor where dispositivo=$1 and suscripcion=$2',
        [row.dispositivo,row.suscripcion]);
    }
  }));
}

export async function gestionarReparto(req:any, res:any, pool:any, b:any) {
  res.setHeader('Cache-Control','private, no-store');
  const error = (status:number, mensaje:string) => res.status(status).json({error:mensaje});
  if (req.method !== 'POST') return error(405,'Método no permitido.');
  if (!pool) return error(503,'Reparto no disponible.');
  if (b.accion === 'seguir') {
    if (typeof b.token !== "string" || !/^[a-f0-9]{64}$/.test(b.token)) return error(404,'Enlace inválido.');
    await prepararReparto(pool);
    const {rows} = await pool.query(`select p.id_pedido as codigo, p.estado_cocina as estado,
      r.aceptado, case when p.estado_cocina='en_reparto' and r.aceptado is not null
      and r.actualizado>now()-interval '30 seconds' then json_build_array(r.lat,r.lon) end as posicion
      from public.lm_repartos r join public.pedidos p on p.id=r.pedido
      where r.clave=$1 and r.vence>now() and lower(p.estado) in ('pagado','paid')`,[huella(b.token)]);
    if (!rows.length) return error(404,'Estamos comprobando el pedido. Si han pasado 24 horas, el enlace ha caducado.');
    return res.status(200).json(rows[0]);
  }
  const dispositivo = await idDispositivoAutorizado(req,'repartidor');
  if (!dispositivo) return error(403,'Vincula este móvil desde Administración.');
  await prepararReparto(pool);
  if (b.accion === 'avisos') {
    const sub=b.suscripcion;
    if (!/^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]*\.push\.apple\.com)\//i.test(sub?.endpoint)
      || !sub?.keys?.p256dh || !sub.keys.auth) return error(400,'Suscripción no admitida.');
    await pool.query(`insert into public.lm_avisos_repartidor values($1,$2)
      on conflict(dispositivo) do update set suscripcion=excluded.suscripcion`,[dispositivo,sub]);
    return res.status(200).json({ok:true});
  }
  if (b.accion === 'lista') {
    const {rows} = await pool.query(`select p.id,p.id_pedido as codigo,p.estado_cocina as estado,
      r.aceptado,case when r.dispositivo=$1 and p.estado_cocina='en_reparto' then p.direccion end as direccion
      from public.lm_repartos r join public.pedidos p on p.id=r.pedido
      where r.publicado is not null and r.vence>now() and lower(p.estado) in ('pagado','paid')
      and ((r.dispositivo is null and p.estado_cocina='en_reparto') or
        (r.dispositivo=$1 and p.estado_cocina in ('en_reparto','entregado')))
      order by r.publicado desc`,[dispositivo]);
    return res.status(200).json({pedidos:rows,clave:process.env.VAPID_PUBLIC_KEY});
  }
  const id=Number(b.id);
  if (!Number.isSafeInteger(id) || id<1) return error(400,'Pedido inválido.');
  const condicion = `p.id=r.pedido and r.pedido=$1 and r.publicado is not null
    and r.vence>now() and p.estado_cocina='en_reparto' and lower(p.estado) in ('pagado','paid')`;
  let resultado;
  if (b.accion === 'aceptar') {
    resultado=await pool.query(`update public.lm_repartos r set dispositivo=$2,aceptado=now()
      from public.pedidos p where ${condicion} and r.dispositivo is null`,[id,dispositivo]);
  } else if (b.accion === 'posicion') {
    if (!Number.isFinite(b.lat)||!Number.isFinite(b.lon)||Math.abs(b.lat)>90||Math.abs(b.lon)>180)
      return error(400,'Posición inválida.');
    resultado=await pool.query(`update public.lm_repartos r set lat=$3,lon=$4,actualizado=now()
      from public.pedidos p where ${condicion} and r.dispositivo=$2`,[id,dispositivo,b.lat,b.lon]);
  } else if (b.accion === 'entregar') {
    resultado=await pool.query(`with fin as (update public.pedidos p set estado_cocina='entregado'
      from public.lm_repartos r where ${condicion} and r.dispositivo=$2 returning p.id)
      update public.lm_repartos set lat=null,lon=null,actualizado=null where pedido in (select id from fin)`,[id,dispositivo]);
  } else return error(400,'Acción inválida.');
  if (!resultado.rowCount) return error(409,'Pedido ya asignado o finalizado.');
  return res.status(200).json({ok:true});
}
