import { useEffect, useState } from 'react';
import type { TipoPedido } from '../../api/_pedido-operativo';
export type FiltroTipoPanel = 'todos' | TipoPedido;
const destinoComandas = '#comandas-camarero';
export const muestraComandasDeMesa = (tipo:FiltroTipoPanel) => tipo === 'todos' || tipo === 'mesa';
export const filtroTipoInicial = (hash:string):FiltroTipoPanel => hash === destinoComandas ? 'mesa' : 'todos';

export function useFiltroMesas(){
  const [tipo,setTipo]=useState<FiltroTipoPanel>(()=>filtroTipoInicial(window.location.hash));
  useEffect(()=>{
    const mostrarDesdeAviso=()=>{if(window.location.hash===destinoComandas)setTipo('mesa');};
    window.addEventListener('hashchange',mostrarDesdeAviso);
    return ()=>window.removeEventListener('hashchange',mostrarDesdeAviso);
  },[]);
  const seleccionar=(siguiente:FiltroTipoPanel)=>{
    if(siguiente!=='mesa'&&window.location.hash===destinoComandas){
      window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search);
    }
    setTipo(siguiente);
  };
  return [tipo,seleccionar] as const;
}
