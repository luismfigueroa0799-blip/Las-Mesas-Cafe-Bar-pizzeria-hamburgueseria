import {useEffect,useRef,useState} from 'react';
import {BellRing, Banknote, CheckCircle2} from 'lucide-react';
import './cobros.css';

type Pedido={id:number;mesa:string;codigo:string;estadoPago:string;total:number;vencido?:boolean};
const importe=(n:number)=>n.toLocaleString('es-ES',{style:'currency',currency:'EUR'});

export function PagoMesa({estado}:{estado:string}){
  const pendiente=estado==='efectivo_pendiente';
  return <span className={'lm-pago '+(pendiente?'pendiente':'pagado')}>
    {pendiente?<Banknote size={16}/>:<CheckCircle2 size={16}/>}
    {pendiente?'Efectivo · por cobrar':estado==='efectivo_cobrado'?'Efectivo · cobrado':'Pagado online'}
  </span>;
}

export function CobrosMesa({pedidos,panel,token,refrescar}:{pedidos:Pedido[];panel:'barra'|'cocina';token:string;refrescar:()=>void}){
  const [guardando,setGuardando]=useState(false);
  const [mensaje,setMensaje]=useState('');
  const audio=useRef<AudioContext|null>(null);
  const sonados=useRef(new Set<number>());
  const pendientes=pedidos.filter(p=>p.estadoPago==='efectivo_pendiente').sort((a,b)=>a.id-b.id);
  useEffect(()=>{
    function habilitar(){
      if(!window.AudioContext)return;
      const ctx=audio.current??=new AudioContext();
      if(ctx.state==='suspended')void ctx.resume().catch(()=>{});
    }
    window.addEventListener('pointerdown',habilitar);
    window.addEventListener('keydown',habilitar);
    return ()=>{window.removeEventListener('pointerdown',habilitar);window.removeEventListener('keydown',habilitar);void audio.current?.close();audio.current=null;};
  },[]);
  useEffect(()=>{
    const ctx=audio.current;
    const nuevos=pendientes.filter(p=>p.vencido&&!sonados.current.has(p.id));
    if(!nuevos.length||!ctx||ctx.state!=='running'||document.hidden)return;
    nuevos.forEach(p=>sonados.current.add(p.id));
    [740,988,740].forEach((hz,i)=>{
      const inicio=ctx.currentTime+i*0.28;
      const tono=ctx.createOscillator(),vol=ctx.createGain();
      tono.frequency.value=hz;
      vol.gain.setValueAtTime(0.001,inicio);
      vol.gain.exponentialRampToValueAtTime(0.22,inicio+0.02);
      vol.gain.exponentialRampToValueAtTime(0.001,inicio+0.24);
      tono.connect(vol).connect(ctx.destination);tono.start(inicio);tono.stop(inicio+0.25);
    });
  },[pendientes]);
  async function cobrar(p:Pedido){
    if(guardando||!confirm('Mesa '+p.mesa+' · '+p.codigo+'\n¿Has recibido '+importe(p.total)+' en efectivo por este pedido?'))return;
    setGuardando(true);setMensaje('');
    try{
      const r=await fetch('/api/admin-productos',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({accion:'cobrar_efectivo',id:p.id,centimos:Math.round(p.total*100),confirmado:true})});
      const data=await r.json();
      if(!r.ok||!data.ok)throw Error(data.error||'Comprueba el estado del cobro.');
      refrescar();
    }catch(e){setMensaje(e instanceof Error?e.message:'Comprueba el estado del cobro.');}
    finally{setGuardando(false);}
  }
  if(!pendientes.length)return null;
  return <section className="lm-cobros" id="cobros" aria-label="Cobros pendientes">
    {pendientes.map(p=><div key={p.id} className={'lm-cobro'+(p.vencido?' urgente':'')} role={p.vencido?'alert':'status'}>
      {p.vencido?<BellRing/>:<Banknote/>}
      <div><strong>Mesa {p.mesa} · {importe(p.total)}</strong>
        <span>{p.vencido?'Cobrar ahora · 5 min o más':'Efectivo pendiente'} · {p.codigo}</span></div>
      {panel==='barra'?<button type="button" disabled={guardando} onClick={()=>void cobrar(p)}>Mesa cobrada</button>:<b>Se cobra en barra</b>}
    </div>)}
    {mensaje&&<p role="alert">{mensaje}</p>}
  </section>;
}
