import { conexionTLS } from './_neon-tls.js';
import {createHmac,randomBytes} from 'node:crypto';

type Grupo = 'reserva'|'login'|'codigo'|'vincular';
const cuotas = { reserva: [150,4], login:[60,8], codigo:[60,8], vincular:[60,12] };
const ventana = 600;
const temporal = randomBytes(32);
const memoria = new Map<string,number>();
let ultimo = -1;
let pool: any;
let inicializacion: Promise<unknown> | undefined;
async function sumar(clave:string, tramo:number, db?:any): Promise<number> {
  if (db) {
    const r=await db.query(
      `insert into public.lm_cuotas (clave,tramo,total) values ($1,$2,1)
       on conflict (clave) do update set tramo=excluded.tramo,
       total=case when lm_cuotas.tramo=excluded.tramo then lm_cuotas.total+1 else 1 end
       returning total`,[clave,tramo]);
    return Number(r.rows[0].total);
  }
  if (ultimo!==tramo) { memoria.clear(); ultimo=tramo; }
  if (!memoria.has(clave) && memoria.size>=20000) return Infinity;
  const n=(memoria.get(clave)??0)+1;
  memoria.set(clave,n);
  return n;
}
async function almacen(){
  const connectionString=process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connectionString || !process.env.RATE_LIMIT_SECRET || process.env.RATE_LIMIT_SECRET.length<32) return;
  const pg=await import('pg');
  pool??=new pg.Pool({connectionString: conexionTLS(connectionString),max:2,connectionTimeoutMillis:2500});
  inicializacion??=pool.query(`create table if not exists public.lm_cuotas
    (clave text primary key,tramo bigint not null,total integer not null)`).catch((e:unknown)=>{inicializacion=undefined;throw e;});
  await inicializacion;
  return pool;
}
function claveContacto(texto:string){
  if (texto.includes('@')) {
    const gmail=/^([^@]+)@(?:gmail|googlemail)\.com$/.exec(texto);
    if (!gmail) return texto;
    const cuenta=gmail[1].split('+')[0].replace(/\./g,'');
    return cuenta ? cuenta+'@gmail.com' : texto;
  }
  const cifras=texto.replace(/\D/g,'');
  return cifras.replace(/^(?:0034|34)(?=[6789]\d{8}$)/,'');
}
export async function limitar(req:any,res:any,grupo:Grupo,valor:unknown,now=Date.now(),db?:any,ambito:'ambos'|'red'|'persona'='ambos'){
  const tramo=Math.floor(now/1000/ventana);
  const ip=(process.env.VERCEL==='1' && (req.headers?.get?.('x-vercel-forwarded-for') ?? req.headers?.['x-vercel-forwarded-for'])) || req.socket?.remoteAddress || 'local';
  const texto=typeof valor==='string'?valor.trim().toLowerCase():'';
  const contacto=grupo==='reserva' ? claveContacto(texto) : texto;
  const hash=(s:string)=>createHmac('sha256',process.env.RATE_LIMIT_SECRET||temporal).update(s).digest('hex');
  const red=hash((grupo==='reserva'?'publico':'personal')+':'+ip);
  const persona=hash(grupo+':'+(contacto || red));
  const [maxRed,maxPersona]=cuotas[grupo];
  async function evaluar(base?:any){
    if (ambito!=='persona' && await sumar(red,tramo,base)>maxRed) return false;
    return ambito==='red' || !contacto || await sumar(persona,tramo,base)<=maxPersona;
  }
  let ok;
  try {ok=await evaluar(db??await almacen());}
  catch {console.warn('[cuotas] modo local temporal');ok=await evaluar();}
  if (ok) return true;
  res.setHeader('Retry-After',String(ventana-Math.floor(now/1000)%ventana));
  res.status(429).json({error:'Demasiadas solicitudes. Espera unos minutos antes de volver a intentarlo.'});
  return false;
}
