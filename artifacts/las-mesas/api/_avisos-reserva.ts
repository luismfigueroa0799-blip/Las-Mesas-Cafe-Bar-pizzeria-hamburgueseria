import { timingSafeEqual } from 'node:crypto';
import { instanteCanario } from './_hora-canaria.js';

type Reserva={codigo:string;nombre:string;contacto:string;fecha:string;hora:string;numeroPersonas:number;comentarios:string|null};
export const columnasAvisos = `alter table public.solicitudes_reserva
  add column if not exists aviso_proximo timestamptz,
  add column if not exists aviso_intentos integer not null default 0,
  add column if not exists aviso_enviado boolean not null default false,
  add column if not exists aviso_escalado boolean not null default false,
  add column if not exists aviso_version integer not null default 0`;

export function cronAutorizado(req:any) {
  const clave=process.env.CRON_SECRET;
  if (!clave || clave.length<16) return false;
  const valor=Buffer.from(String(req.headers?.get?.('authorization')??req.headers?.authorization??''));
  const esperado=Buffer.from('Bearer '+clave);
  return valor.length===esperado.length && timingSafeEqual(valor,esperado);
}

async function notificar(r:Reserva) {
  const url=process.env.N8N_WEBHOOK_SOLICITUD_RESERVA_URL;
  const local=instanteCanario(r.fecha,r.hora);
  if (!local || !url?.startsWith('https://')) return false;
  try {
    const respuesta=await fetch(url,{
      method:'POST', redirect:'error', signal:AbortSignal.timeout(7000),
      headers:{'Content-Type':'application/json','Idempotency-Key':r.codigo},
      body:JSON.stringify({...r,...local,idempotency_key:r.codigo,estado:'pendiente'})
    });
    if (!respuesta.ok) return false;
    const dato=await respuesta.json();
    return dato?.ok===true && dato.alertaEnviada===true;
  } catch {return false;}
}
async function escalar(codigo:string) {
  const token=process.env.TELEGRAM_ALERT_BOT_TOKEN;
  const chat=process.env.TELEGRAM_ALERT_CHAT_ID;
  if(!token || !chat) return false;
  try {
    const r=await fetch('https://api.telegram.org/bot'+token+'/sendMessage',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(4000),
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({chat_id:chat,text:'Las Mesas · Aviso de reserva sin confirmar. Referencia '+codigo+'. Revisa Administración antes de contactar con el cliente.'})
    });
    return r.ok && (await r.json())?.ok===true;
  } catch {return false;}
}
export async function avisar(db:any,r:Reserva,intentos=0,escalado=false,version=0) {
  const enviado=await notificar(r);
  const alerta=escalado || (!enviado && await escalar(r.codigo));
  const demora=enviado ? null : [60,300,900,3600][intentos]??null;
  try {
    await db.query(`update public.solicitudes_reserva set aviso_enviado=$2,
      aviso_escalado=$3,aviso_intentos=aviso_intentos+1,
      aviso_proximo=now()+$4::integer*interval '1 second'
      where codigo=$1 and aviso_version=$5`,[r.codigo,enviado,alerta,demora,version]);
  } catch {console.error('[reservas] resultado de aviso pendiente de sincronizar');}
  if (demora && process.env.VERCEL_ENV==='production') {
    try {
      const {send}=await import('@vercel/queue');
      // Vercel admite un solo disparador de cola por función. El receptor distingue el tipo.
      await send('cobros-mesa',{tipo:'reserva',codigo:r.codigo},
        {delaySeconds:demora+5,idempotencyKey:r.codigo+'-'+version});
    } catch { console.warn('[reservas] recuperación programada pendiente'); }
  }
  if (!enviado) console.warn('[reservas] aviso pendiente',{intento:intentos+1,alerta,agotado:demora===null});
  return enviado;
}
export async function reintentar(db:any,codigo:string|null=null) {
  const {rows}=await db.query(`with lote as (
    select id from public.solicitudes_reserva where aviso_proximo<=now() and ($1::text is null or codigo=$1)
      and estado='pendiente' and not aviso_enviado and aviso_intentos<5
      order by aviso_proximo limit 4 for update skip locked
    ) update public.solicitudes_reserva r set aviso_proximo=now()+interval '2 minutes',
      aviso_version=aviso_version+1 from lote where r.id=lote.id
      returning r.codigo,r.nombre,r.contacto,to_char(r.fecha,'YYYY-MM-DD') as fecha,
      to_char(r.hora,'HH24:MI') as hora,r.numero_personas,r.comentarios,
      r.aviso_intentos,r.aviso_escalado,r.aviso_version`,[codigo]);
  await Promise.all(rows.map((x:any)=>avisar(db,{codigo:x.codigo,nombre:x.nombre,contacto:x.contacto,
    fecha:x.fecha,hora:x.hora,numeroPersonas:x.numero_personas,comentarios:x.comentarios},
    x.aviso_intentos,x.aviso_escalado,x.aviso_version)));
  if (process.env.RATE_LIMIT_SECRET) await db.query('delete from public.lm_cuotas where tramo < floor(extract(epoch from now()) / 600)-2')
    .catch(()=>console.warn('[cuotas] limpieza pendiente'));
  return rows.length;
}
