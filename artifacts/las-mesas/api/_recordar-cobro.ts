import { handleCallback } from '@vercel/queue';
import { conexion } from './_pagos.js';
import { recordar } from './_efectivo.js';
export const procesarCobro = handleCallback(async (mensaje:unknown)=>{
  const id=(mensaje as {id?:number})?.id;
  if(typeof id==='number' && Number.isSafeInteger(id) && id>0) await recordar(conexion(),id);
});
