import { createHmac } from 'node:crypto';

const secreto = process.env.CASH_TABLE_QR_SECRET;
const origen = process.argv[2];
const mesa = process.argv[3];
if (!secreto || secreto.length < 32 || !origen || (mesa && !/^[1-9]$/.test(mesa))) {
  console.error('Define CASH_TABLE_QR_SECRET en el entorno local y ejecuta: node scripts/qr-efectivo-mesas.mjs https://TU-WEB [mesa 1-9]');
  process.exit(1);
}
const url = new URL(origen);
if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Usa la URL HTTPS de la web de pedidos.');
for (const n of mesa ? [Number(mesa)] : Array.from({ length: 9 }, (_, i) => i + 1)) {
  const firma = createHmac('sha256', secreto).update(`las-mesas:efectivo:v1:${n}`).digest('hex');
  url.searchParams.set('mesa', String(n));
  url.hash = 'efectivo=' + firma;
  console.log(`Mesa ${n}: ${url.href}`);
}
