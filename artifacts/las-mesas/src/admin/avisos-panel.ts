type Panel = 'cocina' | 'barra';

export async function sincronizarAvisosPanel(panel:Panel, conservarPreferencia=false, signal?:AbortSignal):Promise<boolean>{
  if(!('serviceWorker' in navigator)||!('Notification' in window)||!('PushManager' in window)||Notification.permission!=='granted')return false;
  const registro=await navigator.serviceWorker.register('/service-worker.js',{scope:'/'});
  const suscripcion=await registro.pushManager.getSubscription();
  if(!suscripcion||signal?.aborted)return false;
  const llamada=async (accion:'comprobar_push'|'registrar_push')=>{
    const respuesta=await fetch('/api/admin-productos',{
      method:'POST',credentials:'same-origin',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({accion,panel,subscription:suscripcion.toJSON()}),
    });
    if(!respuesta.ok)throw new Error('No se pudieron comprobar los avisos de este dispositivo.');
    return respuesta.json();
  };
  const registroPanel=await llamada('comprobar_push');
  if(registroPanel.activo===true)return true;
  // Repair only a verified browser subscription already meant for this station,
  // or an explicit prior opt-in stored by Barra. Never copy a different station.
  if((registroPanel.reparar||conservarPreferencia)&&!signal?.aborted){
    return (await llamada('registrar_push')).activo===true;
  }
  return false;
}
