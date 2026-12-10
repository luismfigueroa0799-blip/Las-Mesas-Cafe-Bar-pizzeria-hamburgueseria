import { useEffect, useState } from 'react';
import './repartidor.css';

type Pedido = { codigo: string; direccion: string | null; estado: 'en_reparto' | 'entregado' };

export default function Repartidor() {
  const [pedido, setPedido] = useState<Pedido | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const permiso = window.location.hash.slice(1);

  async function actualizar(accion: 'ver' | 'entregar', signal?: AbortSignal) {
    if (!/^[a-f0-9]{64}$/.test(permiso)) { setError('Abre el enlace privado que te dio Barra.'); return; }
    setOcupado(true);
    setError('');
    try {
      const respuesta = await fetch('/api/admin-productos?vista=repartidor', {
        method: 'POST', cache: 'no-store', signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion, permiso }),
      });
      const datos = await respuesta.json();
      if (!respuesta.ok) throw new Error(datos.error || 'No se pudo abrir el reparto.');
      setPedido(datos.pedido);
    } catch (fallo) {
      if (!signal?.aborted) setError(fallo instanceof Error ? fallo.message : 'No se pudo conectar.');
    } finally {
      if (!signal?.aborted) setOcupado(false);
    }
  }

  useEffect(() => {
    const control = new AbortController();
    void actualizar('ver', control.signal);
    return () => control.abort();
  }, [permiso]);

  return <main className="repartidor">
    <header><span>Las Mesas Café Bar</span><h1>Repartidor</h1></header>
    {error && <p role="alert">{error}</p>}
    {ocupado && <p role="status">Actualizando pedido…</p>}
    {pedido && <article>
      <h2>Pedido {pedido.codigo}</h2>
      <p>{pedido.estado === 'entregado' ? 'Entregado' : 'En reparto'}</p>
      {pedido.estado === 'en_reparto' && <>
        <h3>Destino</h3>
        <p>{pedido.direccion || 'Consulta la dirección con Barra.'}</p>
        {pedido.direccion && <a href={'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(pedido.direccion)} target="_blank" rel="noreferrer">Abrir ruta</a>}
        <button type="button" disabled={ocupado} onClick={() => void actualizar('entregar')}>Marcar entregado</button>
      </>}
    </article>}
  </main>;
}
