export async function verificarFormulario(token:unknown,accion:'reserva'|'celebracion'){
  const secret=process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret && !process.env.VITE_TURNSTILE_SITE_KEY?.trim()) return 200;
  if (!secret || !process.env.VITE_TURNSTILE_SITE_KEY?.trim()) return 503;
  if (typeof token!=='string' || !token.trim() || token.length>2048) return 403;
  try {
    const r=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
      body:new URLSearchParams({secret,response:token})
    });
    if (!r.ok) return 503;
    const datos=await r.json();
    if (datos?.success!==true) {
      const errores=datos?.['error-codes'];
      return Array.isArray(errores) && errores.some(e=>['invalid-input-secret','missing-input-secret','internal-error'].includes(e)) ? 503 : 403;
    }
    const dominios=['lasmesasbarcafet.com','www.lasmesasbarcafet.com'];
    if (process.env.VERCEL_ENV==='preview' && process.env.VERCEL_URL) dominios.push(process.env.VERCEL_URL);
    if (process.env.NODE_ENV==='development' && !process.env.VERCEL_ENV) dominios.push('localhost');
    return datos.action===accion && dominios.includes(datos.hostname) ? 200 : 403;
  } catch { return 503; }
}
