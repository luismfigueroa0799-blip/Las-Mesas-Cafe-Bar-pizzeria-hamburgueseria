import { createRequire } from 'node:module';
const cargar = createRequire(import.meta.url);
export type EstacionComanda = 'cocina' | 'barra';
type Aviso = { id: string; mesa: number; destinos: EstacionComanda[] };
export function payloadComanda({id,mesa}: Aviso, panel: EstacionComanda) {
  const name = panel === 'barra' ? 'Barra' : 'Cocina';
  return {
    title: 'Nueva comanda · '+name,
    body: `Mesa ${mesa}. Abre ${name} para ver la comanda.`,
    url: `/admin/${panel}#comandas-camarero`,
    tag: `comanda-camarero-${id}-${panel}`,
  };
}
type Transporte = {sendNotification: (subscription: object, payload: string, options: object)=>Promise<unknown>};
const obtenerTransporte = () => cargar('web-push') as Transporte;
export async function avisarComanda(pool: any, aviso: Aviso, transporte = obtenerTransporte, env = process.env) {
  const destinos = [...new Set(aviso.destinos)].filter(p => p === 'barra' || p === 'cocina');
  if (!destinos.length) return;
  const { VAPID_SUBJECT:subject, VAPID_PUBLIC_KEY:publicKey, VAPID_PRIVATE_KEY:privateKey } = env;
  if (!subject || !publicKey || !privateKey) {
    console.warn('[comandas] avisos sin configurar');
    return;
  }
  try {
    const { rows } = await pool.query(`
      select s.endpoint, s.subscription, d.panel
        from public.cocina_push_subscriptions s
        join public.staff_panel_devices d
          on d.device_id=coalesce((to_jsonb(s)->'panel_device_ids')->>d.panel, s.device_id) and d.revoked_at is null
       where d.panel=any($1::text[]) and d.panel=any(s.paneles)
       order by s.last_seen desc limit 100`, [destinos]);
    if (!rows.length) {console.info('[comandas] sin avisos suscritos para:',destinos.join(','));return;}
    const push = transporte();
    const envios = await Promise.allSettled(rows.map(async (r: {endpoint:string;subscription:object|string;panel:EstacionComanda}) => {
      if (!destinos.includes(r.panel)) return;
      const suscripcion = typeof r.subscription === 'string' ? JSON.parse(r.subscription) : r.subscription;
      try {
        await push.sendNotification(suscripcion, JSON.stringify(payloadComanda(aviso,r.panel)), {
          vapidDetails:{subject,publicKey,privateKey}, TTL:90, urgency:'high', timeout:4500,
        });
      } catch(e) {
        const status = (e as {statusCode?:number})?.statusCode;
        if(status===404||status===410)await pool.query('delete from public.cocina_push_subscriptions where endpoint=$1',[r.endpoint]);
        throw e;
      }
    }));
    const fallas = envios.filter(r=>r.status==='rejected').length;
    console.info('[comandas] avisos aceptados por proveedor:',envios.length-fallas,'/ destinados:',envios.length);
  } catch(e) {
    // Si aún no hay suscripciones no hay ningún dispositivo que avisar.
    if((e as {code?:string})?.code!=='42P01')console.warn('[comandas] no se pudo consultar o enviar avisos');
  }
}
