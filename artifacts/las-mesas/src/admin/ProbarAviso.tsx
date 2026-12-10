import { useState } from 'react';

type Panel = 'cocina' | 'barra' | 'camarero';
const mensajes:Record<string,string>={
  aceptado:'El proveedor aceptó la prueba. Comprueba si sale y suena en este dispositivo.',
  caducado:'El permiso anterior caducó. Pulsa Activar avisos para renovarlo y repite la prueba.',
  'sin-registro':'No hay un registro válido para este dispositivo. Activa los avisos de este panel.',
  'sin-configurar':'El servidor no tiene configurado el envío de avisos.',
  'no-enviado':'El servicio de notificaciones no aceptó la prueba. Inténtalo en un momento.',
};
export function ProbarAviso({panel,onRenovar}:{panel:Panel;onRenovar:(caducado:boolean)=>void}){
  const [mensaje,setMensaje]=useState(''),[ocupado,setOcupado]=useState(false);
  async function probar(){
    setOcupado(true);setMensaje('');
    try{
      if(!('serviceWorker' in navigator)||!('Notification' in window)||Notification.permission!=='granted'){
        setMensaje('Primero permite los avisos de esta aplicación en el dispositivo.');
        return;
      }
      const registro=await navigator.serviceWorker.getRegistration('/');
      const sub=await registro?.pushManager.getSubscription();
      if(!sub){onRenovar(false);setMensaje(mensajes['sin-registro']);return;}
      const path=panel==='camarero'?'/api/admin-productos?vista=comandas&panel=camarero':'/api/admin-productos';
      setMensaje('Bloquea la pantalla ahora. La prueba se enviará en unos segundos.');
      const r=await fetch(path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({accion:'probar_push',panel,subscription:sub.toJSON()})});
      if(!r.ok)throw Error('No se pudo hacer la prueba. Abre otra vez el panel y revisa la vinculación.');
      const {estado}=await r.json();
      if(estado==='caducado'||estado==='sin-registro')onRenovar(estado==='caducado');
      setMensaje(mensajes[estado]??'No se pudo confirmar el envío de la prueba.');
    }catch(e){setMensaje(e instanceof Error?e.message:'No se pudo hacer la prueba.');}
    finally{window.setTimeout(()=>setOcupado(false),5000);}
  }
  return <div>
    <button className="cm-alt" type="button" disabled={ocupado} onClick={()=>void probar()}>{ocupado?'Probando…':'Probar aviso'}</button>
    {mensaje&&<small role="status">{mensaje}</small>}
  </div>;
}
