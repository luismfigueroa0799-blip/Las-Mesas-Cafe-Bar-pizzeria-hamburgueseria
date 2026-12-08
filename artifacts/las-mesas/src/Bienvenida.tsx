import { useLayoutEffect, useRef, useState } from 'react';
import './bienvenida.css';

const CLAVE = 'las-mesas:bienvenida-v1';
const LOGO = '/assets/bienvenida-las-mesas.webp';

export default function Bienvenida({ ruta }: { ruta: string }) {
  const rutaInicial = useRef(ruta);
  const inicio = useRef(false);
  const [mostrar, setMostrar] = useState(false);

  useLayoutEffect(() => {
    if (rutaInicial.current !== '/' || window.location.pathname !== '/' ||
      window.location.search || window.location.hash ||
      document.visibilityState !== 'visible' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    try {
      if (!inicio.current && sessionStorage.getItem(CLAVE)) return;
      sessionStorage.setItem(CLAVE, '1');
      inicio.current = true;
    } catch {
      return; // Si no se puede respetar «una vez», no se muestra.
    }

    setMostrar(true);
    const ocultar = () => setMostrar(false);
    const tiempo = window.setTimeout(ocultar, 1800);
    window.addEventListener('pagehide', ocultar);
    return () => {
      window.clearTimeout(tiempo);
      window.removeEventListener('pagehide', ocultar);
    };
  }, []);

  if (!mostrar || ruta !== '/') return null;
  return (
    <div className="lm-bienvenida" aria-hidden="true" data-testid="bienvenida-las-mesas"
      onAnimationEnd={(event) => {
        if (event.currentTarget === event.target) setMostrar(false);
      }}>
      <div className="lm-bienvenida-marca">
        <svg className="lm-bienvenida-arcos" viewBox="0 0 360 254" focusable="false">
          <path pathLength="100" d="M66 38C15 75 13 168 65 212" />
          <path pathLength="100" d="M294 38C345 75 347 168 295 212" />
        </svg>
        <img src={LOGO} alt="" width="560" height="391" decoding="async" fetchPriority="low"
          onError={() => setMostrar(false)} />
      </div>
    </div>
  );
}
