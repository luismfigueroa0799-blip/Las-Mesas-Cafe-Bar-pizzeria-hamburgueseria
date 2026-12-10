export type TipoPedido = 'mesa'|'recogida'|'domicilio'|'sin-tipo';
export type EstadoOperativo = 'pendiente'|'confirmado'|'preparando'|'listo'|'servido'|'en_reparto'|'entregado';
export type PedidoOperativo = {tipoEntrega?:unknown;mesa?:unknown;estadoCocina?:string;requiereCocina:boolean;requiereBarra:boolean;barraLista:boolean};

export function tipoPedido(p:{tipoEntrega?:unknown;mesa?:unknown}):TipoPedido {
  const tipo=String(p.tipoEntrega??'').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[-\s]+/g,'_');
  if(tipo==='mesa')return 'mesa';
  if(['recogida','recogida_en_local','recogida_local','recoger_en_local','recoger','pickup','takeaway'].includes(tipo))return 'recogida';
  if(['domicilio','a_domicilio','envio_a_domicilio','entrega_a_domicilio','delivery'].includes(tipo))return 'domicilio';
  return /^(?:mesa\s*)?0*[1-9]\d*$/i.test(String(p.mesa??'').trim())?'mesa':'sin-tipo';
}
export const TIPOS_PEDIDO:Record<TipoPedido,string> = {mesa:'Mesa',recogida:'Recogida en local',domicilio:'A domicilio','sin-tipo':'Tipo sin indicar'};
export function etiquetaTipo(p:{tipoEntrega?:unknown;mesa?:unknown}):string{
  const tipo=tipoPedido(p);
  const mesa=String(p.mesa??'').trim().replace(/^mesa\s*/i,'');
  return tipo==='mesa'&&/^0*[1-9]\d*$/.test(mesa)?`Mesa ${Number(mesa)}`:TIPOS_PEDIDO[tipo];
}
export const finalizado=(e?:string)=>e==='servido'||e==='entregado';
export function estadoPedido(p:PedidoOperativo):string {
  const estado=p.estadoCocina||'pendiente';
  if(finalizado(estado)||estado==='en_reparto')return estado;
  if(!p.requiereCocina&&p.requiereBarra)return p.barraLista?'listo':'pendiente';
  if(estado==='listo'&&p.requiereBarra&&!p.barraLista)return 'preparando';
  return estado;
}
export function accionCocina(p:PedidoOperativo):{estado:EstadoOperativo;texto:string}|null {
  const e=p.estadoCocina||'pendiente';
  if(finalizado(e))return null;
  if(e==='en_reparto')return null;
  if(estadoPedido(p)==='listo'){
    return tipoPedido(p)==='mesa' ? {estado:'servido',texto:'Marcar servido'} : null;
  }
  if(!p.requiereCocina)return null;
  if(e==='pendiente')return {estado:'confirmado',texto:'Confirmar pedido'};
  if(e==='confirmado')return {estado:'preparando',texto:'Empezar preparación'};
  if(e==='preparando')return {estado:'listo',texto:'Marcar comida lista'};
  return null;
}
export function etiquetaEstado(e:string,p:{tipoEntrega?:unknown;mesa?:unknown}){
  if(e==='entregado'&&tipoPedido(p)==='recogida')return 'Recogido';
  return ({pendiente:'Pendiente',confirmado:'Confirmado',preparando:'En preparación',listo:'Listo',servido:'Servido',en_reparto:'En reparto',entregado:'Entregado'} as Record<string,string>)[e]??'Pendiente';
}

export function accionBarra(p:PedidoOperativo):{estado:EstadoOperativo;texto:string}|null {
  const tipo=tipoPedido(p);
  if(tipo==='domicilio'&&p.estadoCocina==='en_reparto')return {estado:'entregado',texto:'Marcar entregado'};
  if(estadoPedido(p)!=='listo')return null;
  if(tipo==='domicilio')return {estado:'en_reparto',texto:'Sale a reparto'};
  if(tipo==='recogida')return {estado:'entregado',texto:'Entregado al cliente'};
  return null;
}
