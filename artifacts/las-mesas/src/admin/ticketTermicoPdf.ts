import type { DatosTicketBarra } from './TicketBarra';

const puntos = (mm: number) => mm * 72 / 25.4;
const ancho = puntos(80);
const margen = puntos(4);
const util = ancho - 2 * margen;
const eur = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
const euros = (n: number | null) => n === null || !Number.isFinite(n) ? '—' : eur.format(n).replace('€', 'EUR');
const especiales = new Map(Array.from('€\u0000‚ƒ„…†‡ˆ‰Š‹Œ\u0000Ž\u0000\u0000‘’“”•–—˜™š›œ\u0000žŸ').map((c, i) => [c, 128 + i]));
const texto = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();

function literal(s: string) {
  return '(' + Array.from(s, c => {
    const n = especiales.get(c) ?? c.charCodeAt(0);
    const b = n >= 32 && n <= 255 ? n : 63;
    return b < 127 && b !== 40 && b !== 41 && b !== 92 ? String.fromCharCode(b) : '\\' + b.toString(8).padStart(3, '0');
  }).join('') + ')';
}

function partir(s: string, limite: number): string[] {
  const partes: string[] = [];
  let resto = Array.from(texto(s));
  while (resto.length > limite) {
    const corte = Math.max(resto.slice(0, limite + 1).lastIndexOf(' '), 0) || limite;
    partes.push(resto.slice(0, corte).join(''));
    resto = resto.slice(corte);
    while (resto[0] === ' ') resto.shift();
  }
  if (resto.length) partes.push(resto.join(''));
  return partes;
}

/** One PDF page with a real 80 mm MediaBox, not an A4 document cropped by the printer. */
function datosPdf(ticket: DatosTicketBarra): string {
  let y = 16;
  const ops: ((alto: number) => string)[] = [];
  const escribir = (s: string, tam: number, x: number, negrita = false) => {
    const pos = y;
    ops.push(alto => 'BT /' + (negrita ? 'B' : 'F') + ' ' + tam + ' Tf 1 0 0 1 ' + x.toFixed(2) + ' ' + (alto - pos).toFixed(2) + ' Tm ' + literal(s) + ' Tj ET');
  };
  const linea = (s: string, tam = 10, posicion: 'centro' | 'izquierda' = 'centro', negrita = false) => {
    for (const l of partir(s, Math.floor(util / (.6 * tam)))) {
      escribir(l, tam, posicion === 'centro' ? (ancho - Array.from(l).length * .6 * tam) / 2 : margen, negrita);
      y += tam + 3;
    }
  };
  const divisor = () => {
    const pos = y - 4;
    ops.push(alto => '0.5 w ' + margen.toFixed(2) + ' ' + (alto - pos).toFixed(2) + ' m ' + (ancho - margen).toFixed(2) + ' ' + (alto - pos).toFixed(2) + ' l S');
    y += 6;
  };
  const columnas = (izq: string, der: string, tam: number, negrita = false) => {
    const xDerecha = ancho - margen - Array.from(der).length * .6 * tam;
    const lineas = partir(izq, Math.max(8, Math.floor((xDerecha - margen - 8) / (.6 * tam))));
    escribir(der, tam, xDerecha, negrita);
    for (const l of lineas) { escribir(l, tam, margen, negrita); y += tam + 3; }
  };
  linea('LAS MESAS · CAFÉ & BAR', 12, 'centro', true);
  linea(ticket.servicio, 15, 'centro', true);
  linea('Pintor Antonio Padrón, 59 · Las Mesas Bajas', 9);
  linea('928 896 097', 9);
  linea('Ticket ' + ticket.referencia + ' · ' + ticket.momento, 9);
  if (ticket.origen) linea('Origen: ' + ticket.origen, 10);
  for (const d of ticket.datos ?? []) linea(d.etiqueta + ': ' + d.valor, 9, 'izquierda');
  divisor();
  columnas('Producto / cantidad', 'Importe', 10, true);
  for (const l of ticket.lineas) {
    columnas(l.cantidad + ' × ' + l.nombre, euros(l.subtotal), 11, true);
    linea(euros(l.precio) + ' / ud.', 9, 'izquierda');
    if (l.opciones.length) linea(l.opciones.join(' · '), 9, 'izquierda');
    if (l.nota) linea('Nota: ' + l.nota, 9, 'izquierda');
    y += 3;
  }
  divisor();
  columnas('TOTAL', euros(ticket.total), 13, true);
  if (ticket.pago) linea(ticket.pago, 11, 'centro', true);
  linea('Ticket de pedido · No es factura fiscal', 9);
  // Leave room between the footer and the physical cutter on thermal printers.
  const alto = Math.ceil(y + puntos(22));
  const stream = '0 g 0 G\n' + ops.map(op => op(alto)).join('\n') + '\n';
  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + ancho.toFixed(3) + ' ' + alto + '] /Resources << /Font << /F 4 0 R /B 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
  ];
  let pdf = '%PDF-1.4\n';
  const posiciones: number[] = [];
  objetos.forEach((obj, i) => { posiciones.push(pdf.length); pdf += (i + 1) + ' 0 obj\n' + obj + '\nendobj\n'; });
  const xref = pdf.length;
  pdf += 'xref\n0 ' + (objetos.length + 1) + '\n0000000000 65535 f \n' + posiciones.map(p => String(p).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' + (objetos.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return pdf;
}

/** The archive and the Epson job use exactly the same bytes. */
export function ticketTermicoPdf(ticket: DatosTicketBarra): Blob {
  return new Blob([datosPdf(ticket)], { type: 'application/pdf' });
}

/** Hand the receipt to the installed Epson app, not an external server or PDF viewer. */
export function enlaceImpresionEpson(ticket: DatosTicketBarra, regreso: string): string | null {
  const params = [
    ['ver', '1'],
    ['data-type', 'pdf'],
    ['data', btoa(datosPdf(ticket))],
    ['fit-to-width', 'yes'],
    ['paper-width', '80'],
    ['printable-width', '72'],
    ['cut', 'feed'],
    ['drawer-open', 'no'],
    ['error-dialog', 'yes'],
    ['success', regreso],
  ];
  const consulta = params.map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  if (consulta.length > 190_000) return null;
  return 'intent://tmprintassistant.epson.com/print?' + consulta +
    '#Intent;scheme=tmprintassistant;package=com.epson.tmassistant;end';
}
