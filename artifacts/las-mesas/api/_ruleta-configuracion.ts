type Pool = { query: (sql: string, values?: unknown[]) => Promise<{rows: any[]}> };

// null conserva la selección automática. [] pausa los giros nuevos.
export async function leerPremiosRuleta(pool: Pool): Promise<string[] | null> {
  const tabla = await pool.query("select to_regclass('public.ruleta_configuracion') as nombre");
  if (!tabla.rows[0]?.nombre) return null;
  const { rows } = await pool.query("select productos from public.ruleta_configuracion where id = 1");
  return Array.isArray(rows[0]?.productos) ? rows[0].productos.map(String) : null;
}

export function validarIdsRuleta(valor: unknown): string[] | null {
  if (!Array.isArray(valor) || valor.length > 100 || valor.some(id => typeof id !== 'string' || !/^[1-9][0-9]{0,14}$/.test(id))) return null;
  return [...new Set(valor)];
}

export async function guardarPremiosRuleta(pool: Pool, ids: string[]) {
  const { rows } = await pool.query(
    "select id::text as id from public.products where id::text = any($1::text[]) and price >= 0",
    [ids],
  );
  if (rows.length !== ids.length) return false;
  await pool.query(`create table if not exists public.ruleta_configuracion (
    id integer primary key check (id = 1),
    productos jsonb not null
  )`);
  await pool.query(
    'insert into public.ruleta_configuracion (id, productos) values (1, $1::jsonb) on conflict (id) do update set productos = excluded.productos',
    [JSON.stringify(ids)],
  );
  return true;
}
