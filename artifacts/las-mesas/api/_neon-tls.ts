// Usar una sola fuente de opciones TLS: pg interpreta sslmode desde la URL.
export function conexionTLS(valor: string): string {
  let url: URL;
  try {
    url = new URL(valor);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) throw Error();
  } catch {
    // El error original de URL puede incluir credenciales.
    throw new Error('Configuracion de PostgreSQL no valida');
  }
  const opciones = url.searchParams;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase())
    && !opciones.has('host') && !opciones.has('hostaddr')
    && !process.env.VERCEL && process.env.NODE_ENV !== 'production';
  const sinTLS = local && opciones.get('sslmode') === 'disable';
  opciones.delete('ssl');
  opciones.set('sslmode', sinTLS ? 'disable' : 'verify-full');
  return url.href;
}
