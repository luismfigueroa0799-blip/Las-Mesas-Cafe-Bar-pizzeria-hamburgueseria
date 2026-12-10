import { useEffect, useState } from 'react';
import './admin/repartidor.css';

const pasos = ['Confirmado', 'En preparación', 'En reparto', 'Entregado'];
const indice: Record<string, number> = { pendiente: 0, confirmado: 0, preparando: 1, listo: 1, en_reparto: 2, entregado: 3 };

export default function SeguimientoPedido() {
  const [pedido, setPedido] = useState<{ codigo: string; estado: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const session = window.location.hash.slice(1);
    if (!/^cs_[A-Za-z0-9_]+$/.test(session)) {
      setError('Abre el enlace de seguimiento de tu pedido.');
      return;
    }

    const control = new AbortController();
    let siguiente: number | undefined;
    async function consultar() {
      try {
        const respuesta = await fetch('/api/pedido?vista=seguimiento', {
          method: 'POST', cache: 'no-store', signal: control.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_id: session }),
        });
        const datos = await respuesta.json();
        if (!respuesta.ok) throw new Error(datos.error || 'No se pudo actualizar el pedido.');
        setPedido(datos);
        setError('');
        if (datos.estado === 'entregado') return;
      } catch (fallo) {
        if (control.signal.aborted) return;
        setError(fallo instanceof Error ? fallo.message : 'Conexión interrumpida.');
      }
      if (!control.signal.aborted) siguiente = window.setTimeout(consultar, 15000);
    }
    void consultar();
    return () => { control.abort(); window.clearTimeout(siguiente); };
  }, []);

  const actual = pedido ? (indice[pedido.estado] ?? 0) : 0;
  return <main className="repartidor">
    <header><span>Las Mesas Café Bar</span><h1>Seguir mi pedido</h1></header>
    {error && <p role="status">{error}</p>}
    {!pedido && !error && <p role="status">Consultando tu pedido…</p>}
    {pedido && <article style={{ borderTop: '4px solid #a77942' }}>
      <h2>Pedido {pedido.codigo}</h2>
      <p aria-live="polite"><strong>{pasos[actual]}</strong></p>
      <ol>{pasos.map((paso, index) =>
        <li key={paso} aria-current={index === actual ? 'step' : undefined}
          style={{ padding: '0.65rem 0', fontWeight: index === actual ? 700 : 400 }}>
          {paso}{index < actual ? ' ✓' : ''}
        </li>)}</ol>
    </article>}
  </main>;
}
