import { timingSafeEqual } from 'node:crypto';
import { enviarAvisoPushCocina, poolDeNeon } from './webhook.js';

type Request = {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
};

type Response = {
  setHeader(name: string, value: string): void;
  status(code: number): Response;
  json(body: unknown): void;
};

export default async function handler(req: Request, res: Response): Promise<void> {
  if (process.env.VERCEL_ENV !== 'preview') {
    res.status(404).json({ error: 'Ruta disponible en Preview.' });
    return;
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Usa POST.' });
    return;
  }

  const secret = process.env.N8N_COMANDA_TOKEN;
  const header = req.headers?.['x-comanda-token'];
  const supplied = Buffer.from(typeof header === 'string' ? header : '');
  const expected = Buffer.from(secret ?? '');
  if (!secret || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    res.status(401).json({ error: 'Credencial de comanda inválida.' });
    return;
  }

  const orderCode = (req.body as { id_pedido?: unknown } | null)?.id_pedido;
  if (typeof orderCode !== 'string' || !orderCode.trim() || orderCode.length > 120) {
    res.status(400).json({ error: 'Falta un id_pedido válido.' });
    return;
  }

  try {
    const pool = await poolDeNeon();
    if (!pool) {
      res.status(503).json({ error: 'Base de pedidos sin configurar.' });
      return;
    }
    const { rows } = await pool.query(
      `select id from public.pedidos
       where id_pedido = $1 and tipo_entrega = 'mesa' and estado = 'lista_para_preparar'
       limit 1`,
      [orderCode],
    );
    if (!rows.length) {
      res.status(404).json({ error: 'Comanda de mesa lista para preparar no encontrada.' });
      return;
    }

    const push = await enviarAvisoPushCocina(String(rows[0].id));
    if (!push?.barra || !push.cocina || push.fallidas) {
      res.status(503).json({ error: 'Aviso incompleto.', push });
      return;
    }
    res.status(200).json({ push });
  } catch {
    res.status(503).json({ error: 'No se pudo comprobar la comanda.' });
  }
}

