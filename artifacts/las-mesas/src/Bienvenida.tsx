import { useEffect, useRef } from 'react';

const CLAVE = 'las-mesas:bienvenida-v1';

// Anima el logo que ya está en la cabecera; la portada permanece visible.
export default function Bienvenida({ ruta }: { ruta: string }) {
  const rutaInicial = useRef(ruta);

  useEffect(() => {
    if (rutaInicial.current !== '/' || window.location.pathname !== '/' ||
      window.location.search || window.location.hash ||
      document.visibilityState !== 'visible' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const logo = document.querySelector<HTMLElement>('.site-header .brand-seal');
    if (!logo || typeof logo.animate !== 'function') return;
    let animacion: Animation | undefined;
    let segundo = 0;
    const primero = window.requestAnimationFrame(() => {
      segundo = window.requestAnimationFrame(() => {
        if (window.location.pathname !== '/' || document.visibilityState !== 'visible') return;
        try {
          if (sessionStorage.getItem(CLAVE)) return;
          sessionStorage.setItem(CLAVE, '1');
        } catch {
          return;
        }
        animacion = logo.animate(
          [{ transform: 'scale(.9)', opacity: .8 }, { transform: 'scale(1)', opacity: 1 }],
          { duration: 280, easing: 'ease-out' },
        );
      });
    });
    return () => {
      window.cancelAnimationFrame(primero);
      window.cancelAnimationFrame(segundo);
      animacion?.cancel();
    };
  }, []);

  return null;
}
