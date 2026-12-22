import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {conexionTLS} from '../api/_neon-tls.ts';

const base = 'postgresql://test:p%40ss%23%2B@db.invalid:5432/local';
test('pg verifica TLS en conexiones remotas y conserva credenciales y opciones', async () => {
  const warnings = [];
  const listener = w => warnings.push(w.message);
  process.on('warning', listener);
  try {
    for (const mode of ['', 'prefer','require','verify-ca','verify-full','disable','no-verify']) {
      const texto = conexionTLS(base+'?channel_binding=require&application_name=a%2Bb&ssl=0'+(mode?'&sslmode='+mode:''));
      const params = new URL(texto).searchParams;
      assert.deepEqual(params.getAll('sslmode'),['verify-full']);
      assert.equal(params.get('channel_binding'),'require');
      assert.equal(params.get('application_name'),'a+b');
      assert.equal(conexionTLS(texto),texto);
      const client = new pg.Client({connectionString:texto});
      assert.equal(client.password,'p@ss#+');
      assert.equal(client.host,'db.invalid');
      assert.ok(client.ssl);
      assert.notEqual(client.ssl.rejectUnauthorized,false);
      assert.equal(client.ssl.checkServerIdentity,undefined);
    }
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(!warnings.some(w=>w.includes('SSL modes')));
  } finally { process.off('warning',listener); }
});
test('solo desarrollo local admite desactivar TLS de forma expresa', t=>{
  const original = {...process.env};
  t.after(()=>{process.env.NODE_ENV=original.NODE_ENV; if(original.NODE_ENV===undefined)delete process.env.NODE_ENV;
    if(original.VERCEL===undefined)delete process.env.VERCEL;else process.env.VERCEL=original.VERCEL;});
  process.env.NODE_ENV='development';
  delete process.env.VERCEL;
  const url='postgres://localhost/db?sslmode=disable';
  assert.equal(conexionTLS(url),url);
  assert.match(conexionTLS(url+'&host=db.invalid'),/sslmode=verify-full/);
  process.env.VERCEL='1';
  assert.match(conexionTLS(url),/sslmode=verify-full/);
  delete process.env.VERCEL;
  process.env.NODE_ENV='production';
  assert.match(conexionTLS(url),/sslmode=verify-full/);
});
test('configuracion incorrecta no muestra la URL',()=>{
  assert.throws(()=>conexionTLS('postgres://clave-privada@['),e=>!e.input && !e.stack.includes('clave-privada'));
});
