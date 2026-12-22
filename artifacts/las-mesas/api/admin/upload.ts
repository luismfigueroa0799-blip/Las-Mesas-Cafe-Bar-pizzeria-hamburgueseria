import { proteger, entrada } from '../_entrada.js';
// Sube fotos del catálogo a Cloudinary desde una sesión de Administración.
// Configuración del servidor: CLOUDINARY_URL.
import { origenDelMismoSitio, rolDeUsuario, usuarioDeSolicitud } from '../_admin-auth.js';

type Global = Record<string, any>;

const g = globalThis as unknown as Global;

interface Req {
  method?: string;
  headers?: { get?: (nombre: string) => string | null };
  body?: unknown;
}

interface Res {
  status(codigo: number): Res;
  json(cuerpo: unknown): void;
  setHeader(clave: string, valor: string): void;
  end(cuerpo?: unknown): void;
  send(cuerpo: unknown): void;
}

/** Margen de ejecución de la función. */
export const maxDuration = 30;

/** Tamaño máximo de la imagen que se acepta (3 MB). */
const TAMANO_MAXIMO = 3 * 1024 * 1024;

function entorno(): Record<string, string | undefined> {
  return (g.process?.env ?? {}) as Record<string, string | undefined>;
}

function responder(res: Res, cuerpo: unknown, estado = 200): void {
  res.status(estado);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.json(cuerpo);
}

function leerCuerpo(req: Req): Record<string, any> {
  const body = req?.body;
  if (typeof body === 'string') {
    try {
      return JSON.parse(body) as Record<string, any>;
    } catch {
      return {};
    }
  }
  return (body ?? {}) as Record<string, any>;
}

/** Nombre de fichero seguro para el almacen. */
function nombreSeguro(nombre: string): string {
  const base = String(nombre ?? 'imagen')
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || 'imagen';
}

export default async function handler(req: Req, res: Res): Promise<void> {
  await proteger(req,res,'upload',()=>atender(req,res));
}

async function atender(req: Req, res: Res): Promise<void> {
  if (!entrada(req, res, 'POST', 4500000)) return;
  if (!req?.method || req.method !== 'POST') {
    responder(res, { error: 'Método no permitido' }, 405);
    return;
  }
  if (!origenDelMismoSitio(req)) {
    responder(res, { error: 'Origen no autorizado.' }, 403);
    return;
  }

  // ── 1) Solo el staff ──
  const usuario = await usuarioDeSolicitud(req, res);
  if (!usuario) {
    responder(res, { error: 'La sesión ha caducado: vuelve a entrar' }, 401);
    return;
  }
  if (rolDeUsuario(usuario) !== 'admin') {
    responder(res, { error: 'Solo Administración puede subir imágenes de productos' }, 403);
    return;
  }

  // ── 3) El fichero ──
  const body = leerCuerpo(req);
  const nombre = String(body.nombre ?? 'imagen.jpg');
  const contenido = String(body.contenido ?? '');

  if (!contenido) {
    responder(res, { error: 'No se ha recibido la imagen' }, 400);
    return;
  }

  // Viene en base64 (el prefijo data:... se quita).
  const base64 = contenido.includes(',') ? contenido.slice(contenido.indexOf(',') + 1) : contenido;
  let buffer: Buffer;
  try {
    buffer = Buffer.from(base64, 'base64');
  } catch {
    responder(res, { error: 'La imagen no se ha podido leer' }, 400);
    return;
  }

  if (!buffer.length) {
    responder(res, { error: 'El archivo de la imagen esta vacio' }, 400);
    return;
  }
  if (buffer.length > TAMANO_MAXIMO) {
    responder(res, { error: 'La imagen es demasiado grande (máximo 3 MB)' }, 413);
    return;
  }
  // Solo imagenes: se mira la firma del archivo (no el nombre).
  const esImagen =
    buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff; // jpeg
  const esPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e; // png
  const esWebp =
    buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP';
  const esGif = buffer.slice(0, 3).toString('ascii') === 'GIF';
  if (!esImagen && !esPng && !esWebp && !esGif) {
    responder(res, { error: 'El archivo no es una imagen' }, 415);
    return;
  }

  let cloud: URL;
  let credenciales: string;
  try {
    cloud = new URL(entorno().CLOUDINARY_URL?.trim() ?? '');
    if (cloud.protocol !== 'cloudinary:' || !/^[a-z0-9_-]+$/i.test(cloud.hostname) || !cloud.username || !cloud.password) {
      throw new Error('Configuración de Cloudinary no válida');
    }
    credenciales = Buffer.from(decodeURIComponent(cloud.username) + ':' + decodeURIComponent(cloud.password)).toString('base64');
  } catch {
    responder(res, { error: 'El almacenamiento de fotos de Cloudinary no está configurado.' }, 503);
    return;
  }

  const formato = esImagen ? "jpeg" : esPng ? "png" : esWebp ? "webp" : "gif";
  const nombreFoto = nombreSeguro(nombre);
  const formulario = new FormData();
  formulario.set('file', new Blob([Uint8Array.from(buffer)], { type: 'image/' + formato }), nombreFoto + '.' + formato);
  formulario.set('public_id', 'productos/' + nombreFoto + '-' + crypto.randomUUID());

  try {
    const respuesta = await fetch('https://api.cloudinary.com/v1_1/' + cloud.hostname + '/image/upload', {
      method: 'POST', redirect: 'error',
      headers: { Authorization: 'Basic ' + credenciales },
      body: formulario,
      signal: AbortSignal.timeout(20000),
    });
    if (!respuesta.ok) throw new Error('Cloudinary HTTP ' + respuesta.status);
    const resultado = await respuesta.json() as { secure_url?: string };
    if (typeof resultado.secure_url !== 'string' || !resultado.secure_url.startsWith('https://')) {
      throw new Error('Cloudinary no devolvió una URL HTTPS');
    }
    responder(res, { ok: true, url: resultado.secure_url, nombre: nombreFoto });
  } catch (error) {
    g.console?.error?.('[upload] no se pudo subir la imagen a Cloudinary:');
    responder(res, { error: 'No se pudo subir la foto a Cloudinary. Inténtalo de nuevo.' }, 502);
  }
}
