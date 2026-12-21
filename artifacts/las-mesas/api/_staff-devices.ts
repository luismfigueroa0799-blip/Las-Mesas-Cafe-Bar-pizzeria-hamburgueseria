import { createHash, randomBytes, randomUUID } from 'node:crypto';

type Global = Record<string, any>;
const g = globalThis as unknown as Global;
export type PanelStaff = 'barra' | 'cocina' | 'camarero' | 'repartidor';
export const esPanelStaff = (x: unknown): x is PanelStaff => x === 'barra' || x === 'cocina' || x === 'camarero' || x === 'repartidor';
const dispositivosDe = (p: PanelStaff) => p === 'camarero' ? 'public.camarero_devices' : p === 'repartidor' ? 'public.repartidor_devices' : 'public.staff_panel_devices';
const codigosDe = (p: PanelStaff) => p === 'camarero' ? 'public.camarero_pair_codes' : p === 'repartidor' ? 'public.repartidor_pair_codes' : 'public.staff_panel_pair_codes';

function env(): Record<string, string | undefined> { return (g.process?.env ?? {}) as Record<string, string | undefined>; }
function seguro(): boolean { return env().VERCEL === '1' || env().NODE_ENV === 'production'; }
function nombreCookie(panel: PanelStaff): string { return `${seguro() ? '__Host-' : ''}${panel === 'camarero' ? 'lm_camarero_device' : 'lm_staff_'+panel}`; }
function hash(valor: string): string { return createHash('sha256').update(valor).digest('hex'); }

function header(req: any, name: string): string {
  const headers = req?.headers;
  const raw = typeof headers?.get === 'function' ? headers.get(name) : headers?.[name] ?? headers?.[name.toLowerCase()];
  return String(Array.isArray(raw) ? raw[0] ?? '' : raw ?? '');
}

function cookieDispositivo(req: any, panel: PanelStaff): string {
  const values = header(req, 'cookie').split(';');
  const buscar = (name:string): string | null => {
    for (const part of values) {
      const position = part.indexOf('=');
      if (position <= 0 || part.slice(0, position).trim() !== name) continue;
      try { return decodeURIComponent(part.slice(position + 1).trim()); } catch { return ''; }
    }
    return null;
  };
  // Las instalaciones antiguas siguen entrando si el dispositivo está autorizado para este panel.
  return buscar(nombreCookie(panel)) ?? (panel === 'camarero' ? '' : buscar(`${seguro() ? '__Host-' : ''}lm_staff_device`) ?? '');
}

export function crearCookieDispositivo(secret: string, panel: PanelStaff = 'barra'): string {
  const secure = seguro() ? '; Secure' : '';
  return `${nombreCookie(panel)}=${encodeURIComponent(secret)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=15552000${secure}`;
}

let pool: any;
async function base(): Promise<any> {
  if (pool) return pool;
  const connectionString = String(env().DATABASE_URL ?? env().NEON_DATABASE_URL ?? '').trim();
  if (!connectionString) throw new Error('Neon no está configurado (falta DATABASE_URL).');
  const pg: any = await import('pg');
  const Pool = pg?.default?.Pool ?? pg?.Pool;
  if (!Pool) throw new Error('No se pudo abrir la base de datos.');
  pool = new Pool({ connectionString, max: 2, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000,
    ssl: connectionString.includes('sslmode=disable') ? undefined : { rejectUnauthorized: false } });
  return pool;
}

let tablasPreparadas: Promise<void> | null = null;
async function prepararTablas(): Promise<void> {
  if (!tablasPreparadas) {
    tablasPreparadas = (async () => {
      const db = await base();
      await db.query(`create table if not exists public.staff_panel_devices (
        device_id text primary key,
        panel text not null check (panel in ('barra', 'cocina')),
        device_name text not null,
        secret_hash text not null unique,
        created_by text not null,
        created_at timestamptz not null default now(),
        last_seen timestamptz,
        revoked_at timestamptz
      )`);
      await db.query(`create table if not exists public.staff_panel_pair_codes (
        code_hash text primary key,
        panel text not null check (panel in ('barra', 'cocina')),
        device_name text not null,
        created_by text not null,
        created_at timestamptz not null default now(),
        expires_at timestamptz not null,
        consumed_at timestamptz
      )`);
      await db.query(`create index if not exists staff_panel_devices_panel_idx on public.staff_panel_devices(panel, revoked_at)`);
      await db.query(`create index if not exists staff_panel_pair_codes_expiry_idx on public.staff_panel_pair_codes(expires_at)`);
    })().catch((error) => { tablasPreparadas = null; throw error; });
  }
  return tablasPreparadas;
}

let camareroPreparado: Promise<void> | null = null;
export async function prepararTablasCamarero(): Promise<void> {
  if (!camareroPreparado) {
    camareroPreparado = (async () => {
      const db = await base();
      const cx = await db.connect();
      try {
        await cx.query('begin');
        await cx.query('select pg_advisory_xact_lock(36712091)');
        await cx.query(`create table if not exists public.camarero_devices (
          device_id text primary key, panel text not null check (panel='camarero'),
          device_name text not null, secret_hash text unique not null, created_by text not null,
          created_at timestamptz not null default now(), last_seen timestamptz, revoked_at timestamptz
        )`);
        await cx.query(`create table if not exists public.camarero_pair_codes (
          code_hash text primary key, panel text not null check (panel='camarero'),
          device_name text not null, created_by text not null, created_at timestamptz not null default now(),
          expires_at timestamptz not null, consumed_at timestamptz
        )`);
        await cx.query(`create table if not exists public.camarero_comandas (
          id uuid primary key, device_id text not null references public.camarero_devices(device_id),
          mesa smallint check (mesa between 1 and 9),
          lineas jsonb not null, total_cent integer not null check (total_cent > 0),
          cocina_listo boolean, barra_listo boolean, servida_en timestamptz,
          creada_en timestamptz not null default now(),
          check (cocina_listo is not null or barra_listo is not null)
        )`);
        await cx.query(`create table if not exists public.camarero_push_subscriptions (
          endpoint text primary key, device_id text not null unique references public.camarero_devices(device_id),
          subscription jsonb not null
        )`);
        await cx.query('create index if not exists camarero_comandas_fecha_idx on public.camarero_comandas (creada_en desc)');
        await cx.query('commit');
      } catch (e) { await cx.query('rollback'); throw e; }
      finally { cx.release(); }
    })().catch((e) => { camareroPreparado = null; throw e; });
  }
  return camareroPreparado;
}
let repartidorPreparado: Promise<void> | null = null;
async function prepararRepartidor(): Promise<void> {
  await prepararTablas();
  repartidorPreparado ??= (async () => {
    const db = await base();
    await db.query('create table if not exists public.repartidor_devices (like public.staff_panel_devices including defaults including indexes)');
    await db.query('create table if not exists public.repartidor_pair_codes (like public.staff_panel_pair_codes including defaults including indexes)');
  })().catch(error => { repartidorPreparado = null; throw error; });
  return repartidorPreparado;
}

const prepararPanel = (p: PanelStaff) => p === 'camarero' ? prepararTablasCamarero() : p === 'repartidor' ? prepararRepartidor() : prepararTablas();
export async function baseCamarero() { await prepararTablasCamarero(); return base(); }

export async function autorizarDispositivo(req: any, panel: PanelStaff): Promise<boolean> {
  return Boolean(await idDispositivoAutorizado(req, panel));
}

export async function idDispositivoAutorizado(req: any, panel: PanelStaff): Promise<string | null> {
  if (!esPanelStaff(panel)) return null;
  const secret = cookieDispositivo(req, panel);
  if (!secret || secret.length < 32) return null;
  await prepararPanel(panel);
  const db = await base();
  const result = await db.query(
    `update ${dispositivosDe(panel)} set last_seen = now()
     where secret_hash = $1 and panel = $2 and revoked_at is null returning device_id`,
    [hash(secret), panel],
  );
  return result.rows?.length ? String(result.rows[0].device_id) : null;
}

export async function crearCodigoDispositivo(panel: PanelStaff, deviceName: string, createdBy: string): Promise<string> {
  await prepararPanel(panel);
  const db = await base();
  const code = randomBytes(5).toString('hex').toUpperCase();
  const name = deviceName.trim().slice(0, 60);
  if (!name) throw new Error('Escribe un nombre para identificar la tablet.');
  await db.query(`delete from ${codigosDe(panel)} where expires_at < now() or consumed_at is not null`);
  await db.query(
    `insert into ${codigosDe(panel)} (code_hash, panel, device_name, created_by, expires_at)
     values ($1, $2, $3, $4, now() + interval '10 minutes')`,
    [hash(code), panel, name, createdBy],
  );
  return code;
}

export class LimiteCamareroError extends Error {
  constructor() { super('Ya hay tres dispositivos de Camarero vinculados. Revoca uno en Administración antes de vincular otro.'); }
}
export async function vincularDispositivo(code: string, panel: PanelStaff, createdBy: string): Promise<{ secret: string; deviceName: string } | null> {
  if (!esPanelStaff(panel)) return null;
  const normalizedCode = code.replace(/\s/g, '').toUpperCase();
  if (!/^[A-F0-9]{10}$/.test(normalizedCode)) return null;
  await prepararPanel(panel);
  const db = await base();
  const secret = randomBytes(32).toString('base64url');
  const deviceId = randomUUID();
  const vincular = (conexion: {query: (...args:any[])=>Promise<any>}) => conexion.query(
    `with used as (
       update ${codigosDe(panel)} set consumed_at = now()
       where code_hash = $1 and panel = $2 and consumed_at is null and expires_at > now()
       returning panel, device_name
     )
     insert into ${dispositivosDe(panel)} (device_id, panel, device_name, secret_hash, created_by)
     select $3, used.panel, used.device_name, $4, $5 from used
     returning device_name`,
    [hash(normalizedCode), panel, deviceId, hash(secret), createdBy],
  );
  let result;
  if (panel === 'camarero') {
    const cx = await db.connect();
    try {
      await cx.query('begin');
      await cx.query('select pg_advisory_xact_lock(36712093)');
      const activos = await cx.query('select count(*)::int as total from public.camarero_devices where revoked_at is null');
      if (Number(activos.rows[0]?.total) >= 3) throw new LimiteCamareroError();
      result = await vincular(cx);
      await cx.query('commit');
    } catch (error) {
      await cx.query('rollback');
      throw error;
    } finally { cx.release(); }
  } else {
    result = await vincular(db);
  }
  if (!result.rows?.length) return null;
  return { secret, deviceName: String(result.rows[0].device_name) };
}

export async function listarDispositivos(): Promise<Array<Record<string, unknown>>> {
  await prepararTablas();
  const db = await base();
  const result = await db.query(
    `select device_id as id, panel, device_name as name, created_at, last_seen
     from public.staff_panel_devices where revoked_at is null order by panel, device_name`,
  );
  await prepararTablasCamarero();
  const camareros = await db.query(`select device_id as id, panel, device_name as name, created_at, last_seen
     from public.camarero_devices where revoked_at is null order by device_name`);
  await prepararRepartidor();
  const repartidores = await db.query('select device_id as id, panel, device_name as name, created_at, last_seen from public.repartidor_devices where revoked_at is null order by device_name');
  return [...result.rows, ...camareros.rows, ...repartidores.rows];
}

export async function revocarDispositivo(deviceId: string): Promise<boolean> {
  await prepararTablas();
  const db = await base();
  const result = await db.query(
    `update public.staff_panel_devices set revoked_at = now()
     where device_id = $1 and revoked_at is null returning device_id, panel`,
    [deviceId],
  );
  if (result.rows?.length) {
    await db.query(`create table if not exists public.cocina_push_subscriptions (
      endpoint text primary key, subscription jsonb not null,
      paneles text[] not null default array['cocina']::text[],
      created_at timestamptz not null default now(), last_seen timestamptz not null default now(),
      device_id text
    )`);
    await db.query(`alter table public.cocina_push_subscriptions add column if not exists device_id text`);
    await db.query(`alter table public.cocina_push_subscriptions add column if not exists panel_device_ids jsonb not null default '{}'::jsonb`);
    const retiradas = await db.query(
      `update public.cocina_push_subscriptions set paneles = array_remove(paneles, $2::text),
         panel_device_ids = panel_device_ids - $2::text
       where $2 = any(paneles) and coalesce(panel_device_ids ->> $2::text, device_id) = $1 returning endpoint`,
      [deviceId, String(result.rows[0].panel)],
    );
    if (retiradas.rows.length) await db.query(
      'delete from public.cocina_push_subscriptions where endpoint=any($1::text[]) and cardinality(paneles)=0',
      [retiradas.rows.map((row:any)=>row.endpoint)],
    );
  }
  if (result.rows?.length) return true;
  await prepararTablasCamarero();
  const camarero = await db.query(`update public.camarero_devices set revoked_at=now()
    where device_id=$1 and revoked_at is null returning device_id`, [deviceId]);
  if (camarero.rows?.length) return true;
  await prepararRepartidor();
  const repartidor = await db.query('update public.repartidor_devices set revoked_at=now() where device_id=$1 and revoked_at is null returning device_id', [deviceId]);
  return Boolean(repartidor.rows.length);
}
