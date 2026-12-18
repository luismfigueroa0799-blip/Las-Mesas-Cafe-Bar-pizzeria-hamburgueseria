import { createRequire } from 'node:module';
const cargar = createRequire(import.meta.url);
export type EstacionComanda = 'cocina' | 'barra';
type Aviso = { id: string; mesa: number|null; destinos: EstacionComanda[]; efectivo?:"nuevo"|"cobrar" };
export function payloadComanda({id,mesa,efectivo}: Aviso, panel: EstacionComanda) {
  const name = panel === 'barra' ? 'Barra' : 'Cocina';
  if(efectivo)return {
    title:(efectivo==='nuevo'?'Nuevo pedido en efectivo':'Cobro pendiente')+' · Mesa '+mesa,
    body:efectivo==='nuevo'?'Preparar el pedido. Pendiente de cobrar.':'Han pasado cinco minutos. Hay que cobrar la mesa '+mesa+'.',
    url:'/admin/'+panel+'#cobros',tag:'efectivo-'+efectivo+'-'+id+'-'+panel,
  };
  return {
    title: 'Nueva comanda · '+(mesa===null?'Para llevar':name),
    body: `${mesa===null?'Para llevar':`Mesa ${mesa}`}. Abre ${name} para ver la comanda.`,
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

type Recogida = {id:string; mesa:number|null; device_id:string; estacion:EstacionComanda};
export function validarSuscripcionCamarero(x: any) {
  if(typeof x?.endpoint!=='string'||x.endpoint.length>2048) return null;
  try {
    const u=new URL(x.endpoint);
    const h=u.hostname;
    const proveedor=['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com','push.services.mozilla.com'].includes(h)
      || h.endsWith('.notify.windows.com') || h.endsWith('.push.apple.com');
    if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash||!proveedor) return null;
    const {auth,p256dh}=x.keys??{};
    if(typeof auth!=='string'||typeof p256dh!=='string'||!/^[\w-]{22}$/.test(auth)||!/^[\w-]{87}$/.test(p256dh)) return null;
    return {endpoint:u.href,keys:{auth,p256dh}};
  } catch {return null;}
}
export async function avisarRecogida(pool:any,aviso:Recogida,transporte=obtenerTransporte,env=process.env) {
  const {VAPID_SUBJECT:subject,VAPID_PUBLIC_KEY:publicKey,VAPID_PRIVATE_KEY:privateKey}=env;
  if(!subject||!publicKey||!privateKey) return;
  const {rows:[row]}=await pool.query(`
    select s.endpoint,s.subscription from public.camarero_push_subscriptions s
      join public.camarero_devices d on d.device_id=s.device_id and d.revoked_at is null
      where s.device_id=$1`,[aviso.device_id]);
  if(!row)return;
  const destino=aviso.estacion==='cocina'?'la comida en Cocina':'las bebidas en Barra';
  try {
    await transporte().sendNotification(row.subscription,JSON.stringify({
      title:`${aviso.mesa===null?'Para llevar':`Mesa ${aviso.mesa}`} · Lista para recoger`,
      body:`Recoge ${destino}.`,
      url:aviso.mesa===null?'/camarero?servicio=para_llevar#comandas-mesa':`/camarero?mesa=${aviso.mesa}#comandas-mesa`,
      tag:`recoger-${aviso.id}-${aviso.estacion}`,
    }),{vapidDetails:{subject,publicKey,privateKey},TTL:120,urgency:'high',timeout:3000});
    console.info('[comandas] aviso de recogida aceptado por proveedor:',aviso.estacion);
  } catch(e) {
    const status=(e as {statusCode?:number})?.statusCode;
    if(status===404||status===410)await pool.query(
      'delete from public.camarero_push_subscriptions where endpoint=$1 and device_id=$2',[row.endpoint,aviso.device_id]);
    throw e;
  }
}

/** Verify the browser's own subscription and the station's current paired device. */
export async function estadoAvisoDePanel(pool:any,endpoint:string,keys:any,panel:EstacionComanda,deviceId:string) {
  const sinRegistro={activo:false, reparar:false};
  if(typeof keys?.auth!=='string'||typeof keys?.p256dh!=='string'||!keys.auth||!keys.p256dh)return sinRegistro;
  try {
    const {rows:[row]}=await pool.query(`
      select coalesce((to_jsonb(s)->'panel_device_ids')->>$2,to_jsonb(s)->>'device_id') as dispositivo
      from public.cocina_push_subscriptions s where endpoint=$1
      and coalesce(to_jsonb(s)->'paneles','["cocina"]'::jsonb) ? $2::text
      and subscription->'keys'->>'auth'=$3 and subscription->'keys'->>'p256dh'=$4
    `,[endpoint,panel,keys.auth,keys.p256dh]);
    if(!row)return sinRegistro;
    return {activo:row.dispositivo===deviceId,reparar:row.dispositivo!==deviceId};
  }catch(e){
    if((e as {code?:string})?.code==='42P01')return sinRegistro;
    throw e;
  }
}

type PanelAviso = EstacionComanda | 'camarero';
/** A user-initiated test may only target their current paired browser. */
export async function probarAvisoPanel(pool:any,input:unknown,panel:PanelAviso,deviceId:string,transporte=obtenerTransporte,env=process.env,esperaMs=0) {
  const sub=validarSuscripcionCamarero(input);
  if(!sub)return 'sin-registro';
  const {VAPID_SUBJECT:subject,VAPID_PUBLIC_KEY:publicKey,VAPID_PRIVATE_KEY:privateKey}=env;
  if(!subject||!publicKey||!privateKey)return 'sin-configurar';
  const parametros=[sub.endpoint,deviceId,sub.keys.auth,sub.keys.p256dh];
  let registro;
  try {
    const {rows:[row]} = panel==='camarero'
      ? await pool.query(`select endpoint,subscription from public.camarero_push_subscriptions
          where endpoint=$1 and device_id=$2 and subscription->'keys'->>'auth'=$3 and subscription->'keys'->>'p256dh'=$4`,parametros)
      : await pool.query(`select endpoint,subscription from public.cocina_push_subscriptions s where endpoint=$1
          and coalesce((to_jsonb(s)->'panel_device_ids')->>$5,to_jsonb(s)->>'device_id')=$2
          and subscription->'keys'->>'auth'=$3 and subscription->'keys'->>'p256dh'=$4 and $5=any(paneles)`,[...parametros,panel]);
    registro=row;
  }catch(e){if((e as {code?:string})?.code==='42P01')return 'sin-registro';throw e;}
  if(!registro)return 'sin-registro';
  if(esperaMs)await new Promise(r=>setTimeout(r,esperaMs));
  const nombre=panel==='cocina'?'Cocina':panel==='barra'?'Barra':'Camarero';
  try {
    await transporte().sendNotification(sub,JSON.stringify({
      title:`Prueba de aviso · ${nombre}`,
      body:'Las Mesas · Solo una prueba, no es una comanda.',
      url:panel==='camarero'?'/camarero':`/admin/${panel}`,
      tag:`las-mesas-prueba-${panel}`,
    }),{vapidDetails:{subject,publicKey,privateKey},TTL:30,urgency:'high',timeout:3500});
    console.info('[comandas] aviso de prueba aceptado:',panel);
    return 'aceptado';
  }catch(e){
    const status=(e as {statusCode?:number})?.statusCode;
    if(status===404||status===410){
      const tabla=panel==='camarero'?'camarero_push_subscriptions':'cocina_push_subscriptions';
      await pool.query(`delete from public.${tabla} where endpoint=$1 and subscription=$2::jsonb`,
        [sub.endpoint,JSON.stringify(registro.subscription)]);
      return 'caducado';
    }
    console.warn('[comandas] aviso de prueba rechazado:',panel,status??'sin-codigo');
    return 'no-enviado';
  }
}
