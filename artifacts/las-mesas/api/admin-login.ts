import { limitar } from './_limites.js';
import { proteger, entrada } from './_entrada.js';
import { registrarFalloAuth, sesionCompleta, cerrarSesion, esCorreoAdministracion, guardarSesion, origenDelMismoSitio, puedeEntrar, rolDeUsuario, sesionTemporalmenteNoVerificable, usuarioDeSolicitud } from './_admin-auth.js';
import { autorizarDispositivo, LimiteCamareroError, crearCodigoDispositivo, crearCookieDispositivo, esPanelStaff, listarDispositivos, revocarDispositivo, vincularDispositivo } from './_staff-devices.js';

type Global = Record<string, any>;
const g = globalThis as unknown as Global;

interface Req {
  method?: string;
  headers?: { get?: (nombre: string) => string | null } | Record<string, string | string[] | undefined>;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
}
interface Res {
  status(codigo: number): Res;
  json(cuerpo: unknown): void;
  setHeader(clave: string, valor: string | string[]): void;
}

function env(): Record<string, string | undefined> { return (g.process?.env ?? {}) as Record<string, string | undefined>; }
function responder(res: Res, cuerpo: unknown, estado = 200): void {
  res.status(estado);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.json(cuerpo);
}
function leerCuerpo(req: Req): Record<string, any> {
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { return {}; } }
  return (req.body ?? {}) as Record<string, any>;
}
function apiAuth(): { key: string; url: string } {
  return {
    key: String(env().SUPABASE_SECRET_KEY ?? env().SUPABASE_SERVICE_ROLE_KEY ?? ''),
    url: String(env().SUPABASE_URL ?? 'https://fohxajfpnriusuybdteu.supabase.co').replace(/\/+$/, ''),
  };
}
async function authCall(path: string, method: string, body: unknown): Promise<any> {
  const { key, url } = apiAuth();
  const response = await g.fetch(`${url}/auth/v1/${path}`, {
    method,
    headers: { apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let data: any = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* no JSON */ }
  if (!response.ok) {
    const error = new Error('Operación de autenticación rechazada.') as Error & { status?: number; code?: string };
    error.status = response.status;
    error.code = String(data?.code ?? data?.error_code ?? '');
    throw error;
  }
  return data;
}

function cabecera(req: Req, nombre: string): string {
  const headers = req.headers;
  if (!headers) return '';
  if (typeof headers.get === 'function') return String(headers.get(nombre) ?? '');
  const mapa = headers as Record<string, string | string[] | undefined>;
  const raw = mapa[nombre] ?? mapa[nombre.toLowerCase()];
  return String(Array.isArray(raw) ? raw[0] ?? '' : raw ?? '');
}
function nombreCookiePendiente(): string {
  return env().VERCEL === '1' || env().NODE_ENV === 'production' ? '__Host-lm_admin_pending' : 'lm_admin_pending';
}
function tokenPendiente(req: Req): string {
  const name = nombreCookiePendiente();
  for (const part of cabecera(req, 'cookie').split(';')) {
    const index = part.indexOf('=');
    if (index <= 0 || part.slice(0, index).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return ''; }
  }
  return '';
}
function cookiePendiente(token: string, segundos: number): string {
  const secure = env().VERCEL === '1' || env().NODE_ENV === 'production' ? '; Secure' : '';
  return `${nombreCookiePendiente()}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${segundos}${secure}`;
}
function errorDeEnvio(error: unknown): string {
  return (error as {status?: number})?.status === 429
    ? "Espera un minuto antes de solicitar otro código."
    : "No se pudo enviar el código. Inténtalo más tarde.";
}
async function usuarioDeToken(token: string): Promise<any | null> {
  const { key, url } = apiAuth();
  const response = await g.fetch(`${url}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${token}` } });
  if (!response.ok) return null;
  return response.json();
}
export default async function handler(req: Req, res: Res): Promise<void> {
  await proteger(req,res,'admin-login',()=>atender(req,res));
}

async function atender(req: Req, res: Res): Promise<void> {
  if (!entrada(req, res, 'GET POST DELETE')) return;
  try { await procesar(req, res); }
  catch (error) {
    registrarFalloAuth('acceso', error);
    responder(res, { error: 'Servicio temporalmente no disponible.' }, 503);
  }
}

async function procesar(req: Req, res: Res): Promise<void> {
  const method = String(req.method ?? 'GET').toUpperCase();
  if (method === 'DELETE') {
    if (!origenDelMismoSitio(req)) { responder(res, { error: 'Origen no autorizado.' }, 403); return; }
    const revocada = await cerrarSesion(req, res, [cookiePendiente('', 0)]);
    responder(res, { ok: true, revocacionConfirmada: revocada });
    return;
  }

  if (method === 'GET') {
    const requestedPanel = req.query?.panel ?? 'admin';
    if (requestedPanel !== 'admin' && !esPanelStaff(requestedPanel)) {
      responder(res, { error: 'Panel no válido.' }, 400);
      return;
    }
    if (esPanelStaff(requestedPanel)) {
      if (await autorizarDispositivo(req, requestedPanel)) {
        responder(res, { role: requestedPanel, device_authorized: true });
        return;
      }
      responder(res, { error: 'Este dispositivo necesita autorización de Administración.', device_required: true, role: requestedPanel }, 403);
      return;
    }
    const user = await usuarioDeSolicitud(req, res);
    const role = rolDeUsuario(user);
    if (role === 'admin') { responder(res, { email: user?.email, role }); return; }
    if (role === 'barra' || role === 'cocina') { responder(res, { error: 'Esta cuenta no tiene acceso a Administración.' }, 403); return; }
    if (!user && sesionTemporalmenteNoVerificable(req)) {
      responder(res, {error:'No se pudo comprobar la sesión. Inténtalo otra vez.'}, 503); return;
    }
    responder(res, { error: 'La sesión no es válida o esta cuenta no tiene acceso a los paneles.' }, user ? 403 : 401);
    return;
  }
  if (method !== 'POST') { responder(res, { error: 'Método no permitido' }, 405); return; }
  if (!origenDelMismoSitio(req)) { responder(res, { error: 'Origen no autorizado.' }, 403); return; }
  const body = leerCuerpo(req);
  const action = String(body.action ?? 'login');

  if (['login','begin_admin_email_code','resend_admin_email_code','verify_admin_email_code','vincular_dispositivo'].includes(action)) {
    const grupo = action==='vincular_dispositivo' ? 'vincular' : action==='verify_admin_email_code' ? 'codigo' : 'login';
    if (!await limitar(req,res,grupo,grupo==='vincular'?body.device_code:body.email)) return;
  }
  if (action === 'vincular_dispositivo') {
    const panel = typeof body.panel === 'string' ? body.panel.toLowerCase() : '';
    if (!esPanelStaff(panel)) { responder(res, { error: 'El panel indicado no es válido.' }, 400); return; }
    try {
      const pairing = await vincularDispositivo(String(body.device_code ?? ''), panel, 'Vinculación por código de Administración');
      if (!pairing) { responder(res, { error: 'El código no es válido, ya se usó o caducó. Pide uno nuevo a Administración.' }, 403); return; }
      res.setHeader('Set-Cookie', crearCookieDispositivo(pairing.secret, panel));
      responder(res, { role: panel, device_authorized: true, device_name: pairing.deviceName });
    } catch (error) {
      if (error instanceof LimiteCamareroError) { responder(res, {error:'Se alcanzó el límite de dispositivos.'}, 409); return; }
      registrarFalloAuth("no se pudo vincular el dispositivo:", error);
      responder(res, { error: 'No se pudo vincular este dispositivo.' }, 503);
    }
    return;
  }

  if (action === 'listar_dispositivos' || action === 'crear_codigo_dispositivo' || action === 'revocar_dispositivo') {
    const admin = await usuarioDeSolicitud(req, res);
    if (rolDeUsuario(admin) !== 'admin') { responder(res, { error: 'Solo Administración puede gestionar los dispositivos.' }, admin ? 403 : 401); return; }
    try {
      if (action === 'listar_dispositivos') {
        responder(res, { devices: await listarDispositivos() });
        return;
      }
      if (action === 'crear_codigo_dispositivo') {
        const panel = typeof body.panel === 'string' ? body.panel.toLowerCase() : '';
        if (!esPanelStaff(panel)) { responder(res, { error: 'Selecciona un panel válido.' }, 400); return; }
        const code = await crearCodigoDispositivo(panel, String(body.device_name ?? ''), String(admin.id ?? admin.email ?? 'admin'));
        responder(res, { code, expires_in_seconds: 600 });
        return;
      }
      const id = typeof body.device_id === 'string' ? body.device_id.trim() : '';
      if (!id) { responder(res, { error: 'Falta el dispositivo que quieres revocar.' }, 400); return; }
      const revoked = await revocarDispositivo(id);
      responder(res, { ok: revoked });
    } catch (error) {
      registrarFalloAuth("error gestionando dispositivos:", error);
      responder(res, { error: 'No se pudo gestionar los dispositivos.' }, 503);
    }
    return;
  }

  const email = String(body.email ?? '').trim().toLowerCase();
  const { key, url } = apiAuth();
  if (!key) { responder(res, { error: 'Servicio temporalmente no disponible.' }, 503); return; }

  if (action === 'begin_admin_email_code') {
    const password = String(body.password ?? '');
    if (!email || !email.includes('@') || !password) { responder(res, { error: 'Escribe el correo y la contraseña de Administración.' }, 400); return; }
    // Solo el correo autorizado de Administración puede solicitar el acceso.
    if (!esCorreoAdministracion(email)) { responder(res, { error: 'Usa el correo autorizado de Administración.' }, 403); return; }
    try {
      const passwordResponse = await g.fetch(`${url}/auth/v1/token?grant_type=password`, {
        method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
      });
      const authenticated = await passwordResponse.json().catch(() => ({}));
      if (!passwordResponse.ok || !sesionCompleta(authenticated) || !authenticated.user?.id
          || rolDeUsuario(authenticated.user) !== 'admin') {
        responder(res, { error: 'El correo o la contraseña no son correctos.' }, 401); return;
      }
      const data = await authCall('otp', 'POST', { email, create_user: false });
      res.setHeader('Set-Cookie', cookiePendiente(String(authenticated.access_token), 300));
      responder(res, { code_sent: true });
    } catch (error) {
      registrarFalloAuth("error al enviar código:", error);
      res.setHeader('Set-Cookie', cookiePendiente('', 0));
      responder(res, { error: errorDeEnvio(error) }, 502);
    }
    return;
  }

  if (action === 'resend_admin_email_code') {
    if (!email || !esCorreoAdministracion(email)) { responder(res, { error: 'Usa el correo autorizado de Administración.' }, 403); return; }
    const pendingToken = tokenPendiente(req);
    if (!pendingToken) { responder(res, { error: 'La verificación ha caducado. Inicia sesión otra vez.' }, 401); return; }
    try {
      const pendingUser = await usuarioDeToken(pendingToken);
      if (!pendingUser || String(pendingUser.email ?? '').toLowerCase() !== email || rolDeUsuario(pendingUser) !== 'admin') {
        res.setHeader('Set-Cookie', cookiePendiente('', 0));
        responder(res, { error: 'La verificación ha caducado. Inicia sesión otra vez.' }, 401); return;
      }
      await authCall('otp', 'POST', { email, create_user: false });
      responder(res, { code_sent: true });
    } catch (error) {
      registrarFalloAuth("error al reenviar código:", error);
      responder(res, { error: errorDeEnvio(error) }, 502);
    }
    return;
  }

  if (action === 'verify_admin_email_code') {
    const code = String(body.code ?? '').replace(/\s/g, '');
    if (!email || !esCorreoAdministracion(email) || !/^\d{6,8}$/.test(code)) {
      responder(res, { error: 'Escribe el código de 6 u 8 cifras enviado al correo autorizado.' }, 400); return;
    }
    const pendingToken = tokenPendiente(req);
    if (!pendingToken) { responder(res, { error: 'La verificación ha caducado. Vuelve a escribir tu contraseña para recibir otro código.' }, 401); return; }
    try {
      const pendingUser = await usuarioDeToken(pendingToken);
      if (!pendingUser || String(pendingUser.email ?? '').toLowerCase() !== email || rolDeUsuario(pendingUser) !== 'admin') {
        res.setHeader('Set-Cookie', cookiePendiente('', 0));
        responder(res, { error: 'La verificación ha caducado. Vuelve a iniciar sesión.' }, 401); return;
      }
      const session = await authCall('verify', 'POST', { type: 'email', email, token: code });
      const user = session?.user;
      const role = rolDeUsuario(user);
      if (!sesionCompleta(session) || !user?.id || role !== 'admin' || user?.id !== pendingUser.id) {
        responder(res, { error: 'El código no es válido o ha caducado. Solicita uno nuevo.' }, 401); return;
      }
      guardarSesion(res, session, [cookiePendiente('', 0)]);
      responder(res, { email: user.email, role, expira_en: Number(session.expires_in ?? 3600) });
    } catch (error) {
      registrarFalloAuth('codigo', error);
      responder(res, { error: 'El código no es válido o ha caducado. Solicita uno nuevo.' }, 401);
    }
    return;
  }

  if (action !== 'login') { responder(res, { error: 'Acción no válida.' }, 400); return; }
  const password = String(body.password ?? '');
  const panelSolicitado = body.panel === undefined ? 'admin' : typeof body.panel === 'string' ? body.panel.toLowerCase() : '';
  if (!['admin', 'barra', 'cocina'].includes(panelSolicitado)) {
    responder(res, { error: 'Panel no válido.' }, 400);
    return;
  }
  const panel = panelSolicitado as 'admin' | 'barra' | 'cocina';
  if (!email || !password) { responder(res, { error: 'Escribe tu correo y tu contraseña.' }, 400); return; }
  try {
    const auth = await g.fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    const data = await auth.json().catch(() => ({}));
    if (!auth.ok) { responder(res, { error: 'No se pudo iniciar sesión.' }, 401); return; }
    if (!sesionCompleta(data) || !data.user?.id) {
      responder(res, { error: 'No se pudo validar la sesión.' }, 503);
      return;
    }
    const user = data.user;
    const role = rolDeUsuario(user);
    if (!user || !role) { responder(res, { error: 'Esta cuenta no está autorizada para acceder a los paneles.' }, 403); return; }
    if (!puedeEntrar(role, panel)) {
      const nombre = panel === 'admin' ? 'Administración' : panel === 'barra' ? 'Barra' : 'Cocina';
      responder(res, { error: `Esta cuenta no tiene permiso para entrar en ${nombre}.` }, 403); return;
    }

    if (role === 'admin') { responder(res, { error: 'Para Administración, vuelve al inicio y solicita el código de verificación.' }, 400); return; }
    const dispositivoAutorizado = await autorizarDispositivo(req, role);
    let cookiesDispositivo: string[] = [];
    if (!dispositivoAutorizado) {
      const pairing = await vincularDispositivo(String(body.device_code ?? ''), role, String(user.id ?? user.email ?? 'staff'));
      if (!pairing) {
        responder(res, {
          error: body.device_code ? 'El código no es válido, caducó o corresponde al otro panel.' : 'Este dispositivo no está autorizado todavía. Pide un código a Administración.',
          device_required: true,
        }, 403);
        return;
      }
      cookiesDispositivo = [crearCookieDispositivo(pairing.secret, role)];
    }
    guardarSesion(res, data, cookiesDispositivo);
    responder(res, { email: user.email, role, expira_en: Number(data?.expires_in ?? 3600) });
  } catch (error) {
    if (error instanceof LimiteCamareroError) { responder(res, {error:'Se alcanzó el límite de dispositivos.'}, 409); return; }
    registrarFalloAuth("error:", error);
    responder(res, { error: 'No se pudo iniciar sesión.' }, 502);
  }
}
