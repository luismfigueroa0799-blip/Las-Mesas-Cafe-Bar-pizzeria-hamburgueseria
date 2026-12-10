import { avisarComanda, avisarRecogida, probarAvisoPanel, validarSuscripcionCamarero, type EstacionComanda } from './_aviso-comanda.js';
import { origenDelMismoSitio, rolDeUsuario, usuarioDeSolicitud } from './_admin-auth.js';
import { baseCamarero, idDispositivoAutorizado } from './_staff-devices.js';

export const esMesa = (n: unknown): n is number => Number.isInteger(n) && Number(n) >= 1 && Number(n) <= 9;
export const esUuid = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(s);
type Panel = 'camarero' | 'barra' | 'cocina' | 'admin';
export function estacion(categoria: unknown, nombre: string): 'barra' | 'cocina' {
  const cat = Number(categoria);
  if (cat >= 10 && cat <= 14) return 'barra';
  if (cat >= 1 && cat <= 9) return 'cocina';
  const simple = nombre.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return /\b(?:cerveza|botellin|cana|tropical|agua|refresco|pepsi|cola|fanta|sprite|aquarius|zumo|tonica|cafe|infusion|te|vino|licor|whisky|ginebra|ron|vodka|mojito|coctel)\b/i.test(simple) ? 'barra' : 'cocina';
}
export function lineasValidas(v: unknown) {
  if (!Array.isArray(v) || !v.length || v.length > 35) return null;
  const items = new Map<string, number>();
  for (const row of v) {
    const id = typeof row?.id === 'string' ? row.id.trim() : '';
    const n = row?.cantidad;
    if (!/^[\w-]{1,60}$/.test(id) || !Number.isInteger(n) || n < 1 || n > 20 || items.has(id)) return null;
    items.set(id,n);
  }
  return items;
}
export async function insertarComanda(pool: any, device: string, id: string, mesa: number, items: Map<string,number>) {
  const previo = await pool.query('select device_id, mesa, lineas from public.camarero_comandas where id=$1', [id]);
  const coincide = (r: any) => r?.device_id === device && Number(r.mesa) === mesa && Array.isArray(r.lineas)
    && r.lineas.length === items.size && r.lineas.every((linea: any) => items.get(linea.id) === linea.cantidad);
  if (previo.rows.length) return coincide(previo.rows[0]) ? 'ok' : 'conflicto';
  const r = await pool.query(
    'select id::text as id, name, price, category_id from public.products where id::text=any($1::text[]) and is_available is distinct from false',
    [Array.from(items.keys())],
  );
  if (r.rows.length !== items.size) return 'agotado';
  const lines = r.rows.map((x: any) => ({id: String(x.id), nombre:String(x.name), precioCent:Math.round(Number(x.price)*100), cantidad:items.get(String(x.id))!, estacion:estacion(x.category_id,String(x.name))}));
  if (lines.some((x: any) => !Number.isSafeInteger(x.precioCent) || x.precioCent < 1 || x.precioCent > 10000000)) return 'agotado';
  const total = lines.reduce((v: number, x: any) => v + x.precioCent * x.cantidad, 0);
  const c = lines.some((x: any) => x.estacion === 'cocina'), b = lines.some((x: any) => x.estacion === 'barra');
  const agregado = await pool.query(`insert into public.camarero_comandas
    (id,device_id,mesa,lineas,total_cent,cocina_listo,barra_listo) values ($1,$2,$3,$4::jsonb,$5,$6,$7)
    on conflict (id) do nothing returning id`, [id,device,mesa,JSON.stringify(lines),total,c?false:null,b?false:null]);
  if (agregado.rows.length) {
    const destinos: EstacionComanda[] = [];
    if (c) destinos.push('cocina');
    if (b) destinos.push('barra');
    return { destinos };
  }
  const actual = await pool.query('select device_id, mesa, lineas from public.camarero_comandas where id=$1', [id]);
  return coincide(actual.rows[0]) ? 'ok' : 'conflicto';
}
type Dependencias = { usuario: typeof usuarioDeSolicitud; dispositivo: typeof idDispositivoAutorizado; base: typeof baseCamarero; avisar?: typeof avisarComanda; avisarListo?: typeof avisarRecogida };
const operativo: Dependencias = { usuario: usuarioDeSolicitud, dispositivo: idDispositivoAutorizado, base: baseCamarero, avisar: avisarComanda, avisarListo: avisarRecogida };
export async function operarComandas(req: any,res: any,deps: Dependencias = operativo) {
  const send = (status: number, json: unknown) => { res.setHeader('Cache-Control','no-store, max-age=0'); res.status(status).json(json); };
  const method=String(req.method??'GET');
  if (method!=='GET'&&method!=='POST') return send(405,{error:'Método no admitido.'});
  if (method==='POST'&&!origenDelMismoSitio(req)) return send(403,{error:'Origen no autorizado.'});
  const p=req.query?.panel;
  if (p!=='camarero'&&p!=='admin'&&p!=='cocina'&&p!=='barra') return send(400,{error:'Panel no válido.'});
  const panel: Panel=p;
  try {
    let device:string|null=null;
    if(panel==='admin'){
      const u=await deps.usuario(req,res);
      if(rolDeUsuario(u)!=='admin')return send(u?403:401,{error:'Acceso exclusivo de Administración.'});
    }else{
      device=await deps.dispositivo(req,panel);
      if(!device)return send(403,{error:'Este dispositivo no está vinculado a este panel.'});
    }
    const pool=await deps.base();
    if(method==='GET'){
      if(panel==='camarero'&&req.query?.avisos==='1'){
        const {VAPID_PUBLIC_KEY,VAPID_PRIVATE_KEY,VAPID_SUBJECT}=process.env;
        return send(200,{pushPublicKey:VAPID_PUBLIC_KEY&&VAPID_PRIVATE_KEY&&VAPID_SUBJECT?VAPID_PUBLIC_KEY:null});
      }
      if(panel==='camarero'&&req.query?.catalogo==='1'){
        const r=await pool.query(`select id::text as id,name,price,category_id from public.products
          where is_available is distinct from false and price > 0 order by category_id nulls last,name`);
        return send(200,{catalogo:r.rows.map((x:any)=>({id:x.id,nombre:x.name,precioCent:Math.round(Number(x.price)*100),estacion:estacion(x.category_id,x.name)}))});
      }
      const col=panel==='cocina'?'cocina_listo':panel==='barra'?'barra_listo':null;
      const r=await pool.query(`select id,mesa,lineas,total_cent,cocina_listo,barra_listo,servida_en,creada_en from public.camarero_comandas
        where (creada_en >= (((now() at time zone 'Atlantic/Canary'-interval '5 hours')::date + time '05:00') at time zone 'Atlantic/Canary')
          or (servida_en is null and creada_en >= now() - interval '16 hours'))
        and (to_jsonb(camarero_comandas)->>'cancelada_en') is null
        ${panel==='camarero'?'and device_id=$1':''}
        ${col?'and '+col+' is not null':''} order by creada_en desc limit 500`, panel==='camarero'?[device]:[]);
      return send(200,{comandas:r.rows.map((row:any)=>({
        ...row,
        lineas:col ? row.lineas.filter((x:any)=>x.estacion===panel).map(({nombre,cantidad}:any)=>({nombre,cantidad})) : row.lineas,
        total_cent:col?undefined:row.total_cent,
        barra_listo:panel==='cocina'?undefined:row.barra_listo,
        cocina_listo:panel==='barra'?undefined:row.cocina_listo,
      }))});
    }
    let b=req.body;
    if(typeof b==='string'){try{b=JSON.parse(b);}catch{return send(400,{error:'Formato no válido.'});}}
    if(panel==='camarero'&&b?.accion==='probar_push'){
      return send(200,{estado:await probarAvisoPanel(pool,b.suscripcion,panel,device!,undefined,undefined,6000)});
    }
    if(panel==='camarero'&&b?.accion==='activar_avisos'){
      const sub=validarSuscripcionCamarero(b.suscripcion);
      if(!sub)return send(400,{error:'No se pudo validar la suscripción de este navegador.'});
      const cx=await pool.connect();
      try{
        await cx.query('begin');
        // Serialize subscription changes; never reassign another active device's endpoint.
        await cx.query('select pg_advisory_xact_lock(36712092)');
        const ocupado=await cx.query(`select 1 from public.camarero_push_subscriptions s
          join public.camarero_devices d on d.device_id=s.device_id
          where s.endpoint=$1 and s.device_id<>$2 and d.revoked_at is null`,[sub.endpoint,device]);
        if(ocupado.rows.length){
          await cx.query('rollback');
          return send(409,{error:'Este navegador ya tiene avisos de otro dispositivo de Camarero.'});
        }
        await cx.query('delete from public.camarero_push_subscriptions where endpoint=$1 or device_id=$2',[sub.endpoint,device]);
        await cx.query('insert into public.camarero_push_subscriptions(endpoint,device_id,subscription) values($1,$2,$3::jsonb)',
          [sub.endpoint,device,JSON.stringify(sub)]);
        await cx.query('commit');
        return send(200,{ok:true});
      }catch(e){await cx.query('rollback');throw e;}
      finally{cx.release();}
    }
    if(!esUuid(b?.id))return send(400,{error:'Código de comanda no válido.'});
    if(panel==='camarero'&&b.accion==='enviar'){
      const items=lineasValidas(b.lineas);
      if(!esMesa(b.mesa)||!items)return send(400,{error:'Comprueba la mesa y los productos.'});
      const result=await insertarComanda(pool,device!,b.id,b.mesa,items);
      if (typeof result === 'object') {
        // Notificar solo una vez, después de guardar. Un fallo del proveedor no invalida el pedido.
        try { await deps.avisar?.(pool,{id:b.id,mesa:b.mesa,destinos:result.destinos}); }
        catch { console.warn('[comandas] no se pudo entregar el aviso de la nueva comanda'); }
        return send(200,{ok:true});
      }
      return result==='ok'?send(200,{ok:true}):send(409,{error:result==='agotado'?'Un producto está agotado o cambió. Actualiza la carta antes de enviarlo.':'Ese envío ya está registrado con otros datos.'});
    }
    if(panel==='camarero'&&b.accion==='servir'){
      const r=await pool.query(`update public.camarero_comandas set servida_en=coalesce(servida_en,now())
        where id=$1 and device_id=$2 and cocina_listo is distinct from false and barra_listo is distinct from false
        and (to_jsonb(camarero_comandas)->>'cancelada_en') is null returning id`,[b.id,device]);
      return r.rows.length?send(200,{ok:true}):send(409,{error:'La comanda no está lista o no pertenece a este dispositivo.'});
    }
    if((panel==='barra'||panel==='cocina')&&b.accion==='listo'){
      const col=panel==='barra'?'barra_listo':'cocina_listo';
      const r=await pool.query(`update public.camarero_comandas set ${col}=true where id=$1 and ${col}=false
        and (to_jsonb(camarero_comandas)->>'cancelada_en') is null returning id,mesa,device_id`,[b.id]);
      if(r.rows.length){
        try{await deps.avisarListo?.(pool,{...r.rows[0],estacion:panel});}
        catch{console.warn('[comandas] no se pudo enviar el aviso de recogida:',panel);}
        return send(200,{ok:true});
      }
      const lista=await pool.query(`select 1 from public.camarero_comandas where id=$1 and ${col}=true and (to_jsonb(camarero_comandas)->>'cancelada_en') is null`,[b.id]);
      return lista.rows.length?send(200,{ok:true}):send(404,{error:'No hay productos de esta comanda en tu panel.'});
    }
    return send(403,{error:'Este panel no puede realizar esa acción.'});
  }catch(error){console.error('[comandas] operación fallida:',(error as {code?:string})?.code??'desconocido');return send(503,{error:'No se pudieron cargar o guardar las comandas. Inténtalo de nuevo.'});}
}
