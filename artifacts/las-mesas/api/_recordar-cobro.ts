import { handleCallback } from '@vercel/queue';
import { conexion } from './_pagos.js';
import { recordar } from './_efectivo.js';
export const procesarCobro = handleCallback(async (mensaje:unknown)=>{
  const aviso=mensaje as {tipo?:string;codigo?:string};
  if (aviso?.tipo==='reserva' && typeof aviso.codigo==='string' && /^RES-[A-F0-9]{12}$/.test(aviso.codigo)) {
    const {reintentar}=await import('./_avisos-reserva.js');
    await reintentar(conexion(),aviso.codigo);
    return;
  }
  const id=(mensaje as {id?:number})?.id;
  if(typeof id==='number' && Number.isSafeInteger(id) && id>0) await recordar(conexion(),id);
});
