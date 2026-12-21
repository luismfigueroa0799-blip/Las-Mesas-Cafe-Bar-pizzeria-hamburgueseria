import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,next){return next(s.startsWith('./_')?s.replace(/\.js$/,'.ts'):s,c)}});
process.env.VERCEL_ENV='preview';
process.env.STRIPE_SECRET_KEY='sk_test_simulacion';
process.env.STRIPE_WEBHOOK_SECRET='prueba-local';
delete process.env.PAGOS_N8N_URL;
delete process.env.DATABASE_URL;
delete process.env.NEON_DATABASE_URL;
const {POST}=await import('../api/webhook.ts');
const {comprobar,confirmar,entregar,sesionDeUrl}=await import('../api/_pagos.ts');
const {default:pedido}=await import('../api/pedido.ts');
const p={sesion:'cs_test_abc',pedido:'9',codigo:'PED-9',actual:'1200',centimos:1200,estado:'pendiente'};
const s={id:p.sesion,status:'complete',payment_status:'paid',livemode:false,mode:'payment',metadata:{pedido_id:'9'},amount_total:1200,currency:'eur'};
assert.equal(sesionDeUrl('https://checkout.stripe.com/c/pay/cs_test_abc#x'),p.sesion);
assert.throws(()=>sesionDeUrl('https://checkout.stripe.com/c/pay/cs_live_abc'));
assert.ok(comprobar(s,p));
for(const invalido of [{currency:'usd'},{amount_total:1199},{status:'open'},{payment_status:'unpaid'},{metadata:{}},{metadata:{pedido_id:'7'}},{id:'cs_test_otro'},{livemode:true}])assert.ok(!comprobar({...s,...invalido},p));
assert.ok(!comprobar(s,{...p,actual:1290}));
async function evento(pago,offset=0,alterar=false){
 const t=Math.floor(Date.now()/1000)+offset;
 const body=JSON.stringify({type:'checkout.session.completed',id:'evt_1',livemode:false,data:{object:pago}});
 const sig=createHmac('sha256','prueba-local').update(t+'.'+body).digest('hex');
 return (await POST(new Request('https://example.invalid',{method:'POST',body:body+(alterar?' ':''),
 headers:{'stripe-signature':'t='+t+',v1='+sig}}))).status;
}
assert.equal(await evento(s,0,true),400);
assert.equal(await evento(s,-400),400);
assert.equal(await evento({...s,payment_status:'unpaid'}),204);
assert.equal(await evento(s),503); // Neon desconectado
for(const status of ['complete','expired']){
 global.fetch=async()=>Response.json({...s,status,payment_status:'unpaid'});
 let result;
 await pedido({method:'GET',query:{session_id:s.id}},{status(){},setHeader(){},json(x){result=x}});
 assert.equal(result.pagado,false);
 assert.equal(result.estado,status==='expired'?'caducado':'pendiente');
}
let cambios=0,rollback=0;
const db={connect:async()=>({release(){},async query(sql){
 if(sql.startsWith('SELECT t.'))return {rows:[p]};
 if(sql.startsWith('UPDATE public.pedidos'))cambios++;
 if(sql.includes('SET confirmado'))p.confirmado=new Date();
 if(sql==='ROLLBACK')rollback++;
}})};
await assert.rejects(confirmar({...s,amount_total:99},'evt_1',db));
assert.equal(rollback,1);
for(let i=0;i<50;i++)assert.equal(await confirmar(s,'evt_1',db),p.codigo);
assert.equal(cambios,1);
let terminado=false;
const job={...p,enviados:[]};
const cola={async query(sql,args){
 if(sql.includes('RETURNING *'))return {rows:[job]};
 if(sql.includes('SELECT DISTINCT'))return {rows:['barra','cocina'].map(panel=>({panel,endpoint:panel,subscription:{panel}}))};
 if(sql.includes('array_append'))job.enviados.push(args[1]);
 if(sql.includes('SET terminado'))terminado=args[1];
}};
const enviados={barra:0,cocina:0};
const transporte=()=>({async sendNotification({panel}){if(++enviados[panel]===1 && panel==='cocina')throw Error('offline')}});
await assert.rejects(entregar(cola,s.id,transporte));
assert.equal(terminado,false);
await entregar(cola,s.id,transporte);
assert.equal(terminado,true);
assert.deepEqual(enviados,{barra:1,cocina:2});
console.log('OK firmas, entorno, importes, estado, retorno, rollback, 50 confirmaciones sucesivas y reintento por panel');
