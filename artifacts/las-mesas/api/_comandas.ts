import { cobrarDesdeBarra, JornadaError } from './_jornada-diaria.js';
import { avisarComanda, avisarRecogida, probarAvisoPanel, validarSuscripcionCamarero, type EstacionComanda } from './_aviso-comanda.js';
import { origenDelMismoSitio, rolDeUsuario, sesionTemporalmenteNoVerificable, usuarioDeSolicitud } from './_admin-auth.js';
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
type Linea = { id: string; cantidad: number; optionIds: string[]; nota: string };
const claveLinea = (l: Linea) => JSON.stringify([l.id,l.optionIds,l.nota]);
export function lineasValidas(v: unknown) {
  if (!Array.isArray(v) || !v.length || v.length > 35) return null;
  const items = new Map<string, Linea>();
  const cantidades = new Map<string,number>();
  for (const row of v) {
    const id = typeof row?.id === 'string' ? row.id.trim() : '';
    const n = row?.cantidad;
    const ids = row?.optionIds ?? [];
    const nota = row?.nota ?? '';
    if (!/^[\w-]{1,60}$/.test(id) || !Number.isInteger(n) || n < 1 || n > 20 ||
        !Array.isArray(ids) || ids.length > 35 || ids.some(o => typeof o !== 'string' || !/^\d{1,15}$/.test(o)) ||
        new Set(ids).size !== ids.length || typeof nota !== 'string' || nota.length > 140) return null;
    const l: Linea = {id,cantidad:n,optionIds:[...ids].sort(),nota:nota.trim()};
    const k=claveLinea(l), total=(cantidades.get(id)??0)+n;
    if(items.has(k)||total>20)return null;
    cantidades.set(id,total);items.set(k,l);
  }
  return items;
}

async function opcionesCatalogo(pool: any, rows: any[]) {
  const idsGrupo = [...new Set(rows.flatMap(r => Array.isArray(r.grupos) ? r.grupos.map(String) : []))];
  if (!idsGrupo.length) return new Map<string, any>();
  const datos = await pool.query(`
    select g.id::text as grupo,g.name as grupo_nombre,g.type,g.required,g.min_choices,g.max_choices,
           o.id::text as opcion,o.name as opcion_nombre,o.extra_price,o.available
    from public.option_groups g left join public.product_options o on o.group_id=g.id
    where g.id::text=any($1::text[]) order by g.id,o.id
  `,[idsGrupo]);
  const grupos=new Map<string,any>();
  for(const d of datos.rows) {
    if(!grupos.has(d.grupo)) grupos.set(d.grupo,{id:d.grupo,name:d.grupo_nombre,type:d.type,required:d.required,min:Number(d.min_choices),max:Number(d.max_choices),options:[]});
    if(d.opcion) grupos.get(d.grupo).options.push({id:d.opcion,name:d.opcion_nombre,extraPrice:Number(d.extra_price),available:d.available===true});
  }
  return grupos;
}
async function permitirParaLlevar(pool:any): Promise<boolean>{
  const r=await pool.query("select not attnotnull as disponible from pg_attribute where attrelid=to_regclass('public.camarero_comandas') and attname='mesa' and not attisdropped");
  return r.rows[0]?.disponible===true;
}
const gruposProducto = (p:any, grupos:Map<string,any>) =>
  (Array.isArray(p.grupos)?p.grupos:[]).map((id:unknown)=>grupos.get(String(id))).filter(Boolean);

export async function insertarComanda(pool: any, device: string, id: string, mesa: number|null, items: Map<string,Linea>) {
  const previo = await pool.query('select device_id, mesa, lineas from public.camarero_comandas where id=$1', [id]);
  const coincide = (r: any) => r?.device_id === device && (r.mesa===null?null:Number(r.mesa)) === mesa && Array.isArray(r.lineas)
    && r.lineas.length === items.size && new Set(r.lineas.map((l:any)=>claveLinea({id:l.id,cantidad:l.cantidad,optionIds:l.optionIds??[],nota:l.nota??''}))).size===items.size
    && r.lineas.every((l: any) => items.get(claveLinea({id:l.id,cantidad:l.cantidad,optionIds:l.optionIds??[],nota:l.nota??''}))?.cantidad===l.cantidad);
  if (previo.rows.length) return coincide(previo.rows[0]) ? 'ok' : 'conflicto';
  const ids=[...new Set([...items.values()].map(l=>l.id))];
  const r = await pool.query(
    `select p.id::text as id,p.name,p.price,p.category_id,to_jsonb(p)->'option_group_ids' as grupos
     from public.products p where p.id::text=any($1::text[]) and p.is_available is distinct from false`,
    [ids],
  );
  if (r.rows.length !== ids.length) return 'agotado';
  const catalogo = new Map<string,any>(r.rows.map((p:any)=>[String(p.id),p]));
  const grupos = await opcionesCatalogo(pool,r.rows);
  const lines = [];
  for(const l of items.values()) {
    const p=catalogo.get(l.id);
    const precioBase=Math.round(Number(p.price)*100);
    if(!Number.isSafeInteger(precioBase)||precioBase<1||precioBase>10000000) return 'agotado';
    const disponibles=gruposProducto(p,grupos);
    const seleccion=[];
    for(const g of disponibles){
      const activas=g.options.filter((o:any)=>o.available);
      // Igual que la carta: los grupos sin opciones activas no aparecen.
      if(!activas.length)continue;
      const elegidas = activas.filter((o:any)=>l.optionIds.includes(o.id));
      if(elegidas.length>g.max || (g.required&&elegidas.length<Math.max(1,g.min))) return 'opciones';
      for(const o of elegidas){
        const extraCent=Math.round(o.extraPrice*100);
        if(!Number.isSafeInteger(extraCent)||extraCent<0||extraCent>10000000)return 'opciones';
        seleccion.push({id:o.id,nombre:o.name,extraCent});
      }
    }
    if(seleccion.length!==l.optionIds.length)return 'opciones';
    const precioCent=precioBase+seleccion.reduce((s,o)=>s+o.extraCent,0);
    if(precioCent>10000000)return 'opciones';
    lines.push({id:l.id,nombre:String(p.name),precioCent,cantidad:l.cantidad,estacion:estacion(p.category_id,String(p.name)),
      ...(l.optionIds.length?{optionIds:l.optionIds,opciones:seleccion}:{}),...(l.nota?{nota:l.nota}:{})});
  }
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
    const gestionCocina = panel === 'cocina' && req.query?.gestion === '1';
    if(panel==='admin'||gestionCocina){
      const u=await deps.usuario(req,res);
      if(!u&&sesionTemporalmenteNoVerificable(req))return send(503,{error:'No se pudo comprobar la sesión. Inténtalo de nuevo.'});
      if(rolDeUsuario(u)!=='admin')return send(u?403:401,{error:'Acceso exclusivo de Administración.'});
      if(gestionCocina&&method==='POST'&&process.env.VERCEL_ENV==='preview')return send(403,{error:'En la vista de prueba no se cambian comandas reales.'});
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
        const r=await pool.query(`select p.id::text as id,p.name,p.price,p.category_id,to_jsonb(p)->'option_group_ids' as grupos
          from public.products p where p.is_available is distinct from false and p.price > 0 order by p.category_id nulls last,p.name`);
        const grupos=await opcionesCatalogo(pool,r.rows);
        return send(200,{paraLlevarDisponible:process.env.VERCEL_ENV!=='preview'&&await permitirParaLlevar(pool),catalogo:r.rows.map((x:any)=>({id:x.id,nombre:x.name,categoriaId:x.category_id,precioCent:Math.round(Number(x.price)*100),estacion:estacion(x.category_id,x.name),optionGroups:gruposProducto(x,grupos)}))});
      }
      const col=panel==='cocina'?'cocina_listo':panel==='barra'?'barra_listo':null;
      const filtroEstacion = panel==='barra'?'and (barra_listo is not null or (barra_listo is null and cocina_listo is true))':col?'and '+col+' is not null':'';
      const r=await pool.query(`select id,mesa,lineas,total_cent,cocina_listo,barra_listo,servida_en,creada_en from public.camarero_comandas
        where (creada_en >= (((now() at time zone 'Atlantic/Canary'-interval '5 hours')::date + time '05:00') at time zone 'Atlantic/Canary')
          or (servida_en is null and creada_en >= now() - interval '16 hours'))
        and (to_jsonb(camarero_comandas)->>'cancelada_en') is null
        ${panel==='camarero'?'and device_id=$1':''}
        ${filtroEstacion} order by creada_en desc limit 500`, panel==='camarero'?[device]:[]);
      let cobros:Set<string>|null=null;
      let avisosCobro:{id:string;mesa:number|null;intervalo:number}[]=[];
      if(panel!=='admin'||r.rows.length){
        try {
          const schema=await pool.query("select to_regclass('public.jornada_cobros') as tabla");
          if(schema.rows[0]?.tabla){
            const registrados=await pool.query("select referencia from public.jornada_cobros where origen='camarero' and referencia=any($1::text[])",[r.rows.map((row:any)=>String(row.id))]);
            cobros=new Set(registrados.rows.map((row:any)=>String(row.referencia)));
            if(panel!=='admin'){
              const pendientes=await pool.query(`select id::text,mesa,floor(extract(epoch from (now()-servida_en))/300)::int as intervalo
                from public.camarero_comandas m
                where m.cancelada_en is null and m.servida_en between now()-interval '16 hours' and now()-interval '5 minutes'
                  and not exists(select 1 from public.jornada_cobros c where c.origen='camarero' and c.referencia=m.id::text)
                  ${panel==='camarero'?'and m.device_id=$1':''}
                order by m.servida_en desc limit 100`,panel==='camarero'?[device]:[]);
              avisosCobro=pendientes.rows;
            }
          }
        } catch { console.warn('[comandas] estado de cobro no disponible'); }
      }
      return send(200,{avisosCobro,comandas:r.rows.map((row:any)=>({
        ...row,
        cobrada:cobros?.has(String(row.id)),
        lista_para_entrega:row.barra_listo!==false&&row.cocina_listo!==false,
        lineas:col ? row.lineas.filter((x:any)=>x.estacion===panel).map(({nombre,cantidad,opciones,nota}:any)=>({nombre,cantidad,...(Array.isArray(opciones)&&opciones.length?{opciones:opciones.map((o:any)=>({nombre:o.nombre}))}:{}),...(nota?{nota}:{})})) : row.lineas,
        // La cola sigue separada por estación. Solo Barra recibe un documento completo al finalizar.
        solo_ticket:panel==='barra'&&row.barra_listo===null,
        ticket_barra:panel==='barra'&&row.barra_listo!==false&&row.cocina_listo!==false ? {
          totalCent:row.total_cent,
          lineas:row.lineas.map((x:any)=>({nombre:x.nombre,cantidad:x.cantidad,precioCent:x.precioCent,
            opciones:Array.isArray(x.opciones)?x.opciones.map((o:any)=>o.nombre):[],nota:x.nota})),
        } : undefined,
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
    if(b.accion==='confirmar_entrega_cobro'){
      if(panel!=='barra'||!device)return send(403,{error:'Solo un dispositivo autorizado de Barra puede registrar este cobro.'});
      if(process.env.VERCEL_ENV!=='production')return send(403,{error:'Vista de prueba: no se registran cobros reales.'});
      try{
        await cobrarDesdeBarra(pool,b.id,b,'barra:'+device);
        return send(200,{ok:true});
      }catch(e){
        if(e instanceof JornadaError)return send(e.status,{error:e.message});
        if(['55P03','40P01'].includes((e as {code?:string})?.code??''))return send(409,{error:'Caja está actualizándose. Inténtalo en unos segundos.'});
        throw e;
      }
    }
    if(panel==='camarero'&&b.accion==='enviar'){
      const items=lineasValidas(b.lineas);
      const paraLlevar=b.servicio==='para_llevar'&&b.mesa===null;
      if(!items||(!paraLlevar&&(!esMesa(b.mesa)||b.servicio!==undefined)))return send(400,{error:'Comprueba el servicio y los productos.'});
      if(paraLlevar&&process.env.VERCEL_ENV==='preview')return send(403,{error:'En la vista de prueba no se envían comandas reales para llevar.'});
      if(paraLlevar&&!await permitirParaLlevar(pool))return send(409,{error:'Para llevar todavía no está habilitado en la base de datos.'});
      const mesa:number|null=paraLlevar?null:b.mesa;
      const result=await insertarComanda(pool,device!,b.id,mesa,items);
      if (typeof result === 'object') {
        // Notificar solo una vez, después de guardar. Un fallo del proveedor no invalida el pedido.
        try { await deps.avisar?.(pool,{id:b.id,mesa,destinos:result.destinos}); }
        catch { console.warn('[comandas] no se pudo entregar el aviso de la nueva comanda'); }
        return send(200,{ok:true});
      }
      return result==='ok'?send(200,{ok:true}):send(409,{error:result==='agotado'?'Un producto está agotado o cambió. Actualiza la carta antes de enviarlo.':result==='opciones'?'Alguna opción ya no está disponible o falta elegir una obligatoria. Actualiza la carta y revisa ese plato.':'Ese envío ya está registrado con otros datos.'});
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
