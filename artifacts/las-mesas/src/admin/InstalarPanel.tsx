import './InstalarPanel.css';
import { useState } from 'react';
import { Download, X } from 'lucide-react';

declare global {
  interface Window {
    lasMesasPwa?: {
      sync: () => void;
      takePrompt: (panel: 'admin' | 'barra' | 'camarero' | 'web') => null | { prompt: () => Promise<unknown> };
    };
  }
}

export default function InstalarPanel({ panel, className }: { panel: 'admin' | 'barra' | 'camarero' | 'web'; className?: string }) {
  const [mostrar, setMostrar] = useState(false);
  const nombre = panel === 'web' ? 'Las Mesas' : panel === 'admin' ? 'Administración' : panel === 'barra' ? 'Barra' : 'Camarero';
  const instalado = window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone;
  if (instalado) return null;

  async function instalar() {
    const prompt = window.lasMesasPwa?.takePrompt(panel);
    if (!prompt) {
      setMostrar(!mostrar);
      return;
    }
    try { await prompt.prompt(); }
    catch { setMostrar(true); }
  }

  return <>
    <button className={className} type="button" aria-expanded={mostrar} onClick={() => void instalar()}>
      <Download size={16} aria-hidden="true" /><span>Instalar {nombre}</span>
    </button>
    {mostrar && <div role="region" aria-label={`Cómo instalar ${nombre}`} className="lm-ayuda-instalar">
      <button type="button" aria-label="Cerrar instrucciones de instalación" onClick={() => setMostrar(false)}><X size={16} aria-hidden="true" /></button>
      <p><strong>Android con Chrome</strong>: toca ⋮ → Añadir a pantalla de inicio → Instalar, si se ofrece.</p>
      <p><strong>iPhone o iPad con Safari</strong>: toca Compartir → Añadir a pantalla de inicio. Si aparece «Abrir como app web», actívalo.</p>
      <p><strong>Windows</strong>: en Edge o Chrome, busca Instalar en el menú del navegador.</p>
    </div>}
  </>;
}
