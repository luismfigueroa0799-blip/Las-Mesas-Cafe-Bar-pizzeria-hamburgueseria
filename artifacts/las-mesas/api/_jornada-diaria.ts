import {tablaCaja} from './_efectivo.js';
import { SQL_JORNADA } from './_jornada-migracion.js';
type DB = {query:(sql:string,args?:any[])=>Promise<{rows:any[]}>};
type Pool = DB & {connect:()=>Promise<DB & {release:()=>void}>};
type Respuesta = (body:unknown,status?:number)=>void;
export class JornadaError extends Error{
  constructor(message:string,readonly status:number){super(message);}
}
const fechaValida=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const pedidoId=(v:unknown)=>/^\d{1,15}$/.test(String(v??''));
const comandaId=(v:unknown)=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(String(v??''));
const pagoValido=(estado:unknown)=>['pagado','paid'].includes(String(estado??'').trim().toLowerCase());
const terminal=(estado:unknown)=>['servido','entregado'].includes(String(estado??''));
const noCobrable=(estado:unknown)=>['cancelado','cancelada','caducado','expirado','expired','canceled','cancelled','fallido','failed'].includes(String(estado??'').trim().toLowerCase());
const limite=`with intervalo as (
 select ($1::date+time '05:00') at time zone 'Atlantic/Canary' as desde,
 (($1::date+1)+time '05:00') at time zone 'Atlantic/Canary' as hasta
)`;
const operarFila=(f:any)=>({...f,total_cent:Number(f.total_cent??0),cobrado:Boolean(f.cobrado)});
export async function leerJornada(db:DB,fecha:string){
  const hayCaja=Boolean((await db.query("select to_regclass($1) as tabla",[tablaCaja])).rows[0]?.tabla);
  const [dia,web,mesa,cobros,facturas,ultimos]=await Promise.all([
    db.query('select fecha::text,abierta_en,abierta_por,estado,cerrada_en from public.jornadas_local where fecha=$1',[fecha]),
    db.query(limite+` select p.id::text as id,p.id_pedido as codigo,coalesce(e.mesa::text,to_jsonb(p)->>'mesa',to_jsonb(p)->>'mesa_id') as mesa,
      (e.pedido is not null) as efectivo,
      p.fecha,p.tipo_entrega,p.estado,p.estado_cocina,round(p.total::numeric*100)::bigint as total_cent,jc.motivo,
      (c.referencia is not null) as cobrado
      from public.pedidos p cross join intervalo i
      left join ${hayCaja?tablaCaja:'(select null::bigint as pedido,null::smallint as mesa where false)'} e on e.pedido=p.id
      left join public.jornada_cancelaciones jc on jc.origen='pedido' and jc.referencia=p.id::text
      left join public.jornada_cobros c on c.origen='pedido' and c.referencia=p.id::text
      where p.fecha>=i.desde and p.fecha<i.hasta order by p.fecha`,[fecha]),
    db.query(limite+` select m.id::text as id,m.mesa,m.creada_en as fecha,m.servida_en,m.cancelada_en,m.total_cent, jc.motivo,
       ((m.cocina_listo is true or m.barra_listo is true) and m.cocina_listo is distinct from false and m.barra_listo is distinct from false) as lista_para_servir,
      (c.referencia is not null) as cobrado
      from public.camarero_comandas m cross join intervalo i
      left join public.jornada_cancelaciones jc on jc.origen='camarero' and jc.referencia=m.id::text
      left join public.jornada_cobros c on c.origen='camarero' and c.referencia=m.id::text
      where m.creada_en>=i.desde and m.creada_en<i.hasta order by m.creada_en`,[fecha]),
    db.query(`select c.origen,c.referencia,c.cobrado_en,c.metodo,c.importe_cent,f.numero as factura
      from public.jornada_cobros c left join public.jornada_facturas f
      on (f.origen,f.referencia)=(c.origen,c.referencia) where c.fecha=$1 order by c.cobrado_en`,[fecha]),
    db.query('select numero,origen,referencia,registrada_en,importe_cent from public.jornada_facturas where fecha=$1 order by registrada_en',[fecha]),
    db.query('select fecha::text,estado from public.jornadas_local order by fecha desc limit 45'),
  ]);
  const pedidos=web.rows.map(operarFila), comandas=mesa.rows.map(operarFila);
  const bloqueos:{origen:string;id:string;detalle:string}[]=[];
  for(const p of pedidos){
    const ref=p.efectivo?'Mesa '+p.mesa+' ('+p.codigo+')':p.codigo||p.id;
    if(pagoValido(p.estado)){
      if(!p.cobrado)bloqueos.push({origen:'pedido',id:p.id,detalle:`Pedido ${ref}: pagado en el sistema, pero sin fecha de cobro registrada.`});
      if(!terminal(p.estado_cocina))bloqueos.push({origen:'pedido',id:p.id,detalle:`Pedido ${ref}: falta terminar o entregar.`});
    }else if(!noCobrable(p.estado)&&!p.motivo){
      bloqueos.push({origen:'pedido',id:p.id,detalle:p.efectivo?`${ref}: falta cobrar en efectivo en barra.`:`Pedido ${ref}: confirmar si se cobró o si no se realizó.`});
    }
  }
  for(const m of comandas){
    if(m.cancelada_en)continue;
    if(!m.servida_en)bloqueos.push({origen:'camarero',id:m.id,detalle:`${m.mesa===null?'Para llevar':`Mesa ${m.mesa}`}: ${m.lista_para_servir?"lista; falta confirmar que se sirvió.":"todavía no está lista en Barra o Cocina."}`});
    if(!m.cobrado)bloqueos.push({origen:'camarero',id:m.id,detalle:`${m.mesa===null?'Para llevar':`Mesa ${m.mesa}`}: falta registrar el cobro.`});
  }
  const C=cobros.rows.map(r=>({...r,importe_cent:Number(r.importe_cent)}));
  const F=facturas.rows.map(r=>({...r,importe_cent:Number(r.importe_cent)}));
  const total=(a:any[])=>a.reduce((s,x)=>s+x.importe_cent,0);
  return {fecha,dia:dia.rows[0]??null,comandas,pedidos,cobros:C,facturas:F,historial:ultimos.rows,bloqueos,resumen:{
    comandas:comandas.length+pedidos.length,cobrado:total(C),facturado:total(F),
    pendienteEfectivo:pedidos.filter(p=>p.efectivo&&!p.cobrado&&!p.motivo&&p.estado==='pendiente').reduce((s,p)=>s+p.total_cent,0),
    efectivo:total(C.filter(x=>x.metodo==='efectivo')),
    terminal:total(C.filter(x=>x.metodo==='terminal')),
    online:total(C.filter(x=>x.metodo==='credito_web')),sinFactura:C.filter(x=>!x.factura).length,
  }};
}
export async function modificarJornada(pool:Pool,fecha:string,b:any,actor:string,hoy:string){
  const cx=await pool.connect();
  try{
    await cx.query('begin');
    await cx.query("set local lock_timeout='2s'");
    // Take source locks before the day row, as inserts and updates also lock the day via triggers.
    await cx.query('lock table public.pedidos, public.camarero_comandas in share row exclusive mode');
    const ins=async(dia:string)=>cx.query(
      'insert into public.jornadas_local(fecha,abierta_por) values($1,$2) on conflict(fecha) do nothing',[dia,actor]);
    const tocar=async(dia:string)=>cx.query('select public.jornada_tocar($1,$2)',[dia,actor]);
    const accion=b?.accion;
    if(accion==='abrir'){
      if(fecha!==hoy)throw new JornadaError('Solo puedes abrir manualmente la jornada actual.',409);
      const anterior=await cx.query('select estado from public.jornadas_local where fecha=$1',[fecha]);
      if(anterior.rows[0]?.estado==='cerrada')throw new JornadaError('La jornada ya está cerrada.',409);
      await ins(fecha);
    }else if(accion==='cerrar'){
      await ins(fecha);
      const vista=await leerJornada(cx,fecha);
      if(vista.dia.estado==='cerrada')throw new JornadaError('La jornada ya está cerrada.',409);
      if(vista.bloqueos.length)throw new JornadaError(`No se puede cerrar: quedan ${vista.bloqueos.length} puntos pendientes.`,409);
      await cx.query(`insert into public.jornada_cierres(fecha,revision,cerrado_por,resumen)
        select $1,coalesce(max(revision),0)+1,$2,$3::jsonb from public.jornada_cierres where fecha=$1`,
       [fecha,actor,JSON.stringify({...vista.resumen,pedidos:vista.pedidos.map(p=>p.id),comandas:vista.comandas.map(m=>m.id),
         cobros:vista.cobros.map(c=>[c.origen,c.referencia,c.importe_cent]),facturas:vista.facturas.map(f=>[f.numero,f.importe_cent])})]);
      await cx.query("update public.jornadas_local set estado='cerrada',cerrada_en=now() where fecha=$1",[fecha]);
    }else if(accion==='servir_comanda'){
      const id=String(b?.id??'');
      if(!comandaId(id)||b?.confirmado!==true)throw new JornadaError('Confirma que ya se sirvió esta comanda.',400);
      const dia=await cx.query('select estado from public.jornadas_local where fecha=$1',[fecha]);
      if(dia.rows[0]?.estado==='cerrada')throw new JornadaError('La jornada está cerrada.',409);
      const r=await cx.query(`update public.camarero_comandas set servida_en=now()
        where id=$1 and public.fecha_jornada_instante(creada_en)=$2
          and servida_en is null and cancelada_en is null
          and (cocina_listo is true or barra_listo is true)
          and cocina_listo is distinct from false and barra_listo is distinct from false
        returning id`,[id,fecha]);
      if(!r.rows.length)throw new JornadaError('La comanda no está lista, ya se resolvió o pertenece a otra jornada. Actualiza la lista.',409);
    }else if(accion==='cobrar_comanda'||accion==='cancelar'){
      const origen=accion==='cobrar_comanda'?'camarero':b?.origen;
      const id=String(b?.id??'');
      if(!((origen==='camarero'&&comandaId(id))||(origen==='pedido'&&pedidoId(id))))throw new JornadaError('Referencia no válida.',400);
      const source=await cx.query(origen==='camarero'
        ?'select servida_en,cancelada_en,total_cent,public.fecha_jornada_instante(creada_en)::text as dia from public.camarero_comandas where id=$1'
        :'select estado,public.fecha_jornada_instante(fecha)::text as dia from public.pedidos where id=$1',[id]);
      const row=source.rows[0];
      if(!row||row.dia!==fecha)throw new JornadaError('El movimiento no pertenece a esta jornada.',404);
      const dia=await cx.query('select estado from public.jornadas_local where fecha=$1',[fecha]);
      if(dia.rows[0]?.estado==='cerrada')throw new JornadaError('La jornada está cerrada.',409);
      const pago=await cx.query('select referencia from public.jornada_cobros where origen=$1 and referencia=$2',[origen,id]);
      if(pago.rows.length)throw new JornadaError('Ya hay un cobro registrado para este movimiento.',409);
      if(accion==='cobrar_comanda'){
        if(!row.servida_en||row.cancelada_en)throw new JornadaError('Solo se puede registrar un cobro de una comanda servida y no cancelada.',409);
        const metodo=b?.metodo;
        if(!['efectivo','terminal'].includes(metodo)||b?.confirmado!==true)throw new JornadaError('Confirma que el importe completo ya se recibió.',400);
        await tocar(hoy);
        await cx.query(`insert into public.jornada_cobros(origen,referencia,fecha,cobrado_en,metodo,importe_cent,registrado_por)
          values('camarero',$1,$2,now(),$3,$4,$5)`,[id,hoy,metodo,row.total_cent,actor]);
      }else{
        const motivo=String(b?.motivo??'').trim();
        if(motivo.length<5||motivo.length>240||b?.confirmado!==true)throw new JornadaError('Indica el motivo y confirma que no fue cobrado.',400);
        if(origen==='pedido'&&pagoValido(row.estado))throw new JornadaError('No puedes registrar una cancelación sobre un pedido ya pagado.',409);
        if(origen==='camarero'&&(row.servida_en||row.cancelada_en))throw new JornadaError('La comanda ya se sirvió o ya fue cancelada.',409);
        await ins(fecha);
        await cx.query(`insert into public.jornada_cancelaciones(origen,referencia,fecha,motivo,registrada_por)
          values($1,$2,$3,$4,$5)`,[origen,id,fecha,motivo,actor]);
        if(origen==='pedido' && (await cx.query('select to_regclass($1) as tabla',[tablaCaja])).rows[0]?.tabla)
          await cx.query(`update ${tablaCaja} set anulado=true where pedido=$1 and cobrado is null`,[id]);
        if(origen==='camarero')await cx.query('update public.camarero_comandas set cancelada_en=now() where id=$1',[id]);
      }
    }else if(accion==='factura'){
      const origen=b?.origen,id=String(b?.id??''),numero=String(b?.numero??'').trim();
      if(!['pedido','camarero'].includes(origen)||!numero||numero.length>80||!Number.isSafeInteger(b?.importeCent)||b.importeCent<0)
        throw new JornadaError('Revisa el número y el importe de la factura ya emitida.',400);
      const r=await cx.query('select importe_cent,fecha::text from public.jornada_cobros where origen=$1 and referencia=$2',[origen,id]);
      if(!r.rows.length||r.rows[0].fecha!==fecha)throw new JornadaError('No hay un cobro enlazable en esa jornada.',404);
      await tocar(hoy);
      if(fecha!==hoy)await tocar(fecha);
      await cx.query(`insert into public.jornada_facturas(numero,origen,referencia,fecha,importe_cent,registrada_por) values($1,$2,$3,$4,$5,$6)`,
        [numero,origen,id,hoy,b.importeCent,actor]);
    }else throw new JornadaError('Acción no permitida.',400);
    await cx.query('commit');
  }catch(e){try{await cx.query('rollback');}catch{/* connection failed */}throw e;}
  finally{cx.release();}
}

export async function cobrarDesdeBarra(pool:Pool,id:string,input:{metodo?:unknown;confirmado?:unknown},actor:string){
  const metodo=input?.metodo;
  if(!comandaId(id)||input?.confirmado!==true||(metodo!=='efectivo'&&metodo!=='terminal'))
    throw new JornadaError('Confirma que entregaste la comanda y recibiste el importe completo.',400);
  const cx=await pool.connect();
  try{
    await cx.query('begin');
    await cx.query("set local lock_timeout='2s'");
    await cx.query('lock table public.camarero_comandas in share row exclusive mode');
    const r=await cx.query(`select m.servida_en,m.cancelada_en,m.total_cent,m.cocina_listo,m.barra_listo,
      public.fecha_jornada_instante(m.creada_en)::text as dia, public.fecha_jornada_instante(now())::text as hoy,
      (c.referencia is not null) as cobrada, j.estado as jornada
      from public.camarero_comandas m
      left join public.jornada_cobros c on c.origen='camarero' and c.referencia=m.id::text
      left join public.jornadas_local j on j.fecha=public.fecha_jornada_instante(m.creada_en)
      where m.id=$1`,[id]);
    const fila=r.rows[0];
    if(!fila||fila.cancelada_en)throw new JornadaError('Esta comanda no está disponible.',404);
    if(fila.cobrada){await cx.query('commit');return;}
    if(fila.dia!==fila.hoy||fila.jornada==='cerrada')throw new JornadaError('Revisa esta comanda de una jornada anterior o cerrada desde Caja.',409);
    if(fila.cocina_listo===false||fila.barra_listo===false||(fila.cocina_listo!==true&&fila.barra_listo!==true))
      throw new JornadaError('Todavía faltan productos por preparar.',409);
    const total=Number(fila.total_cent);
    if(!Number.isSafeInteger(total)||total<0)throw new JornadaError('No se pudo comprobar el importe guardado.',409);
    if(!fila.servida_en)await cx.query('update public.camarero_comandas set servida_en=now() where id=$1',[id]);
    await cx.query('select public.jornada_tocar($1,$2)',[fila.hoy,actor]);
    await cx.query(`insert into public.jornada_cobros(origen,referencia,fecha,cobrado_en,metodo,importe_cent,registrado_por)
      values('camarero',$1,$2,now(),$3,$4,$5) on conflict(origen,referencia) do nothing`,[id,fila.hoy,metodo,total,actor]);
    await cx.query('commit');
  }catch(e){try{await cx.query('rollback');}catch{/* connection failed */}throw e;}
  finally{cx.release();}
}

export async function leerHistorial(db:DB,q:any){
  const vista=q?.historial;
  if(vista!=='facturas'&&vista!=='pedidos'&&vista!=='cobros')throw new JornadaError('Vista no válida.',400);
  const desde=q?.desde||null, hasta=q?.hasta||null;
  if((desde!==null&&!fechaValida(desde))||(hasta!==null&&!fechaValida(hasta))||(desde&&hasta&&desde>hasta))
    throw new JornadaError('Revisa el intervalo de fechas.',400);
  const pagina=Number(q?.pagina??1);
  if(!Number.isSafeInteger(pagina)||pagina<1||pagina>10000)throw new JornadaError('Página no válida.',400);
  const fechaDesde="(($1::date + time '05:00') at time zone 'Atlantic/Canary')";
  const fechaHasta="((($2::date + 1) + time '05:00') at time zone 'Atlantic/Canary')";
  const enJornada=(campo:string)=>`($1::date is null or ${campo} >= $1::date) and ($2::date is null or ${campo} <= $2::date)`;
  const enInstante=(campo:string)=>`($1::date is null or ${campo} >= ${fechaDesde}) and ($2::date is null or ${campo} < ${fechaHasta})`;
  const codigos=`left join public.pedidos p on p.id::text = x.referencia and x.origen='pedido'
     left join public.camarero_comandas m on m.id::text = x.referencia and x.origen='camarero'`;
  const codigo=`coalesce(nullif(p.id_pedido,''),case when m.id is not null then coalesce('Mesa '||m.mesa::text,'Para llevar') end,x.referencia)`;
  let sql:string;
  if(vista==='facturas'||vista==='cobros'){
    const hechos=vista==='facturas';
    sql=`select x.origen,x.referencia,${codigo} as codigo,x.fecha::text as jornada,
      ${hechos?'x.registrada_en':'x.cobrado_en'} as instante,x.importe_cent,
      ${hechos?'x.numero':'f.numero'} as factura,${hechos?'c.metodo':'x.metodo'} as metodo
      from public.${hechos?'jornada_facturas':'jornada_cobros'} x ${codigos}
      left join public.${hechos?'jornada_cobros c':'jornada_facturas f'} on
      ${hechos?'(c.origen,c.referencia)':'(f.origen,f.referencia)'}=(x.origen,x.referencia)
      where ${enJornada('x.fecha')} order by x.fecha desc,instante desc,x.origen,x.referencia limit $3 offset $4`;
  } else {
    sql=`with movimientos as (
      select 'pedido'::text as origen,p.id::text as referencia,coalesce(nullif(p.id_pedido,''),p.id::text) as codigo,
        p.fecha as instante,round(p.total::numeric*100)::bigint as importe_cent,p.estado as estado,p.tipo_entrega as tipo
        from public.pedidos p where ${enInstante('p.fecha')}
      union all
      select 'camarero',m.id::text,coalesce('Mesa '||m.mesa::text,'Para llevar'),m.creada_en,m.total_cent,
        case when m.cancelada_en is not null then 'cancelada' when m.servida_en is not null then 'servida' else 'pendiente' end,
        case when m.mesa is null then 'para_llevar' else 'mesa' end from public.camarero_comandas m where ${enInstante('m.creada_en')}
      order by instante desc,origen,referencia limit $3 offset $4
    ) select x.*,public.fecha_jornada_instante(x.instante)::text as jornada,c.metodo,f.numero as factura
      from movimientos x left join public.jornada_cobros c using (origen,referencia)
      left join public.jornada_facturas f using (origen,referencia)
      order by x.instante desc,x.origen,x.referencia`;
  }
  const {rows}=await db.query(sql,[desde,hasta,31,(pagina-1)*30]);
  return {filas:rows.slice(0,30).map(r=>({...r,importe_cent:Number(r.importe_cent??0)})),hayMas:rows.length>30};
}

export async function operarJornadas(pool:Pool,req:any,b:any,actor:string,responder:Respuesta){
  try{
    if(req.query?.historial!==undefined){
      if(req.method!=='GET'){responder({error:'Método no permitido.'},405);return;}
      responder(await leerHistorial(pool,req.query));return;
    }
    if(req.method==='POST'&&b?.accion==='preparar_jornada'){
      const cx=await pool.connect();
      try{
        const listo=await cx.query(`select count(*)=2 as listo from pg_catalog.pg_trigger
          where (tgrelid=to_regclass('public.pedidos') and tgname='jornadas_pedidos_evento')
             or (tgrelid=to_regclass('public.camarero_comandas') and tgname='jornadas_comandas_evento')`);
        if(!listo.rows[0]?.listo)await cx.query(SQL_JORNADA);
      }catch(e){try{await cx.query('rollback');}catch{/* connection failed */}throw e;}
      finally{cx.release();}
    }
    const q=await pool.query('select public.fecha_jornada_instante(now())::text as hoy');
    const hoy=String(q.rows[0].hoy);
    const fecha=req.method==='POST'?(b?.fecha??hoy):(req.query?.fecha??hoy);
    if(!fechaValida(fecha)||fecha>hoy){responder({error:'Fecha no válida.'},400);return;}
    if(req.method==='POST'){
      if(b?.accion!=='preparar_jornada')await modificarJornada(pool,fecha,b,actor,hoy);
    }
    else if(req.method&&req.method!=='GET'){responder({error:'Método no permitido.'},405);return;}
    responder({...await leerJornada(pool,fecha),hoy});
  }catch(e){
    if(e instanceof JornadaError){responder({error:e.message},e.status);return;}
    const code=(e as {code?:string})?.code;
    if(code==='23505'){responder({error:'El registro ya existe; actualiza la jornada.'},409);return;}
    if(code==='55P03'||code==='40P01'){responder({error:'Hay pedidos actualizándose. Vuelve a intentarlo en unos segundos.'},409);return;}
    if(code==='42883'||code==='42P01'||code==='42703'){responder({error:'El cierre diario aún no está preparado en Neon.',preparar:b?.accion!=='preparar_jornada'},503);return;}
    console.warn('[jornada-diaria] operación no disponible:',code??'desconocido');
    responder({error:'No se pudo completar la operación de la jornada.'},503);
  }
}
