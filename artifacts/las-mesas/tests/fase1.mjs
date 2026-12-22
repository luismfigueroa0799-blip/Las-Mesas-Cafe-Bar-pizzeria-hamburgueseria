delete process.env.RATE_LIMIT_SECRET;
delete process.env.TELEGRAM_ALERT_BOT_TOKEN;
process.env.VERCEL_ENV='preview';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

Object.assign(process.env, { VERCEL:'1', SUPABASE_SECRET_KEY:'fake', SUPABASE_URL:'https://auth.invalid',
  DATABASE_URL:'postgres://demo.invalid/db', BARRA_EMAILS:'', COCINA_EMAILS:'' });
const panels = ['barra','cocina','camarero','repartidor'];
const secret = 's'.repeat(43);
let allowed, queue, calls, checks;
globalThis.FakePool = class {
  async connect(){ return this; }
  release(){}
  async query(sql,args){
    if (!sql.includes('set last_seen = now()')) return {rows:[]};
    checks++;
    assert.match(sql,/secret_hash = \$1 and panel = \$2 and revoked_at is null/);
    assert.equal(args[0],createHash('sha256').update(secret).digest('hex'));
    return {rows: allowed === args[1] ? [{device_id:'demo'}] : []};
  }
};
registerHooks({resolve(name,ctx,next){
  if(name==='pg') return {shortCircuit:true,url:'data:text/javascript,export const Pool=globalThis.FakePool'};
  if(/^\.\/_(admin-auth|staff-devices|entrada|limites|neon-tls)\.js$/.test(name))
    return {shortCircuit:true,url:new URL(name.replace(/\.js$/,'.ts'),ctx.parentURL).href};
  return next(name,ctx);
}});
globalThis.fetch = async (url,options)=>{
  calls.push({url,options});
  const [data,status=200]=queue.shift();
  return Response.json(data,{status});
};
beforeEach(()=>{ queue=[]; calls=[]; allowed=null; checks=0; });
afterEach(()=>{ assert.equal(queue.length,0); });
const auth = await import('../api/_admin-auth.ts');
const staff = await import('../api/_staff-devices.ts');
const {default:login} = await import('../api/admin-login.ts');
const email=readFileSync(new URL('../api/_admin-auth.ts',import.meta.url),'utf8').match(/ADMIN_EMAILS'\) return \['([^']+)'/)[1];
const user={id:'demo',email};
const session={user,access_token:'access-demo',refresh_token:'refresh-demo',expires_in:30};
function response(){
  return {headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.code=n;return this},json(b){this.body=b}};
}
async function request(panel,cookie='',method='GET',body={}){
  const res=response();
  await login({query:{panel},headers:{host:'lasmesasbarcafet.com',origin:'https://lasmesasbarcafet.com',cookie},method,body},res);
  return res;
}
test('T1 permisos de cuenta y origen del rol',()=>{
  for(const role of ['admin','barra','cocina',null])
    for(const panel of ['admin',...panels,'otro'])
      assert.equal(auth.puedeEntrar(role,panel),['admin','barra','cocina'].includes(panel) && (role==='admin'||role===panel));
  assert.equal(auth.rolDeUsuario({email:'a@example.invalid',user_metadata:{role:'admin'}}),null);
  assert.equal(auth.rolDeUsuario({email:'a@example.invalid',app_metadata:{role:'admin'}}),null);
  assert.equal(auth.rolDeUsuario(user),'admin');
});
test('T2 panel válido y dispositivo obligatorio sin renovar cuenta',async()=>{
  for(const p of panels) assert.equal((await request(p,'__Host-lm_refresh=demo')).code,403);
  for(const p of ['otro',['barra']]) assert.equal((await request(p)).code,400);
  assert.equal(calls.length,0);
});
test('T3 dispositivos separados y baja simulada',async()=>{
  for(const p of panels){
    const cookie=staff.crearCookieDispositivo(secret,p).split(';')[0];
    allowed=p;
    for(const q of panels) assert.equal((await request(q,cookie)).code,p===q?200:403);
    allowed=null;
    assert.equal((await request(p,cookie)).code,403);
  }
  assert.equal(checks,8);
});
test('T4 código de administración e identidad pendiente',async()=>{
  const body={action:'verify_admin_email_code',email,code:'123456'};
  const cookie='__Host-lm_admin_pending=demo';
  assert.equal((await request('admin','','POST',body)).code,401);
  for(const id of ['otro','demo']){
    queue.push([user],[{...session,user:{email,id}}]);
    const r=await request('admin',cookie,'POST',body);
    assert.equal(r.code,id==='demo'?200:401);
    if(id==='demo') assert.match(r.headers['Set-Cookie'][2],/pending=;.*Max-Age=0/);
    else assert.equal(r.headers['Set-Cookie'],undefined);
  }
});
test('T5 duración y atributos de cookies',()=>{
  for(const age of [30,7200]){
    const r=response();
    auth.guardarSesion(r,{...session,expires_in:age});
    for(const c of r.headers['Set-Cookie']) assert.match(c,/^__Host-.*Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
    assert.ok(r.headers['Set-Cookie'][0].includes('Max-Age='+Math.min(age,3600)+';'));
  }
  for(const bad of [{expires_in:0},{refresh_token:' '},{access_token:null},{expires_in:undefined}])
    assert.throws(()=>auth.guardarSesion(response(),{...session,...bad}));
});
test('T6 renovar solo tras confirmar identidad',async()=>{
  for(const id of ['otro','demo']){
    queue.push([session],[{email,id}]);
    const req={headers:{cookie:'__Host-lm_refresh=demo'}},r=response();
    const u=await auth.usuarioDeSolicitud(req,r);
    assert.equal(u?.id,id==='demo'?id:undefined);
    assert.equal(Boolean(r.headers['Set-Cookie']),id==='demo');
    assert.match(r.headers['Cache-Control'],/no-store/);
    assert.equal(auth.sesionTemporalmenteNoVerificable(req),id!=='demo');
  }
});
test('T7 cierre con renovación y fallo del proveedor',async()=>{
  queue.push([session],[{}],[{},503]);
  const r=await request('admin','__Host-lm_refresh=demo','DELETE');
  assert.equal(r.body.revocacionConfirmada,true);
  assert.equal(calls[1].options.headers.Authorization,'Bearer access-demo');
  const err=await request('admin','__Host-lm_access=demo','DELETE');
  assert.equal(err.body.revocacionConfirmada,false);
  for(const out of [r,err]){
    assert.equal(out.headers['Set-Cookie'].length,3);
    for(const c of out.headers['Set-Cookie']) assert.match(c,/lm_(access|refresh|admin_pending)=;.*Max-Age=0/);
  }
});
test('T8 inicio de administración y sesión incompleta',async()=>{
  const body={action:'begin_admin_email_code',email,password:'demo'};
  queue.push([{user}],[session],[{}]);
  const invalid=await request('admin','','POST',body);
  assert.equal(invalid.code,401);
  assert.equal(invalid.headers['Set-Cookie'],undefined);
  const valid=await request('admin','','POST',body);
  assert.equal(valid.code,200);
  assert.match(valid.headers['Set-Cookie'],/^__Host-lm_admin_pending=.*Max-Age=300;/);
  assert.equal(calls.length,3);
});
test('T9 gestión reservada y tipo de panel',async()=>{
  for(const action of ['listar_dispositivos','crear_codigo_dispositivo','revocar_dispositivo']){
    assert.equal((await request('admin','','POST',{action})).code,401);
    queue.push([{id:'staff',email:'b@example.invalid',app_metadata:{role:'barra'}}]);
    assert.equal((await request('admin','__Host-lm_access=demo','POST',{action})).code,403);
  }
  for(const action of ['login','vincular_dispositivo'])
    assert.equal((await request('admin','','POST',{action,panel:['barra'],email,password:'demo'})).code,400);
  assert.equal(calls.length,3);
});

test('T10 límites en segundos y diagnóstico privado',async()=>{
  for(const n of [1,59,3600,3601]){
    const r=response();
    auth.guardarSesion(r,{...session,expires_in:n});
    assert.ok(r.headers['Set-Cookie'][0].includes('Max-Age='+Math.min(n,3600)+';'));
  }
  for(const n of [0.5,-1,NaN,Infinity]) assert.equal(auth.sesionCompleta({...session,expires_in:n}),false);
  queue.push([{error_description:'MARCADOR_PRIVADO'},400],[session],[{message:'MARCADOR_PRIVADO'},500]);
  for(const action of ['login','begin_admin_email_code']){
    const r=await request('admin','','POST',{action,email,password:'demo'});
    assert.ok(r.code>=400);
    assert.doesNotMatch(JSON.stringify(r.body),/MARCADOR_PRIVADO|Supabase|SMTP/);
  }
});
