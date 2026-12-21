import { Redirect } from 'wouter';
import Repartidor from './Repartidor';
import Inventario from '@/admin/Inventario';
import CelebracionesAdmin from '@/admin/CelebracionesAdmin';
import ReservasAdmin from '@/admin/ReservasAdmin';
import GestionOpciones from '@/admin/GestionOpciones';
import Cocina from '@/admin/Cocina';
import JornadaDiaria from '@/admin/JornadaDiaria';
import HistorialFacturas from '@/admin/HistorialFacturas';
import Camarero, { ComandasPanel } from '@/admin/Camarero';
import Barra from '@/admin/Barra';
import Login from '@/admin/Login';
import PanelAcceso from '@/admin/PanelAcceso';
import '../admin.css';

export default function Paneles({ rutaActual }: { rutaActual: string }) {
  const esRutaLogin = rutaActual === '/login';
  const esRutaVinculacion = rutaActual === '/admin/vincular';
  const esRutaOpciones = rutaActual === '/admin/opciones';
  const esRutaCelebracionesAdmin = rutaActual === '/admin/celebraciones';
  const esRutaReservasAdmin = rutaActual === '/admin/reservas';
  const esRutaCocina = rutaActual === '/admin/cocina';
  const esRutaBarra = rutaActual === '/admin/barra';
  if (esRutaLogin) return <Login />;
  if (esRutaVinculacion) {
    const panel = new URLSearchParams(window.location.search).get('panel');
    if (panel === 'camarero') return <Redirect to="/camarero" replace />;
    const destino = panel === 'barra' ? '/admin/barra' : '/admin/cocina';
    return <Login destino={destino} />;
  }
  if (rutaActual === '/camarero') return <Camarero />;
  if (rutaActual === '/admin/facturas') return <PanelAcceso panel="admin"><HistorialFacturas /></PanelAcceso>;
  if (rutaActual === '/admin/jornada') return <PanelAcceso panel="admin"><JornadaDiaria /></PanelAcceso>;
  if (rutaActual === '/admin/comandas') return <PanelAcceso panel="admin"><ComandasPanel panel="admin" independiente /></PanelAcceso>;
  if (rutaActual === '/admin/cocina-gestion') return <PanelAcceso panel="admin"><Cocina gestion /></PanelAcceso>;
  if (esRutaCocina) return <PanelAcceso panel="cocina"><Cocina /></PanelAcceso>;
  if (rutaActual === '/admin/repartidor') return <Repartidor />;
  if (esRutaBarra) return <PanelAcceso panel="barra"><Barra /></PanelAcceso>;
  if (esRutaCelebracionesAdmin) return <PanelAcceso panel="admin"><CelebracionesAdmin /></PanelAcceso>;
  if (esRutaReservasAdmin) return <PanelAcceso panel="admin"><ReservasAdmin /></PanelAcceso>;
  if (esRutaOpciones) return <PanelAcceso panel="admin"><GestionOpciones /></PanelAcceso>;
  return <PanelAcceso panel="admin"><Inventario /></PanelAcceso>;
}
