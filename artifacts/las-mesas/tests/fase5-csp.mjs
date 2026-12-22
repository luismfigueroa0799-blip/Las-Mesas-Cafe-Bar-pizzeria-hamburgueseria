import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
registerHooks({resolve(s,c,next){return next(s.startsWith('./_')?s.replace(/\.js$/,'.ts'):s,c)}});
const {default:diagnostico}=await import('../api/diagnostico.ts');
const config=JSON.parse(readFileSync(new URL('../vercel.json',import.meta.url),'utf8'));
const headers=Object.fromEntries(config.headers.find(h=>h.source==='/(.*)').headers.map(h=>[h.key,h.value]));
const politica=headers['Content-Security-Policy-Report-Only'];
const reglas=new Map(politica.split('; ').map(x=>{const [k,...resto]=x.split(' ');return [k,resto]}));

test('CSP de observación y canales de informe internos',()=>{
  assert.equal(headers['Content-Security-Policy'],undefined);
  assert.equal(headers['Reporting-Endpoints'],'csp="/api/diagnostico?vista=csp"');
  assert.deepEqual(reglas.get('report-uri'),['/api/diagnostico?vista=csp']);
  assert.deepEqual(reglas.get('report-to'),['csp']);
  for(const d of ['base-uri','object-src','frame-ancestors','script-src-attr'])assert.deepEqual(reglas.get(d),["'none'"]);
  for(const d of ['default-src','manifest-src','worker-src','form-action'])assert.deepEqual(reglas.get(d),["'self'"]);
  assert.equal(headers['X-Frame-Options'],'DENY');
});
test('Scripts exactos de portada, PWA, carta, direcciones y Turnstile',()=>{
  const html=readFileSync(process.env.CSP_HTML||new URL('../index.html',import.meta.url),'utf8').replace(/\r\n?/g,'\n');
  const permitidos=["'self'",'https://challenges.cloudflare.com'];
  for(const [,attrs,texto] of html.matchAll(/<script([^>]*)>([^]*?)<\/script>/g)){
    if(attrs.includes('src='))assert.match(attrs,/src="\/(?!\/)/);
    else permitidos.push("'sha256-"+createHash('sha256').update(texto).digest('base64')+"'");
  }
  assert.deepEqual([...reglas.get('script-src')].sort(),permitidos.sort());
  assert.ok(reglas.get('img-src').includes('https://res.cloudinary.com'));
  assert.ok(reglas.get('connect-src').includes('https://nominatim.openstreetmap.org'));
  assert.ok(reglas.get('frame-src').includes('https://challenges.cloudflare.com'));
});
async function enviar(body,extra={}){
  const res={status(n){this.code=n;return this},end(){this.fin=true},json(v){this.body=v},setHeader(){}};
  await diagnostico({method:'POST',query:{vista:'csp'},headers:{'content-type':'application/csp-report'},body,...extra},res);
  return res;
}
test('Informes clásicos y modernos sin URLs, muestras, identificadores ni duplicados',async t=>{
  const logs=[];
  t.mock.method(Date,'now',()=>180000);
  t.mock.method(console,'warn',(...args)=>logs.push(args));
  const url='https://externo.invalid/?codigo=PRIVADO';
  const clasico={'csp-report':{'effective-directive':'img-src','blocked-uri':url,'document-uri':url}};
  assert.equal((await enviar(JSON.stringify(clasico))).code,204);
  assert.equal((await enviar(Buffer.from(JSON.stringify(clasico)))).code,204);
  const moderno=[{type:'csp-violation',body:{effectiveDirective:'script-src-elem',blockedURL:'inline',sample:url}},
    {type:'csp-violation',body:{effectiveDirective:url,blockedURL:url}}];
  assert.equal((await enviar(moderno,{headers:{'content-type':'application/reports+json; charset=UTF-8'}})).code,204);
  assert.deepEqual(logs,[['[csp]',{directiva:'img-src',recurso:'externo'}],['[csp]',{directiva:'script-src-elem',recurso:'inline'}]]);
});
test('Límites de informes y aislamiento del diagnóstico de administrador',async()=>{
  assert.equal((await enviar('x'.repeat(32769))).code,413);
  assert.equal((await enviar('{')).code,400);
  assert.equal((await enviar({},{headers:{'content-type':'application/json'}})).code,415);
  assert.equal((await enviar({},{method:'GET'})).code,405);
  assert.equal((await enviar({},{headers:{'sec-fetch-site':'cross-site'}})).code,403);
  assert.equal((await enviar({},{method:'GET',query:{vista:'runtime'}})).code,403);
  assert.equal((await enviar({},{query:{vista:'csp',extra:'preview'}})).code,204);
  assert.equal((await enviar({},{query:{vista:'csp',__endpoint:'debug-pedido'}})).code,403);
});
