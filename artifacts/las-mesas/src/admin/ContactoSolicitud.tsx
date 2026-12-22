/** Los datos antiguos o sin formato reconocible siguen visibles, sin enlace. */
export function enlaceContacto(valor: string): string | undefined {
  const texto = valor.trim();
  if (/^[^\s@<>?&#%:,;/"\\]+@(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i.test(texto)) {
    const [usuario, dominio] = texto.split('@');
    return 'mailto:' + encodeURIComponent(usuario) + '@' + dominio;
  }
  if (!/^\+?[0-9 ().-]+$/.test(texto)) return undefined;
  const numero = texto.replace(/[ ().-]/g, '');
  if (/^\+?\d{8,15}$/.test(numero)) return 'tel:' + numero;
  return undefined;
}

export function ContactoSolicitud({valor}: {valor: string | null}) {
  const texto = typeof valor === 'string' ? valor : '';
  const href = enlaceContacto(texto);
  return href ? <a href={href}><bdi>{texto}</bdi></a> : <bdi>{texto}</bdi>;
}
