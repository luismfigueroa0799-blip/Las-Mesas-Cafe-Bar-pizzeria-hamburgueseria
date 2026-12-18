import InstalarPanel from '@/admin/InstalarPanel';
import { useEffect, useState, type ReactNode } from 'react';
import { LoaderCircle, ShieldAlert } from 'lucide-react';
import Login, { borrarToken, guardarToken, leerToken } from '@/admin/Login';

type Panel = 'admin' | 'barra' | 'cocina';

const TITULOS: Record<Panel, string> = {
  admin: 'Administración',
  barra: 'Barra',
  cocina: 'Cocina',
};

export default function PanelAcceso({ panel, children }: { panel: Panel; children: ReactNode }) {
  const [estado, setEstado] = useState<'cargando' | 'sin-sesion' | 'permitido' | 'denegado' | 'dispositivo' | 'reintentar'>('cargando');
  const [aviso, setAviso] = useState('');
  const [reintento, setReintento] = useState(0);
  const destino = typeof window === 'undefined' ? '/admin/inventario' : window.location.pathname;

  useEffect(() => {
    let vigente = true;
    const verificar = () => fetch(`/api/admin-login?panel=${encodeURIComponent(panel)}`, { cache: 'no-store', credentials: 'same-origin' });
    verificar().then(async (primera) => {
        let response = primera;
        if (panel === 'admin' && primera.status === 401 && leerToken() === 'cookie-session') {
          // Una petición anterior puede estar terminando la renovación en paralelo.
          await new Promise(resolve => setTimeout(resolve, 350));
          if (!vigente) return;
          response = await verificar();
        }
        const data = await response.json().catch(() => ({}));
        if (!vigente) return;
        if (response.status === 403 && data.device_required && data.role === panel) {
          setAviso(data.error ?? 'Este dispositivo necesita autorización de Administración.');
          setEstado('dispositivo');
          return;
        }
        if (panel === 'admin' && ((!response.ok && response.status !== 401 && response.status !== 403) || (response.ok && !data.role))) {
          setAviso('No se pudo comprobar la sesión. Tu sesión no se ha cerrado.');
          setEstado('reintentar');
          return;
        }
        if (!response.ok || !data.role) {
          const sesionAnterior = panel === 'admin' && leerToken() === 'cookie-session';
          if (panel === 'admin') borrarToken();
          setAviso(sesionAnterior ? 'La sesión ha caducado. Inicia sesión para continuar.' : '');
          setEstado('sin-sesion');
          return;
        }
        const permitido = data.role === 'admin' || data.role === panel;
        if (!permitido) {
          if (panel === 'admin') borrarToken();
          setAviso(`Esta cuenta no puede entrar en ${TITULOS[panel]}. Inicia sesión con la cuenta autorizada para ese panel.`);
          setEstado('denegado');
          return;
        }
        if (panel === 'admin') guardarToken('cookie-session');
        setEstado('permitido');
      })
      .catch(() => {
        if (!vigente) return;
        setAviso('No se pudo comprobar la sesión. Comprueba la conexión e inténtalo de nuevo.');
        setEstado(panel === 'admin' ? 'reintentar' : 'sin-sesion');
      });

    return () => { vigente = false; };
  }, [panel, reintento]);

  if (estado === 'permitido') return <>{children}</>;
  if (estado === 'reintentar') return <div className="admin-login"><div className="admin-card admin-card-corta"><h1>No se pudo comprobar el acceso</h1><p role="status">{aviso}</p><button className="admin-boton" onClick={() => {setEstado('cargando');setReintento(n => n + 1);}} type="button">Reintentar</button></div></div>;
  // En iPad el icono puede tener una cookie distinta de Safari. Vincular en el mismo URL conserva el contexto instalado.
  if (panel === 'cocina' && estado === 'dispositivo') {
    return <Login destino="/admin/cocina" aviso="Autoriza esta app de Cocina con un código nuevo. No se quitará la vinculación que ya funciona en Safari." />;
  }
  if (panel !== 'admin' && estado !== 'cargando') {
    return (
      <div className="admin-login" role="status" aria-live="polite">
        <div className="admin-card admin-card-corta">
          <ShieldAlert size={24} aria-hidden="true" />
          <span className="admin-eyebrow">Acceso restringido</span>
          <h1>Dispositivo no autorizado</h1>
          <p>Este dispositivo no está vinculado a {TITULOS[panel]}. No se pueden mostrar los pedidos desde este enlace.</p>
          {panel === 'barra' && <InstalarPanel panel="barra" className="admin-boton admin-boton-claro" />}
        </div>
      </div>
    );
  }
  if (estado === 'sin-sesion' || estado === 'denegado' || estado === 'dispositivo') return <Login destino={destino} aviso={aviso} />;

  return (
    <div className="admin-login" role="status" aria-live="polite">
      <div className="admin-card admin-card-corta">
        <LoaderCircle className="animate-spin" size={24} aria-hidden="true" />
        <p>Comprobando acceso al panel…</p>
        <ShieldAlert size={16} aria-hidden="true" />
      </div>
    </div>
  );
}
