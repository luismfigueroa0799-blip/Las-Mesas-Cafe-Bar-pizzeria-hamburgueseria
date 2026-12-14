import { isIP } from 'node:net';

type Pool = { query(sql: string, values?: unknown[]): Promise<{rows:any[]}> };
const tabla = process.env.VERCEL_ENV === 'production' ? 'public.lm_servicios' : 'public.lm_servicios_preview';
type Estado = { reparto: boolean; wifi: string | null };
export function ipLocal(req: any) {
  const h = req.headers;
  const ip = h?.get?.('x-vercel-forwarded-for') ?? h?.['x-vercel-forwarded-for'];
  if (process.env.VERCEL !== '1' || typeof ip !== 'string' || !isIP(ip)) return null;
  return ip;
}

async function leer(pool: Pool): Promise<Estado> {
  try {
    const {rows} = await pool.query(`SELECT reparto, host(wifi) AS wifi FROM ${tabla} WHERE id=1`);
    return rows[0] ?? {reparto:false,wifi:null};
  } catch (e:any) {
    // Antes del primer ajuste no hay ninguna red registrada.
    if (e.code === '42P01') return {reparto:false,wifi:null};
    throw e;
  }
}
export async function publico(pool: Pool, req: unknown) {
  const {reparto,wifi} = await leer(pool);
  return {reparto, mesaPermitida: wifi === null || wifi === ipLocal(req)};
}
export async function administrar(pool: Pool, req:any, body?:any) {
  const detectada = ipLocal(req);
  if (body) {
    const registro = body.accion === 'registrar_wifi' && detectada && detectada === body.confirmar;
    const quitar = body.accion === 'quitar_wifi' && body.confirmar === true;
    const cambio = body.accion === 'reparto' && typeof body.activo === 'boolean';
    if (!registro && !quitar && !cambio) throw new Error('Solicitud inválida');
    await pool.query(`CREATE TABLE IF NOT EXISTS ${tabla} (id smallint PRIMARY KEY CHECK(id=1), reparto boolean NOT NULL DEFAULT false, wifi inet)`);
    if (cambio) {
      await pool.query(`INSERT INTO ${tabla}(id,reparto) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET reparto=excluded.reparto`,[body.activo]);
    } else {
      await pool.query(`INSERT INTO ${tabla}(id,wifi) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET wifi=excluded.wifi`,[registro ? detectada : null]);
    }
  }
  return {...await leer(pool), detectada};
}
export async function rechazo(pool: Pool, req:unknown, tipo:string, mesa:string) {
  if (tipo === 'recogida' && !mesa) return null;
  if (tipo === 'domicilio' && !mesa) return (await publico(pool,req)).reparto ? null : 'Reparto pausado. Elige recogida en el local.';
  if (tipo === 'mesa' && /^[1-9]$/.test(mesa)) return (await publico(pool,req)).mesaPermitida ? null : 'Conéctate a la wifi del local para pedir en mesa.';
  return 'Modalidad de pedido no válida.';
}
