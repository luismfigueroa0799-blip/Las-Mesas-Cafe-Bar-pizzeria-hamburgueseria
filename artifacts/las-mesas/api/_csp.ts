// Telemetría pública aislada del diagnóstico administrativo. No registrar el cuerpo,
// la página, el referente, la muestra de código ni el destino completo.
const directivas = new Set([
  'default-src','base-uri','object-src','frame-ancestors','form-action',
  'script-src','script-src-elem','script-src-attr','style-src','style-src-elem',
  'style-src-attr','font-src','img-src','media-src','connect-src','frame-src',
  'worker-src','manifest-src',
]);
const vistos = new Set<string>();
let minuto = -1;

function categoria(valor:unknown) {
  if (valor==='inline' || valor==='eval' || valor==='data' || valor==='blob') return valor;
  if (typeof valor!=='string') return 'otro';
  try {
    const url=new URL(valor);
    if (['www.lasmesasbarcafet.com','lasmesasbarcafet.com'].includes(url.hostname)) return 'local';
    if (url.protocol==='https:') return 'externo';
  } catch { /* No reproducir el valor recibido. */ }
  return 'otro';
}

export async function informeCsp(req:any,res:any):Promise<void> {
  const terminar=(estado:number)=>{res.status(estado).end();};
  if (req.method!=='POST') return terminar(405);
  const cabecera=(nombre:string)=>req.headers?.get?.(nombre) ?? req.headers?.[nombre];
  if (cabecera('sec-fetch-site')==='cross-site') return terminar(403);
  const tipo=String(cabecera('content-type')).split(';')[0].trim().toLowerCase();
  if (!['application/csp-report','application/reports+json'].includes(tipo)) return terminar(415);
  if (Number(cabecera('content-length'))>32768) return terminar(413);
  let cuerpo;
  try {
    cuerpo=req.body;
    if (cuerpo===undefined && req[Symbol.asyncIterator]) {
      const partes:Buffer[]=[];
      let total=0;
      for await (const parte of req) {
        const datos=Buffer.from(parte);
        total+=datos.length;
        if (total>32768) return terminar(413);
        partes.push(datos);
      }
      cuerpo=Buffer.concat(partes);
    }
    if (Buffer.isBuffer(cuerpo)) cuerpo=cuerpo.toString('utf8');
    const texto=typeof cuerpo==='string'?cuerpo:JSON.stringify(cuerpo);
    if (Buffer.byteLength(texto)>32768) return terminar(413);
    cuerpo=JSON.parse(texto);
  } catch {return terminar(400);}
  const informes=tipo==='application/csp-report'?[cuerpo?.['csp-report']]:
    Array.isArray(cuerpo)?cuerpo.slice(0,20).filter(x=>x?.type==='csp-violation').map(x=>x.body):[];
  // Como máximo doce combinaciones distintas por minuto e instancia.
  const ahora=Math.floor(Date.now()/60000);
  if (minuto!==ahora) {vistos.clear();minuto=ahora;}
  for (const informe of informes) {
    if (vistos.size>=12) break;
    const directiva=informe?.effectiveDirective ?? informe?.['effective-directive'];
    if (!directivas.has(directiva)) continue;
    const recurso=categoria(informe.blockedURL ?? informe['blocked-uri']);
    const clave=directiva+':'+recurso;
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    console.warn('[csp]',{directiva,recurso});
  }
  terminar(204);
}
