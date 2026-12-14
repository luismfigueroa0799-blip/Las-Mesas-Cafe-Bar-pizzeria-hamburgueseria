import { createHash } from 'node:crypto';
import { avisarComanda } from './_aviso-comanda.js';

export const tablaCaja = process.env.VERCEL_ENV === 'production' ? 'public.lm_efectivo' : 'public.lm_efectivo_preview';
let inicio:Promise<void>|undefined;
export function prepararCaja(db:any){
  return inicio ??= db.query(`CREATE TABLE IF NOT EXISTS ${tablaCaja} (
    clave uuid primary key, huella text not null, pedido bigint unique not null,
    mesa smallint not null check(mesa between 1 and 9), creado timestamptz not null default now(),
    cobrado timestamptz, avisado timestamptz, anulado boolean not null default false)`)
    .then(()=>{}).catch((e:unknown)=>{inicio=undefined;throw e;});
}

async function transaccion(db:any,run:(cx:any)=>Promise<any>){
  const cx=await db.connect();
  try {
    await cx.query('BEGIN');
    const result=await run(cx);
    await cx.query('COMMIT');
    return result;
  } catch(e){await cx.query('ROLLBACK');throw e;}
  finally{cx.release();}
}

export async function registrarEfectivo(db:any,d:{clave:string;mesa:number;codigo:string;centimos:number;productos:unknown[];premios:string[]}){
  await prepararCaja(db);
  const huella=createHash('sha256').update(JSON.stringify([d.mesa,d.centimos,d.productos,d.premios])).digest('hex');
  return transaccion(db,async cx=>{
    await cx.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[d.clave]);
    const previo=await cx.query(`select e.huella,p.id_pedido as codigo,p.id from ${tablaCaja} e join public.pedidos p on e.pedido=p.id where clave=$1`,[d.clave]);
    if(previo.rows.length){
      if(previo.rows[0].huella!==huella)throw Error('solicitud modificada');
      return {...previo.rows[0],nuevo:false};
    }
    const {rows:[p]}=await cx.query(`insert into public.pedidos(id_pedido,cliente_nombre,cliente_telefono,direccion,productos,total,tipo_entrega,estado,fecha)
      values($1,$2,'',$5,$3,$4,'mesa','pendiente',now()) returning id,id_pedido as codigo`,
      [d.codigo,'Mesa '+d.mesa,JSON.stringify(d.productos),d.centimos/100,'Mesa '+d.mesa]);
    if(d.premios.length){
      const r=await cx.query('update public.ruleta_vales set redeemed_at=now() where token_hash=any($1::text[]) and redeemed_at is null',[d.premios]);
      if(r.rowCount!==d.premios.length)throw Error('premio ya usado');
    }
    await cx.query(`insert into ${tablaCaja}(clave,huella,pedido,mesa) values($1,$2,$3,$4)`,[d.clave,huella,p.id,d.mesa]);
    return {...p,nuevo:true};
  });
}

export async function cobrarEfectivo(db:any,id:number,centimos:number,actor:string){
  return transaccion(db,async cx=>{
    const {rows:[f]}=await cx.query(`select p.estado,e.cobrado,e.anulado,round(p.total::numeric*100) as importe
      from public.pedidos p join ${tablaCaja} e on e.pedido=p.id where p.id=$1 and p.tipo_entrega='mesa' for update of p,e`,[id]);
    if(!f || f.anulado || Number(f.importe)!==centimos)return false;
    if(f.cobrado)return f.estado==='pagado';
    if(f.estado!=='pendiente')return false;
    const {rows:[j]}=await cx.query("select to_regclass('public.jornada_cobros') as activa");
    if(j.activa){
      const cancelada=await cx.query("select 1 from public.jornada_cancelaciones where origen='pedido' and referencia=$1",[String(id)]);
      if(cancelada.rowCount)return false;
      await cx.query("select public.jornada_tocar(public.fecha_jornada_instante(now()),$1)",[actor]);
      // Registrar primero para que el trigger de pagos no lo clasifique como tarjeta.
      await cx.query(`insert into public.jornada_cobros(origen,referencia,fecha,cobrado_en,metodo,importe_cent,registrado_por)
        values('pedido',$1,public.fecha_jornada_instante(now()),now(),'efectivo',$2,$3)`,[String(id),centimos,actor]);
    }
    await cx.query("update public.pedidos set estado='pagado' where id=$1",[id]);
    await cx.query(`update ${tablaCaja} set cobrado=now() where pedido=$1`,[id]);
    return true;
  });
}

export async function recordar(db:any,id?:number){
  const {rows:[r]}=await db.query(`update ${tablaCaja} e set avisado=now()
    where pedido=(select c.pedido from ${tablaCaja} c join public.pedidos p on p.id=c.pedido
      where c.cobrado is null and not c.anulado and c.avisado is null and p.estado='pendiente'
      and c.creado<=now()-interval '5 minutes' and ($1::bigint is null or c.pedido=$1)
      order by c.creado limit 1 for update of c skip locked)
    and e.cobrado is null and not e.anulado and e.avisado is null returning mesa,pedido`,[id??null]);
  if(r)await avisarComanda(db,{id:String(r.pedido),mesa:r.mesa,destinos:['barra','cocina'],efectivo:'cobrar'});
}

export async function avisosEfectivo(db:any,id:number,mesa:number){
  const programar=async()=>{
    const {send}=await import('@vercel/queue');
    await send('cobros-mesa',{id},{delaySeconds:300,idempotencyKey:'cobro-'+id});
  };
  await Promise.all([
    programar().catch(()=>console.warn('Recordatorio pendiente de sincronización del panel',id)),
    avisarComanda(db,{id:String(id),mesa,destinos:['barra','cocina'],efectivo:'nuevo'}),
  ]);
}
