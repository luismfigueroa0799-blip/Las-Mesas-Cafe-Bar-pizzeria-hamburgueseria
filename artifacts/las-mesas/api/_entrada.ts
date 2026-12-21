// Validación estructural compartida. Los permisos y el contrato de cada acción siguen en su manejador.
export function objeto(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
    && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
}
function contenidoValido(v: unknown, nivel = 0): boolean {
  if (nivel > 16) return false;
  if (typeof v === 'string') return !v.includes('\0');
  if (typeof v === 'number') return Number.isFinite(v);
  if (v == null || typeof v === 'boolean') return true;
  if (Array.isArray(v)) return v.length <= 4096 && v.every(x => contenidoValido(x, nivel + 1));
  return objeto(v) && Object.entries(v).every(([k,x]) =>
    !['__proto__','constructor','prototype'].includes(k) && contenidoValido(x, nivel + 1));
}
export function entrada(req: any, res: any, metodos: string, limite = 1048576): boolean {
  const denegar = (estado: number) => {
    res.status(estado);
    res.json({error: estado === 403 ? 'Origen no autorizado.' : estado === 405
      ? 'Método no permitido.' : estado === 413 ? 'Solicitud demasiado grande.' : 'Solicitud no válida.'});
    return false;
  };
  const h = (k: string) => req.headers?.get?.(k) ?? req.headers?.[k];
  const origen = h('origin');
  const host = String(h('host') ?? '').toLowerCase();
  const local = process.env.NODE_ENV === 'development' && !['production','preview'].includes(process.env.VERCEL_ENV ?? '');
  const mismo = origen === 'https://' + host;
  const permitido = origen === 'https://lasmesasbarcafet.com' ||
    (local && /^https?:\/\/localhost(:\d{1,5})?$/.test(origen));
  // www solo puede llamar a su propio origen. Nunca recibe permiso CORS.
  if (origen != null && !permitido && !(mismo && host === 'www.lasmesasbarcafet.com')) return denegar(403);
  if (permitido) {
    res.setHeader('Vary','Origin');
    res.setHeader('Access-Control-Allow-Origin', origen);
    res.setHeader('Access-Control-Allow-Credentials','true');
  }
  if (req.method === 'OPTIONS') {
    if (!permitido || !metodos.split(' ').includes(h('access-control-request-method'))) return denegar(403);
    res.setHeader('Access-Control-Allow-Methods',metodos.split(' ').join(', '));
    res.setHeader('Access-Control-Allow-Headers','Content-Type');
    res.status(204);
    res.end();
    return false;
  }
  if (!metodos.split(' ').includes(req?.method)) return denegar(405);
  if (req.query && (!objeto(req.query) || !Object.values(req.query).every(x =>
      x === undefined || (typeof x === 'string' && x.length <= 8192 && !x.includes('\0'))))) return denegar(400);
  if (req.method === 'GET') return true;
  if (h('sec-fetch-site') === 'cross-site' && !permitido) return denegar(403);
  if (origen != null && !mismo && !permitido) return denegar(403);
  if (req.body === undefined || req.body === '') return true;
  try {
    const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw) > limite) return denegar(413);
    const body = typeof req.body === 'string' ? JSON.parse(raw) : req.body;
    if (!objeto(body) || !contenidoValido(body)) return denegar(400);
    if (typeof req.body === 'string') req.body = body;
    return true;
  } catch { return denegar(400); }
}

export function camposSolicitud(b: Record<string, unknown>): boolean {
  const reserva = b.tipoSolicitud === 'reserva';
  if (!reserva && b.tipoSolicitud !== undefined && b.tipoSolicitud !== 'celebracion') return false;
  const limites: Record<string, number> = { nombre:120, contacto:120 };
  if (reserva) Object.assign(limites,{fecha:10,hora:5,comentarios:1000});
  else Object.assign(limites,{tipoEvento:80,fechaAproximada:10,detalles:2000});
  if (!Object.keys(b).every(k => Object.hasOwn(limites,k) || k === 'tipoSolicitud' || k === 'numeroPersonas')) return false;
  if (!Number.isSafeInteger(b.numeroPersonas)) return false;
  return Object.entries(limites).every(([k,max]) => {
    const v=b[k], libre=k==='comentarios' || k==='detalles';
    if (libre && v === undefined) return true;
    return typeof v === 'string' && v.length <= max && (libre || v.trim().length > 0)
      && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v) && (libre || !/[\r\n\t]/.test(v));
  });
}

// La información del proveedor no forma parte del contrato público.
export async function proteger(req:any,res:any,operacion:string,ejecutar:()=>Promise<void>){
  const json=res.json.bind(res);
  let estado=200;
  const status=res.status.bind(res);
  res.status=(codigo:number)=>{ estado=codigo;return status(codigo); };
  res.json=(dato:unknown)=>{
    if (estado>=500 || res.statusCode>=500) {
      console.error('[api]',{operacion,estado});
      return json({error:operacion.startsWith('checkout')
        ? 'No se pudo confirmar la operación. Consulta con el local antes de repetirla.'
        : 'Servicio temporalmente no disponible. Inténtalo más tarde.'});
    }
    return json(dato);
  };
  try { await ejecutar(); }
  catch {
    if (!res.headersSent) { res.status(500);res.json({}); }
    else console.error('[api] respuesta interrumpida',{operacion});
  }
}
