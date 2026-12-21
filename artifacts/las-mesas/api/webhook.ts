import { objeto } from './_entrada.js';
import { firmaValida, entornoValido, confirmar, conexion, entregar } from './_pagos.js';

export async function POST(request:Request) {
  // Solo los mensajes de la cola pueden activar la revisión de vencimientos.
  // Los pagos siguen requiriendo la firma de Stripe sobre el cuerpo original.
  if (!request.headers.has('stripe-signature') &&
      (request.headers.has('ce-type') || request.headers.get('content-type')?.includes('application/cloudevents+json'))) {
    const {procesarCobro}=await import('./_recordar-cobro.js');
    return procesarCobro(request);
  }
  const secret=process.env.STRIPE_WEBHOOK_SECRET;
  if(!secret) return new Response(null,{status:503});
  const raw=Buffer.from(await request.arrayBuffer());
  if(!firmaValida(raw,request.headers.get('stripe-signature') || '',secret))
    return new Response(null,{status:400});
  let e;
  try { e=JSON.parse(raw.toString('utf8')); }
  catch { return new Response(null,{status:400}); }
  if(!objeto(e) || typeof e.type !== 'string') return new Response(null,{status:400});
  if(!['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(e?.type))
    return new Response(null,{status:204});
  if(!objeto(e.data) || !objeto(e.data.object) || typeof e.id !== 'string' || typeof e.livemode !== 'boolean')
    return new Response(null,{status:400});
  const s=e.data.object;
  if(typeof s.id !== "string" || !s.id || !e.id || s.livemode!==e.livemode || !entornoValido(e.livemode))
    return new Response(null,{status:400});
  if(s.payment_status!=='paid') return new Response(null,{status:204});
  try {
    await confirmar(s,e.id);
    await entregar(conexion(),s.id);
    return Response.json({recibido:true});
  } catch {
    console.warn('Conciliación o avisos pendientes',e.id);
    return new Response(null,{status:503});
  }
}
