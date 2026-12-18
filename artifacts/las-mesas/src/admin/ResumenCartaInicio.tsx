import { useEffect, useState } from 'react';
import { CalendarClock, ClipboardList, CreditCard, ShieldCheck } from 'lucide-react';

type Station = { panel: string; vinculados: number; ultima: string | null };
type Inicio = { reservas: number | null; dispositivos: Station[] | null };
type Caja = { pendienteEfectivo: number; cobrado: number };
const fmt = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
const fecha = new Intl.DateTimeFormat('es-ES', { timeZone: 'Atlantic/Canary', dateStyle: 'full' });
const dinero = (c: unknown) => typeof c === 'number' && Number.isFinite(c) ? fmt.format(c / 100) : 'Sin datos';
function actividad(d: Station | undefined, conocida: boolean) {
  if (!conocida) return 'Estado no disponible';
  if (!d?.vinculados) return 'Sin vincular';
  if (!d.ultima || !Number.isFinite(Date.parse(d.ultima))) return 'Vinculado · sin actividad registrada';
  const m = Math.max(0, Math.floor((Date.now() - Date.parse(d.ultima)) / 60000));
  if (m < 1) return 'Última actividad hace menos de un minuto';
  if (m < 60) return 'Última actividad hace ' + m + ' min';
  return 'Última actividad: ' + new Intl.DateTimeFormat('es-ES', { timeZone:'Atlantic/Canary', dateStyle:'short', timeStyle:'short' }).format(new Date(d.ultima));
}

export default function ResumenCartaInicio({ token, onDispositivos }: { token: string; onDispositivos: () => void }) {
  const [caja, setCaja] = useState<Caja | null>(null);
  const [inicio, setInicio] = useState<Inicio | null>(null);
  const [intento, setIntento] = useState(0);
  const [cargando, setCargando] = useState(true);
  useEffect(() => {
    const ctrl = new AbortController();
    const req = async (vista: string) => {
      const r = await fetch('/api/admin-productos?vista=' + vista, { credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal, headers: { Authorization: 'Bearer ' + token } });
      if (!r.ok) return null;
      return r.json();
    };
    void Promise.allSettled([req('jornada'), req('panel-resumen')]).then(([a,b]) => {
      if (ctrl.signal.aborted) return;
      setCaja(a.status === 'fulfilled' ? a.value?.resumen ?? null : null);
      setInicio(b.status === 'fulfilled' ? b.value : null);
      setCargando(false);
    });
    return () => ctrl.abort();
  }, [token, intento]);

  return <section className="lm-hoy" aria-labelledby="lm-hoy-titulo">
    <div className="lm-hoy-cabecera"><div><p className="lm-panel-kicker">Centro de operaciones</p><h2 id="lm-hoy-titulo">Servicio de hoy</h2><p>{fecha.format(new Date())}</p></div><button type="button" className="admin-boton admin-boton-claro" disabled={cargando} onClick={() => {setCargando(true); setIntento(i => i + 1);}}>Actualizar resumen</button></div>
    <div className="lm-hoy-tarjetas">
      <a className="lm-hoy-tarjeta lm-hoy-pendiente" href="/admin/jornada"><span>Efectivo por cobrar en barra</span><strong>{cargando ? '…' : dinero(caja?.pendienteEfectivo)}</strong><small>Ir a Caja →</small></a>
      <a className="lm-hoy-tarjeta lm-hoy-cobrado" href="/admin/jornada"><span>Cobrado en la jornada</span><strong>{cargando ? '…' : dinero(caja?.cobrado)}</strong><small>Ver cierre del día →</small></a>
      <a className="lm-hoy-tarjeta" href="/admin/reservas"><span>Reservas de hoy</span><strong>{cargando ? '…' : typeof inicio?.reservas === 'number' ? inicio.reservas : 'Sin datos'}</strong><small>Abrir agenda →</small></a>
    </div>
    <div className="lm-hoy-dispositivos">
      <h3>Barra y Cocina</h3><button type="button" className="admin-boton admin-boton-claro" onClick={onDispositivos}><ShieldCheck size={16}/> Ver dispositivos</button>
    </div>
    <div className="lm-hoy-estaciones">
      {(['barra','cocina'] as const).map(panel => {
        const d = inicio?.dispositivos?.find(x => x.panel === panel);
        return <a key={panel} className="lm-hoy-estacion" href={panel === 'cocina' ? '/admin/cocina-gestion' : '/admin/barra'}><ClipboardList size={23}/><div><strong>{panel === 'barra' ? 'Barra' : 'Cocina'}</strong><span>{cargando ? 'Consultando actividad…' : actividad(d, Array.isArray(inicio?.dispositivos))}</span></div></a>;
      })}
    </div>
    <div className="lm-hoy-dispositivos"><h3>Accesos de gestión</h3></div>
    <div className="lm-hoy-gestion"><a href="/admin/jornada"><CreditCard size={16}/> Caja y cierre</a><a href="/admin/facturas"><CreditCard size={16}/> Facturas</a><a href="/admin/reservas"><CalendarClock size={16}/> Reservas</a></div>
  </section>;
}
