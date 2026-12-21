// Módulo sin dependencias del servidor, compartido con el selector de reservas.
const reloj = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Atlantic/Canary', calendar: 'gregory', numberingSystem: 'latn',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function local(instante: Date) {
  const partes = Object.fromEntries(reloj.formatToParts(instante).map(p => [p.type, p.value]));
  return {
    fecha: partes.year + '-' + partes.month + '-' + partes.day,
    hora: partes.hour + ':' + partes.minute,
  };
}

export function hoyCanarias(ahora = new Date()): string {
  return local(ahora).fecha;
}

// WET primero. En el solapamiento elegimos la segunda ocurrencia (UTC+00).
export function instanteCanario(fecha: string, hora: string) {
  const referencia = Date.parse(fecha + 'T' + hora + ':00Z');
  if (!Number.isFinite(referencia)) return null;
  const opciones = [0, 60].filter(minutos => {
    const valor = local(new Date(referencia - minutos * 60_000));
    return valor.fecha === fecha && valor.hora === hora;
  });
  if (!opciones.length) return null;
  const offset = opciones[0] === 0 ? '+00:00' : '+01:00';
  return { fechaHora: fecha + 'T' + hora + ':00' + offset, zonaHoraria: 'Atlantic/Canary',
    avisoHorario: opciones.length === 2 ? 'Por el cambio de hora, las ' + hora + ' corresponden a la segunda vez que el reloj marca esa hora en Canarias (WET, UTC+0).' : '' };
}
export function existeHoraCanaria(fecha: string, hora: string): boolean {
  return !!instanteCanario(fecha, hora);
}
