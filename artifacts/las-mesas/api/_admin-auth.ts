type RolPanel = 'admin' | 'barra' | 'cocina';
type Global = Record<string, any>;
const g = globalThis as unknown as Global;

function env(): Record<string, string | undefined> {
  return (g.process?.env ?? {}) as Record<string, string | undefined>;
}

function listaCorreos(nombre: string): string[] {
  if (nombre === 'ADMIN_EMAILS') return ['lasmesascafeteriabar@gmail.com'];
  const configurados = String(env()[nombre] ?? '').split(',').map((correo) => correo.trim().toLowerCase()).filter(Boolean);
  return configurados;
}

export function esCorreoAdministracion(email: string): boolean {
  return listaCorreos('ADMIN_EMAILS').includes(String(email ?? '').trim().toLowerCase());
}

/** Los roles se asignan solo desde listas privadas del servidor o app_metadata confiable. */
export function rolDeUsuario(usuario: any): RolPanel | null {
  const email = String(usuario?.email ?? '').trim().toLowerCase();
  if (!email) return null;
  if (listaCorreos('ADMIN_EMAILS').includes(email)) return 'admin';
  if (listaCorreos('BARRA_EMAILS').includes(email)) return 'barra';
  if (listaCorreos('COCINA_EMAILS').includes(email)) return 'cocina';
  const role = String(usuario?.app_metadata?.role ?? usuario?.raw_app_meta_data?.role ?? '').trim().toLowerCase();
  if ((role === 'admin' && listaCorreos('ADMIN_EMAILS').includes(email)) || role === 'barra' || role === 'cocina') return role;
  return null;
}

export function puedeEntrar(rol: RolPanel | null, panel: RolPanel): boolean {
  return rol === 'admin' || rol === panel;
}

function header(req: any, name: string): string {
  const headers = req?.headers;
  const raw = typeof headers?.get === 'function' ? headers.get(name) : headers?.[name] ?? headers?.[name.toLowerCase()];
  return String(Array.isArray(raw) ? raw[0] ?? '' : raw ?? '');
}

/** Rejects state-changing browser calls unless the Origin matches this host. */
export function origenDelMismoSitio(req: any): boolean {
  const origin = header(req, 'origin');
  const host = header(req, 'x-forwarded-host').split(',')[0].trim() || header(req, 'host');
  if (!origin || !host) return false;
  try { return new URL(origin).host.toLowerCase() === host.toLowerCase(); } catch { return false; }
}

function esSeguro(): boolean { return env().VERCEL === '1' || env().NODE_ENV === 'production'; }
function nombreCookie(tipo: 'access' | 'refresh'): string {
  return `${esSeguro() ? '__Host-' : ''}lm_${tipo}`;
}

function cookies(req: any): Record<string, string> {
  const raw = header(req, 'cookie');
  const result: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const pos = part.indexOf('=');
    if (pos <= 0) continue;
    try { result[part.slice(0, pos).trim()] = decodeURIComponent(part.slice(pos + 1).trim()); } catch { /* ignora cookies mal formadas */ }
  }
  return result;
}

function escribirCookies(res: any, access: string, refresh: string, expiresIn = 3600, adicionales: string[] = []): void {
  const secure = esSeguro() ? '; Secure' : '';
  const accessAge = Math.max(60, Math.min(Number(expiresIn) || 3600, 3600));
  const refreshAge = 60 * 60 * 24 * 30;
  res.setHeader('Set-Cookie', [
    `${nombreCookie('access')}=${encodeURIComponent(access)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${accessAge}${secure}`,
    `${nombreCookie('refresh')}=${encodeURIComponent(refresh)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${refreshAge}${secure}`,
    ...adicionales,
  ]);
}

export function borrarCookies(res: any): void {
  const secure = esSeguro() ? '; Secure' : '';
  res.setHeader('Set-Cookie', [
    `${nombreCookie('access')}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    `${nombreCookie('refresh')}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
  ]);
}

// Un fallo del proveedor no autentica a nadie ni implica que sus cookies sean inválidas.
const comprobacionesTemporales = new WeakSet<object>();
export function sesionTemporalmenteNoVerificable(req: object): boolean {
  return comprobacionesTemporales.has(req);
}

async function usuarioDelToken(token: string): Promise<any | null> {
  if (!token) return null;
  const key = env().SUPABASE_SECRET_KEY ?? env().SUPABASE_SERVICE_ROLE_KEY ?? '';
  const url = String(env().SUPABASE_URL ?? 'https://fohxajfpnriusuybdteu.supabase.co').replace(/\/+$/, '');
  if (!key) throw new Error('Servicio de sesión temporalmente no disponible.');
  const response = await g.fetch(`${url}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${token}` } });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error('No se pudo verificar la sesión.');
  const usuario = await response.json();
  if (typeof usuario?.id !== 'string' || !usuario.id) throw new Error('Respuesta de sesión no válida.');
  return usuario;
}

/** Valida la sesión HttpOnly y la renueva sin invalidar cookies por un fallo temporal. */
export async function usuarioDeSolicitud(req: any, res: any): Promise<any | null> {
  const jar = cookies(req);
  const access = jar[nombreCookie('access')] ?? '';
  const refresh = jar[nombreCookie('refresh')] ?? '';
  try {
    const user = await usuarioDelToken(access);
    if (user) return user;
    if (!refresh) return null;
    const key = env().SUPABASE_SECRET_KEY ?? env().SUPABASE_SERVICE_ROLE_KEY ?? '';
    const url = String(env().SUPABASE_URL ?? 'https://fohxajfpnriusuybdteu.supabase.co').replace(/\/+$/, '');
    if (!key) throw new Error('El servicio de renovación no está disponible.');
    const response = await g.fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refresh }),
    });
    // No borres cookies en una petición dudosa: otra pestaña pudo haberlas renovado.
    if ([400,401,403].includes(response.status)) return null;
    if (!response.ok) throw new Error('No se pudo renovar la sesión.');
    const session = await response.json();
    if (!session?.access_token || !session?.refresh_token) throw new Error('Respuesta de renovación incompleta.');
    const refreshedUser = typeof session.user?.id === 'string' && session.user.id
      ? session.user : await usuarioDelToken(String(session.access_token));
    if (!refreshedUser) throw new Error('La renovación no devolvió un usuario verificable.');
    escribirCookies(res, String(session.access_token), String(session.refresh_token), Number(session.expires_in));
    return refreshedUser;
  } catch {
    if (req && typeof req === 'object') comprobacionesTemporales.add(req);
    return null;
  }
}

export function guardarSesion(res: any, session: any, cookiesAdicionales: string[] = []): void {
  escribirCookies(res, String(session?.access_token ?? ''), String(session?.refresh_token ?? ''), Number(session?.expires_in), cookiesAdicionales);
}

export async function cerrarSesion(req: any, res: any): Promise<void> {
  const jar = cookies(req);
  const access = jar[nombreCookie('access')] ?? '';
  const refresh = jar[nombreCookie('refresh')] ?? '';
  const token = access || refresh;
  const key = env().SUPABASE_SECRET_KEY ?? env().SUPABASE_SERVICE_ROLE_KEY ?? '';
  const url = String(env().SUPABASE_URL ?? 'https://fohxajfpnriusuybdteu.supabase.co').replace(/\/+$/, '');
  if (key && token) {
    try { await g.fetch(`${url}/auth/v1/logout`, { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${access || token}` } }); } catch { /* la cookie se invalida aunque Supabase no responda */ }
  }
  borrarCookies(res);
}
