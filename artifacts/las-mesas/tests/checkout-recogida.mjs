import {registerHooks} from 'node:module';
import assert from 'node:assert/strict';
process.env.DATABASE_URL='postgres://mock.invalid';
process.env.STRIPE_SECRET_KEY='sk_test_simulacion';
process.env.VERCEL_ENV='preview';
const pedidos=[], sesiones=[];
let falloSimulado='';
globalThis.PoolPrueba=class {
  async query(sql,args) {
    if(sql.includes('business_hours')) return {rows:[{config:{semanal:Array(7).fill([{inicio:'00:00',fin:'24:00'}])}}]};
    if(sql.includes('lm_servicios')) return {rows:[{reparto:true,wifi:null}]};
    if(sql.includes('from products')) return {rows:[{id:73,name:'Pizza',price:10.1,is_available:true}]};
    if(sql.includes('product_options'))return {rows:[]};
    if(sql.includes('insert into public.pedidos')){pedidos.push(args);return {rows:[{id:102}]};}
    if(sql.includes('lm_checkout_preview')){
      if(falloSimulado==='neon_vinculo' && sql.includes('INSERT INTO')) throw Error('SQL_PRIVADO');
      return {rowCount:1};
    }
    throw Error('Consulta inesperada');
  }
};
registerHooks({
 resolve(s,c,next){
   if(s==='pg')return {url:'mock:pg',shortCircuit:true};
   return next(s.startsWith('./_')?s.replace(/\.js$/,'.ts'):s,c);
 },
 load(url,c,next){
   if(url==='mock:pg')return {format:'commonjs',source:'module.exports={Pool:globalThis.PoolPrueba}',shortCircuit:true};
   return next(url,c);
 }
});
const {default:checkout}=await import('../api/checkout.ts');
const {telefonoValido}=await import('../src/telefono.ts');
const root='https://api.stripe.com/v1/checkout/sessions';
const session={id:'cs_test_Mock',url:'https://checkout.stripe.com/c/pay/cs_test_Mock',metadata:{pedido_id:'102'},currency:'eur',amount_total:1010,livemode:false,status:'open',mode:'payment'};
const urls=[];
globalThis.fetch=async (url,options)=>{
  assert.equal(options.redirect,'error');
  assert.ok(options.signal instanceof AbortSignal);
  urls.push(url);
  if(url===root)sesiones.push(new URLSearchParams(options.body));
  if(url===root && falloSimulado==='stripe_creacion')return new Response('PRIVADO',{status:401});
  if(url!==root && falloSimulado==='stripe_consulta')return new Response('PRIVADO',{status:403});
  if(falloSimulado==='importe')return Response.json({...session,amount_total:999});
  if(falloSimulado==='validar_sesion' && url!==root)return Response.json({...session,status:'expired'});
  return Response.json(session);
};
async function probar(cambios) {
  let status,data;
  const body={customerName:'Prueba',customerEmail:'prueba@example.invalid',tipoEntrega:'recogida',telefono:'+34 600 000 000',total:'10.10',items:[{id:73,quantity:1,price:'10.10'}],...cambios};
  await checkout({method:'POST',headers:{host:'prueba.invalid'},body},{setHeader(){},status(s){status=s;return this},json(d){data=d},end(){}});
  return {status,data};
}
for(const telefono of [undefined,'','  ','12345678','1234567890123456','abc600000000']){
  assert.equal(telefonoValido(telefono),false);
  const r=await probar({telefono});
  assert.equal(r.status,400);
  assert.match(r.data.error,/teléfono/);
}
assert.equal((await probar({customerName:' '})).status,400);
assert.equal((await probar({total:'1.00'})).status,409);
assert.equal(pedidos.length,0);
assert.equal(urls.length,0);
assert.ok(telefonoValido('+34 600 000 000'));
const r=await probar({});
assert.equal(r.status,200,JSON.stringify(r.data));
assert.equal(pedidos.length,1);
assert.equal(pedidos[0][2],'34600000000');
assert.equal(pedidos[0][6],'recogida');
assert.equal(sesiones[0].get('metadata[cliente_telefono]'),'34600000000');
assert.equal(sesiones[0].get('metadata[tipo_entrega]'),'recogida');
assert.deepEqual(urls,[root,root+'/'+session.id]);
for(const [paso,http] of [['stripe_creacion',401],['stripe_consulta',403],['importe'],['validar_sesion'],['neon_vinculo']]){
  falloSimulado=paso;
  const logs=[], anterior=console.error;
  console.error=(...args)=>logs.push(args);
  try {
    const resultado=await probar({});
    assert.equal(resultado.status,502);
    assert.deepEqual(resultado.data,{error:'No se pudo confirmar la operación. Consulta con el local antes de repetirla.'});
    assert.deepEqual(logs.filter(([tag])=>tag==='[checkout]'),[['[checkout]',{paso,http}]]);
    assert.doesNotMatch(JSON.stringify(logs),/PRIVADO|cs_test_|sk_test_|34600000000/);
  } finally {console.error=anterior;}
}
console.log('OK diagnóstico de cinco fallos sin datos privados');
console.log('OK teléfono, nombre, importe, una inserción en Neon, una sesión y metadatos de recogida sin webhook de domicilio');
