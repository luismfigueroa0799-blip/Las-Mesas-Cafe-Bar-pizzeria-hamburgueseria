import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

type Resultado = { rows: Record<string, any>[] };
type SQL = { query: (sql: string, args?: unknown[]) => Promise<Resultado> };
type Pool = SQL & { connect: () => Promise<SQL & { release: () => void }> };

export class ErrorEfectivo extends Error {
  constructor(public codigo: number, mensaje: string) { super(mensaje); }
}

export function qrEfectivoValido(mesa: number, firma: unknown, secreto = process.env.CASH_TABLE_QR_SECRET ?? ''): boolean {
  if (secreto.length < 32 || !Number.isInteger(mesa) || mesa < 1 || mesa > 9 || typeof firma !== 'string' || !/^[a-f0-9]{64}$/.test(firma)) return false;
  const esperado = createHmac('sha256', secreto).update(`las-mesas:efectivo:v1:${mesa}`).digest();
  return timingSafeEqual(esperado, Buffer.from(firma, 'hex'));
}

async function enMesa<T>(pool: Pool, mesa: number, accion: (db: SQL) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('begin');
    await db.query('select pg_advisory_xact_lock(148930141, $1)', [mesa]);
    const resultado = await accion(db);
    await db.query('commit');
    return resultado;
  } catch (error) {
    await db.query('rollback').catch(() => undefined);
    throw error;
  } finally { db.release(); }
}

function importeCentimos(valor: unknown): number {
  const numero = Number(valor);
  if (!Number.isFinite(numero)) throw new Error('Precio de catálogo incorrecto');
  return Math.round(numero * 100);
}

type Item = { id: string; cantidad: number; opciones: string[]; nota: string };
function validarArticulos(raw: unknown): Item[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 30) throw new ErrorEfectivo(400, 'Revisa los productos de tu carrito.');
  const items = raw.map((item) => {
    const id = String(item?.id ?? '').replace(/^(?:supabase-|db-)/, '');
    const cantidad = Number(item?.quantity);
    const opciones = Array.isArray(item?.optionIds) ? item.optionIds.map(String) : [];
    if (!/^[1-9]\d{0,14}$/.test(id) || !Number.isInteger(cantidad) || cantidad < 1 || cantidad > 20 ||
        opciones.length > 30 || new Set(opciones).size !== opciones.length || opciones.some((x: string) => !/^[1-9]\d{0,14}$/.test(x))) {
      throw new ErrorEfectivo(400, 'Revisa las cantidades y opciones del carrito.');
    }
    if (item?.isPrize || item?.prizeToken) throw new ErrorEfectivo(400, 'Los pedidos con premio deben tramitarse con el pago con tarjeta.');
    return { id, cantidad, opciones, nota: String(item?.nota ?? '').trim().slice(0, 250) };
  });
  if (items.reduce((sum, item) => sum + item.cantidad, 0) > 40) throw new ErrorEfectivo(400, 'Para pedidos de más de 40 artículos, avisa al personal.');
  return items;
}

export async function registrarEfectivo(pool: Pool, mesa: number, body: Record<string, any>) {
  const intento = String(body.intentoEfectivo ?? '');
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(intento)) throw new ErrorEfectivo(400, 'No se pudo identificar el envío. Actualiza el carrito.');
  const items = validarArticulos(body.items);
  const nombre = String(body.customerName ?? '').trim().slice(0, 120);
  const huella = createHash('sha256').update(JSON.stringify([mesa, items, nombre])).digest('hex');
  return enMesa(pool, mesa, async (db) => {
    const anterior = (await db.query(
      'select id, id_pedido, total, mesa_efectivo, efectivo_huella, estado from public.pedidos where efectivo_intento = $1',
      [intento],
    )).rows[0];
    if (anterior) {
      if (Number(anterior.mesa_efectivo) !== mesa || anterior.efectivo_huella !== huella) throw new ErrorEfectivo(409, 'El carrito cambió desde el último envío. Revisa la comanda anterior en barra antes de volver a enviar.');
      return { id: anterior.id, codigo: anterior.id_pedido, total: anterior.total, cobrado: anterior.estado === 'pagado' };
    }
    const limite = (await db.query(
      "select count(*)::int as cantidad from public.pedidos where mesa_efectivo = $1 and metodo_pago = 'efectivo' and estado = 'pendiente'",
      [mesa],
    )).rows[0];
    if (Number(limite?.cantidad) >= 12) throw new ErrorEfectivo(409, 'Esta mesa tiene demasiadas comandas pendientes. Avisa a barra.');
    const productos = (await db.query(
      'select id, name, price, is_available, option_group_ids from public.products where id = any($1::bigint[]) for share',
      [[...new Set(items.map(item => item.id))]],
    )).rows;
    const porId = new Map(productos.map(p => [String(p.id), p]));
    const gruposIds = [...new Set(productos.flatMap(p => Array.isArray(p.option_group_ids) ? p.option_group_ids.map(String) : []))];
    const grupos = new Map((gruposIds.length ? (await db.query(
      'select id, name, required, min_choices, max_choices from public.option_groups where id = any($1::bigint[]) for share',
      [gruposIds],
    )).rows : []).map(g => [String(g.id), g]));
    const opcionesIds = [...new Set(items.flatMap(item => item.opciones))];
    const opciones = new Map((opcionesIds.length ? (await db.query(
      'select id, group_id, name, available, extra_price from public.product_options where id = any($1::bigint[]) for share',
      [opcionesIds],
    )).rows : []).map(o => [String(o.id), o]));
    let total = 0;
    const lineas = items.map(item => {
      const producto = porId.get(item.id);
      if (!producto || producto.is_available === false) throw new ErrorEfectivo(409, 'Un producto no está disponible. Actualiza el carrito.');
      const gruposProducto = new Set((producto.option_group_ids ?? []).map(String));
      const cantidades = new Map<string, number>();
      let precio = importeCentimos(producto.price);
      const nombres = item.opciones.map(id => {
        const opc = opciones.get(id);
        const grupo = String(opc?.group_id ?? '');
        if (!opc || opc.available === false || !gruposProducto.has(grupo) || !grupos.has(grupo)) throw new ErrorEfectivo(409, 'Una opción ya no está disponible para este producto.');
        cantidades.set(grupo, (cantidades.get(grupo) ?? 0) + 1);
        precio += importeCentimos(opc.extra_price);
        return String(opc.name);
      });
      for (const id of gruposProducto) {
        const grupo = grupos.get(String(id));
        if (!grupo) continue;
        const cantidad = cantidades.get(String(id)) ?? 0;
        if (cantidad < (grupo.required ? Math.max(1, Number(grupo.min_choices ?? 0)) : 0) || cantidad > Number(grupo.max_choices ?? 1)) {
          throw new ErrorEfectivo(400, `Revisa las opciones de ${producto.name}: ${grupo.name}.`);
        }
      }
      if (precio < 0) throw new ErrorEfectivo(409, 'Un importe no es válido. Consulta con el personal.');
      const subtotal = precio * item.cantidad;
      total += subtotal;
      return { id: item.id, nombre: producto.name, cantidad: item.cantidad, precio_unitario: precio / 100, subtotal: subtotal / 100, opciones: nombres, nota: item.nota };
    });
    if (total <= 0 || !Number.isSafeInteger(total) || total > 50000) throw new ErrorEfectivo(400, 'Para este importe, avisa al personal de barra.');
    if (body.total === undefined || !/^\d{1,5}(\.\d{1,2})?$/.test(String(body.total)) || importeCentimos(body.total) !== total) {
      throw new ErrorEfectivo(409, 'El importe de la carta ha cambiado. Actualiza y revisa el carrito antes de enviar.');
    }
    const codigo = 'EFE-' + intento.replaceAll('-', '').slice(0, 12).toUpperCase();
    const fila = (await db.query(
      `insert into public.pedidos
       (id_pedido, cliente_nombre, cliente_telefono, direccion, productos, total, tipo_entrega, estado, fecha, metodo_pago, mesa_efectivo, efectivo_intento, efectivo_huella)
       values ($1,$2,'','',$3,$4,'mesa','pendiente',now(),'efectivo',$5,$6,$7)
       returning id, id_pedido, total`,
      [codigo, nombre || `Mesa ${mesa}`, JSON.stringify(lineas), (total / 100).toFixed(2), mesa, intento, huella],
    )).rows[0];
    return { id: fila.id, codigo: fila.id_pedido, total: fila.total, cobrado: false };
  });
}

export async function mesasPendientes(pool: SQL) {
  const datos = await pool.query(
    `select mesa_efectivo as mesa, array_agg(id order by id) as ids, round(sum(total)*100)::integer as centimos,
        min(id) as ciclo, coalesce(min(servido_en) <= now() - interval '5 minutes', false) as aviso
     from public.pedidos where metodo_pago = 'efectivo' and estado = 'pendiente'
     group by mesa_efectivo order by mesa_efectivo`,
  );
  return datos.rows.map(f => ({ mesa: Number(f.mesa), ids: (f.ids as unknown[]).map(Number), centimos: Number(f.centimos), ciclo: String(f.ciclo), aviso: f.aviso === true }));
}

export async function cobrarMesa(pool: Pool, mesa: number, ids: number[], centimos: number, actor: string) {
  return enMesa(pool, mesa, async (db) => {
    const pendientes = (await db.query(
      `select id, total from public.pedidos
       where metodo_pago = 'efectivo' and estado = 'pendiente' and mesa_efectivo = $1 order by id for update`,
      [mesa],
    )).rows;
    const idsActuales = pendientes.map(p => Number(p.id));
    const total = pendientes.reduce((acc, p) => acc + importeCentimos(p.total), 0);
    if (!idsActuales.length || idsActuales.join(',') !== ids.join(',') || total !== centimos) {
      throw new ErrorEfectivo(409, 'El pendiente de la mesa ha cambiado. Revisa las comandas y el importe antes de confirmar.');
    }
    const actualizados = (await db.query(
      `update public.pedidos set estado = 'pagado', efectivo_cobrado_en = now(), efectivo_cobrado_por = $2
       where metodo_pago = 'efectivo' and estado = 'pendiente' and mesa_efectivo = $1 returning id`,
      [mesa, actor],
    )).rows;
    if (actualizados.length !== ids.length) throw new ErrorEfectivo(409, 'La mesa cambió durante el cobro. Actualiza antes de continuar.');
    return actualizados.map(p => Number(p.id));
  });
}
