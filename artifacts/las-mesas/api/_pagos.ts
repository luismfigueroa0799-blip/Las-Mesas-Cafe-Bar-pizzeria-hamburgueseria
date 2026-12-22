import { conexionTLS } from './_neon-tls.js';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
const cargar = createRequire(import.meta.url);
const tabla = process.env.VERCEL_ENV === 'production' ? 'public.lm_checkout' : 'public.lm_checkout_preview';
let pool:any;
export function conexion() {
  const connectionString = process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connectionString) throw Error('Neon sin configurar');
  return pool ??= new (cargar('pg').Pool)({connectionString: conexionTLS(connectionString),max:3,connectionTimeoutMillis:5000,idleTimeoutMillis:10000});
}
export function firmaValida(raw:Buffer, header:string, secret:string, now=Date.now()) {
  const partes=header.split(',').map(p=>p.trim());
  const t=partes.find(p=>p.startsWith('t='))?.slice(2);
  if (!secret || !t || !/^\d+$/.test(t) || Math.abs(now/1000-Number(t))>300) return false;
  const firma=createHmac('sha256',secret).update(t+'.').update(raw).digest();
  return partes.some(p=>/^v1=[a-f0-9]{64}$/i.test(p) && timingSafeEqual(firma,Buffer.from(p.slice(3),'hex')));
}
export function entornoValido(live:boolean) {
  const key=process.env.STRIPE_SECRET_KEY || '';
  return live===false ? /^(sk|rk)_test_/.test(key) :
    live===true && process.env.VERCEL_ENV==='production' && /^(sk|rk)_live_/.test(key);
}
export function comprobar(s:any,p:any) {
  const ref=String(s.metadata?.pedido_id || s.client_reference_id || '');
  return s.mode==='payment' && s.status==='complete' && s.payment_status==='paid' &&
    entornoValido(s.livemode) && s.id===p.sesion && s.currency==='eur' &&
    Number.isSafeInteger(s.amount_total) && s.amount_total>0 && s.amount_total===p.centimos &&
    p.centimos===Number(p.actual) && !!ref && (ref===String(p.pedido) || ref===p.codigo) &&
    (!s.client_reference_id || [p.codigo,String(p.pedido)].includes(s.client_reference_id));
}
export function sesionDeUrl(url:string) {
  const u=new URL(url);
  if (u.origin!=='https://checkout.stripe.com') throw Error('Destino inválido');
  const id=u.pathname.match(/\/(cs_(test|live)_[a-zA-Z0-9]+)$/)?.[1];
  if (!id || !entornoValido(id.startsWith('cs_live_'))) throw Error('Entorno de pago incorrecto');
  return id;
}
export type EtapaVinculo = 'validar_url' | 'stripe_consulta' | 'validar_sesion' | 'neon_tabla' | 'neon_vinculo' | 'validar_vinculo';
export async function vincular(url:string,ref:string,esperado:number,
  etapa:(paso:EtapaVinculo,estado?:number)=>void=()=>{}) {
  etapa('validar_url');
  const sesion=sesionDeUrl(url);
  if(!ref || !Number.isSafeInteger(esperado) || esperado<=0) throw Error('Pedido no válido');
  etapa('stripe_consulta');
  const resp=await fetch('https://api.stripe.com/v1/checkout/sessions/'+sesion,{
    redirect:'error',headers:{Authorization:'Bearer '+process.env.STRIPE_SECRET_KEY},signal:AbortSignal.timeout(7000)
  });
  if(!resp.ok) {
    etapa('stripe_consulta',resp.status);
    throw Error('Stripe no reconoce la sesión');
  }
  etapa('validar_sesion');
  const s:any=await resp.json();
  if(s.id!==sesion || s.mode!=='payment' || s.currency!=='eur' || s.status!=='open' ||
     s.amount_total!==esperado || !entornoValido(s.livemode)) throw Error('Revisar el total y la sesión');
  etapa('neon_tabla');
  const db=conexion();
  await db.query(`CREATE TABLE IF NOT EXISTS ${tabla} (
    sesion text PRIMARY KEY, pedido bigint UNIQUE NOT NULL, centimos integer NOT NULL,
    confirmado timestamptz, evento text UNIQUE, enviados text[] NOT NULL DEFAULT '{}',
    intentos int NOT NULL DEFAULT 0, siguiente timestamptz, terminado boolean NOT NULL DEFAULT false)`);
  etapa('neon_vinculo');
  const filtro=/^[1-9]\d*$/.test(ref)?'id=$2::bigint':'id_pedido=$2';
  const r=await db.query(`INSERT INTO ${tabla} AS t (sesion,pedido,centimos)
    SELECT $1,id,$3::int FROM public.pedidos WHERE ${filtro} AND round(total::numeric*100)=$3
    AND $4::text<>'' AND (id::text=$4 OR id_pedido=$4) AND ($5::text IS NULL OR id::text=$5 OR id_pedido=$5)
    AND lower(estado) IN ('pendiente','pendiente_pago','pendiente_de_pago')
    ON CONFLICT(sesion) DO UPDATE SET sesion=excluded.sesion
    WHERE t.pedido=excluded.pedido AND t.centimos=excluded.centimos RETURNING pedido`,[sesion,ref,esperado,s.metadata?.pedido_id || s.client_reference_id || '',s.client_reference_id || null]);
  etapa('validar_vinculo');
  if(r.rowCount!==1) throw Error('El pedido y el pago no coinciden');
  return sesion;
}
export async function confirmar(s:any,evento:string|null,db=conexion()) {
  const c=await db.connect();
  try {
    await c.query('BEGIN');
    const {rows:[p]}=await c.query(`SELECT t.*,p.id_pedido AS codigo,p.estado,round(p.total::numeric*100) AS actual
      FROM ${tabla} t JOIN public.pedidos p ON p.id=t.pedido WHERE t.sesion=$1 FOR UPDATE OF t,p`,[s.id]);
    if(!p || !comprobar(s,p)) throw Error('Pago sin conciliación');
    if(!p.confirmado) {
      const estado=String(p.estado).toLowerCase();
      if(['pendiente','pendiente_pago','pendiente_de_pago'].includes(estado)){
        await c.query("UPDATE public.pedidos SET estado='pagado' WHERE id=$1",[p.pedido]);
      } else if(!['pagado','preparando','listo','en_reparto','entregado','servido'].includes(estado)) throw Error('Revisar estado');
      const tokens=String(s.metadata?.ruleta_token_hashes || s.metadata?.ruleta_token_hash || '').split(',').filter(t=>/^[a-f0-9]{64}$/.test(t));
      if(tokens.length) await c.query('UPDATE public.ruleta_vales SET redeemed_at=now() WHERE token_hash=ANY($1::text[]) AND redeemed_at IS NULL',[tokens]);
      await c.query(`UPDATE ${tabla} SET confirmado=now(),evento=$2,siguiente=now() WHERE sesion=$1`,[s.id,evento]);
    }
    await c.query('COMMIT');
    return p.codigo;
  } catch(e) {await c.query('ROLLBACK');throw e;}
  finally {c.release();}
}

// Se reclama una entrega con plazo de recuperación ante caídas del proceso.
export async function entregar(db:any,sesion?:string, transporte=()=>cargar('web-push')) {
  const {rows:[job]}=await db.query(`UPDATE ${tabla} SET siguiente=now()+interval '60 seconds',intentos=intentos+1
    WHERE NOT terminado AND siguiente<=now() AND sesion=(SELECT sesion FROM ${tabla} WHERE confirmado IS NOT NULL AND NOT terminado
      AND siguiente<=now() AND ($1::text IS NULL OR sesion=$1) ORDER BY siguiente LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING *`,[sesion??null]);
  if(!job) {
    if(sesion && (await db.query('SELECT 1 FROM '+tabla+' WHERE sesion=$1 AND NOT terminado',[sesion])).rowCount) throw Error('En espera');
    return;
  }
  const procesar=async(key:string,send:()=>Promise<void>)=>{
    if(job.enviados.includes(key)) return;
    await send();
    await db.query(`UPDATE ${tabla} SET enviados=array_append(enviados,$2) WHERE sesion=$1`,[job.sesion,key]);
  };
  const env=process.env;
  const tareas:Promise<void>[]=[];
  const vigente=Date.now()-new Date(job.confirmado).getTime()<900000;
  const {rows}=!vigente?{rows:[]}:await db.query(`SELECT DISTINCT ON (s.endpoint,d.panel) s.endpoint,s.subscription,d.panel
    FROM public.cocina_push_subscriptions s JOIN public.staff_panel_devices d
    ON d.device_id=coalesce((to_jsonb(s)->'panel_device_ids')->>d.panel,s.device_id)
    WHERE d.revoked_at IS NULL AND d.panel IN ('barra','cocina') AND d.panel=ANY(s.paneles)`);
  // Activar solo al sustituir el trigger anterior de n8n por el receptor autenticado.
  if(env.PAGOS_N8N_URL) tareas.push(procesar('n8n',async()=>{
    if(!env.PAGOS_N8N_TOKEN || !env.PAGOS_N8N_URL?.startsWith('https://')) throw Error();
    const r=await fetch(env.PAGOS_N8N_URL,{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
      headers:{'Content-Type':'application/json','Authorization':'Bearer '+env.PAGOS_N8N_TOKEN,'Idempotency-Key':job.sesion},
      body:JSON.stringify({pedido_id:job.pedido,session_id:job.sesion,total_centimos:job.centimos,moneda:'eur'})});
    if(!r.ok) throw Error();
  }));
  for(const r of rows) tareas.push(procesar(r.panel+':'+createHash('sha256').update(r.endpoint).digest('hex'),async()=>{
    const sub=typeof r.subscription==='string'?JSON.parse(r.subscription):r.subscription;
    try {
      await transporte().sendNotification(sub,JSON.stringify({title:'Nuevo pedido · '+(r.panel==='barra'?'Barra':'Cocina'),
        body:'Pago confirmado. Abre el panel para ver el pedido.',url:'/admin/'+r.panel,tag:'pago-'+job.pedido+'-'+r.panel}),
        {vapidDetails:{subject:env.VAPID_SUBJECT,publicKey:env.VAPID_PUBLIC_KEY,privateKey:env.VAPID_PRIVATE_KEY},TTL:90,urgency:'high',timeout:4500});
    } catch(e:any) {
      if(![404,410].includes(e.statusCode)) throw e;
      await db.query('DELETE FROM public.cocina_push_subscriptions WHERE endpoint=$1',[r.endpoint]);
      throw e;
    }
  }));
  const resultados=await Promise.allSettled(tareas);
  const completo=resultados.every(x=>x.status==='fulfilled') && (!vigente || ['barra','cocina'].every(panel=>rows.some((r:any)=>r.panel===panel)));
  await db.query(`UPDATE ${tabla} SET terminado=$2,siguiente=now()+least(intentos*15,300)*interval '1 second' WHERE sesion=$1`,[job.sesion,completo]);
  if(!completo) throw Error('Avisos pendientes');
}
