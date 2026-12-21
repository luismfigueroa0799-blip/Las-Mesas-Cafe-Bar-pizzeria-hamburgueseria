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
  if (panel !== 'admin' && panel !== 'barra' && panel !== 'cocina') return false;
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

function escribirCookies(res: any, access: string, refresh: string, expiresIn: number, adicionales: string[] = []): void {
  const secure = esSeguro() ? '; Secure' : '';
  if (!access || !refresh || !Number.isFinite(expiresIn) || expiresIn < 1) {
    throw new Error('Sesión incompleta o caducada.');
  }
  // Supabase expires_in y Max-Age usan segundos. No prolongar la vigencia del token.
  const accessAge = Math.min(Math.floor(expiresIn), 3600);
  const refreshAge = 60 * 60 * 24 * 30;
  res.setHeader('Set-Cookie', [
    `${nombreCookie('access')}=${encodeURIComponent(access)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${accessAge}${secure}`,
    `${nombreCookie('refresh')}=${encodeURIComponent(refresh)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${refreshAge}${secure}`,
    ...adicionales,
  ]);
}

export function borrarCookies(res: any, adicionales: string[] = []): void {
  const secure = esSeguro() ? '; Secure' : '';
  res.setHeader('Set-Cookie', [
    `${nombreCookie('access')}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    `${nombreCookie('refresh')}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    ...adicionales,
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
  res.setHeader('Cache-Control', 'private, no-store');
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
    if (!sesionCompleta(session)) throw new Error('Respuesta de renovación incompleta.');
    const refreshedUser = await usuarioDelToken(session.access_token);
    if (session.user && session.user.id !== refreshedUser?.id) {
      throw new Error('La identidad renovada no coincide.');
    }
    if (!refreshedUser) throw new Error('La renovación no devolvió un usuario verificable.');
    escribirCookies(res, String(session.access_token), String(session.refresh_token), Number(session.expires_in));
    return refreshedUser;
  } catch (error) {
    registrarFalloAuth("verificacion", error);
    if (req && typeof req === 'object') comprobacionesTemporales.add(req);
    return null;
  }
}

export function sesionCompleta(session: any): boolean {
  return typeof session?.access_token === 'string' && session.access_token.trim().length > 0
    && typeof session.refresh_token === 'string' && session.refresh_token.trim().length > 0
    && Number.isFinite(session.expires_in) && session.expires_in >= 1;
}

export function guardarSesion(res: any, session: any, cookiesAdicionales: string[] = []): void {
  if (!sesionCompleta(session)) throw new Error('Sesión incompleta.');
  escribirCookies(res, String(session?.access_token ?? ''), String(session?.refresh_token ?? ''), Number(session?.expires_in), cookiesAdicionales);
}

export async function cerrarSesion(req: any, res: any, adicionales: string[] = []): Promise<boolean> {
  const jar = cookies(req);
  const access = jar[nombreCookie('access')] ?? '';
  const refresh = jar[nombreCookie('refresh')] ?? '';
  borrarCookies(res, adicionales);
  if (!access && !refresh) return false;
  const key = env().SUPABASE_SECRET_KEY ?? env().SUPABASE_SERVICE_ROLE_KEY ?? '';
  const url = String(env().SUPABASE_URL ?? 'https://fohxajfpnriusuybdteu.supabase.co').replace(/\/+$/, '');
  if (!key) return false;
  const signal = AbortSignal.timeout(6000);
  const salir = (jwt: string) => g.fetch(url + '/auth/v1/logout', {
    method: 'POST', signal, headers: { apikey: key, Authorization: 'Bearer ' + jwt },
  });
  try {
    if (access) {
      const result = await salir(access);
      if (result.ok) return true;
      if (![401, 403].includes(result.status)) return false;
    }
    if (!refresh) return false;
    const renewed = await g.fetch(url + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST', signal, headers: { apikey: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refresh }),
    });
    if (!renewed.ok) return false;
    const jwt = (await renewed.json())?.access_token;
    return typeof jwt === 'string' && jwt.length > 0 && (await salir(jwt)).ok;
  } catch { return false; }
}

export function registrarFalloAuth(etapa: string, error: unknown): void {
  const status = (error as {status?: unknown} | null)?.status;
  g.console?.error?.("[auth]", { etapa, status: typeof status === "number" ? status : undefined,
    tipo: error instanceof TypeError ? "transporte" : "operacion" });
}
