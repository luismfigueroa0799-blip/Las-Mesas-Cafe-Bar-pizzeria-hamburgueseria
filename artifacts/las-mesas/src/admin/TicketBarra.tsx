import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Printer, X } from 'lucide-react';
import { ticketTermicoPdf } from './ticketTermicoPdf';

export type LineaTicket = { nombre: string; cantidad: number; precio: number | null; subtotal: number | null; opciones: string[]; nota?: string };
export type DatosTicketBarra = { referencia: string; momento: string; servicio: string; origen?: 'Cliente' | 'Camarero'; lineas: LineaTicket[]; total: number | null; pago?: string; datos?: { etiqueta: string; valor: string }[] };
const eur = new Intl.NumberFormat('es-ES',{style:'currency',currency:'EUR'});
const importe = (n: number | null) => n === null || !Number.isFinite(n) ? '—' : eur.format(n);
export default function TicketBarra({ ticket, cerrar }: { ticket: DatosTicketBarra; cerrar: () => void }){
  const [formato,setFormato]=useState<'rollo'|'a4'>('rollo');
  const dialogo=useRef<HTMLElement|null>(null);
  const contenido=useRef<HTMLElement|null>(null);
  const estiloPagina=useRef<HTMLStyleElement|null>(null);
  const imprimir=()=>{
    if(formato==='rollo' && contenido.current && estiloPagina.current){
      const muestra=contenido.current.cloneNode(true) as HTMLElement;
      muestra.classList.add('barra-ticket-medicion');
      document.body.appendChild(muestra);
      try {
        const alto=Math.ceil(muestra.getBoundingClientRect().height*25.4/96)+10;
        estiloPagina.current.textContent='@media print { @page BarraRollo { size: 80mm '+Math.max(45,alto)+'mm; margin: 3mm; } }';
      } finally { muestra.remove(); }
    }
    window.print();
  };
  const descargar=()=>{
    const url=URL.createObjectURL(ticketTermicoPdf(ticket));
    const enlace=document.createElement('a');
    enlace.href=url;
    enlace.download='Ticket-Las-Mesas-'+ticket.referencia.replace(/[^\w-]/g,'-')+'.pdf';
    document.body.appendChild(enlace);
    enlace.click();
    enlace.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),60_000);
  };
  useEffect(()=>{
    const anterior=document.activeElement instanceof HTMLElement?document.activeElement:null;
    dialogo.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return ()=>{if(anterior?.isConnected)anterior.focus();};
  },[]);
  return createPortal(<div className={'barra-factura-overlay barra-ticket-impresion formato-'+formato} role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)cerrar();}}>
    <section ref={dialogo} className="barra-factura-dialog" role="dialog" aria-modal="true" aria-label="Ticket del pedido"
      onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();cerrar();}if(e.key==='Tab'){const controles=Array.from(dialogo.current?.querySelectorAll<HTMLElement>('button,select')??[]);const primero=controles[0],ultimo=controles.at(-1);if(e.shiftKey&&document.activeElement===primero&&ultimo){e.preventDefault();ultimo.focus();}else if(!e.shiftKey&&document.activeElement===ultimo&&primero){e.preventDefault();primero.focus();}}}}>
      <style ref={estiloPagina}/>
      <div className="barra-factura-acciones"><button type="button" onClick={cerrar}><X size={15}/> Cerrar</button><label>Formato <select value={formato} onChange={e=>setFormato(e.target.value==='a4'?'a4':'rollo')}><option value="rollo">Rollo de 80 mm</option><option value="a4">A4 / PDF</option></select></label><button className="principal" type="button" onClick={imprimir}><Printer size={16}/> Imprimir</button>{formato==='rollo'&&<button type="button" onClick={descargar}><Download size={15}/> PDF térmico 80 mm</button>}</div>
      <article ref={contenido} className="barra-ticket-hoja">
        <header><img src="/images/logo.png" alt="" /><strong>LAS MESAS · CAFÉ &amp; BAR</strong><h2>{ticket.servicio}</h2><p>Pintor Antonio Padrón, 59 · Las Mesas Bajas</p><p>928 896 097</p><p>Ticket {ticket.referencia} · {ticket.momento}</p>{ticket.origen&&<p>Origen: {ticket.origen}</p>}</header>
        {ticket.datos?.map(d=><p key={d.etiqueta}><strong>{d.etiqueta}: </strong>{d.valor}</p>)}
        <table><thead><tr><th>Producto / cantidad</th><th>Importe</th></tr></thead><tbody>{ticket.lineas.map((l,i)=><tr key={i}><td><strong>{l.cantidad} × {l.nombre}</strong><small>{importe(l.precio)} / ud.</small>{l.opciones.length>0&&<small>{l.opciones.join(' · ')}</small>}{l.nota&&<small>Nota: {l.nota}</small>}</td><td>{importe(l.subtotal)}</td></tr>)}</tbody></table>
        <p className="barra-ticket-total"><strong>TOTAL</strong><strong>{importe(ticket.total)}</strong></p>
        <footer>{ticket.pago&&<p>{ticket.pago}</p>}<strong>Ticket de pedido · No es factura fiscal</strong></footer>
      </article>
    </section>
  </div>,document.body);
}
