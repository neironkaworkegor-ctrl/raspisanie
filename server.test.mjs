import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { validateInitData, isMember, makeServer } from './server.mjs';
const token = 'TEST_TOKEN_NOT_REAL';
function signed(date = Math.floor(Date.now()/1000), id = 42) {
  const p = new URLSearchParams({ auth_date: String(date), user: JSON.stringify({ id }) });
  const key = createHmac('sha256','WebAppData').update(token).digest();
  p.set('hash', createHmac('sha256',key).update([...p.entries()].sort().map(([k,v])=>`${k}=${v}`).join('\n')).digest('hex'));
  return p.toString();
}
test('signed Telegram identity; forged, duplicate, expired and future data rejected', () => {
  assert.equal(validateInitData(signed(),token),42);
  for (const bad of [signed().replace('42','43'),signed()+'&user=x', signed(1),signed(Math.floor(Date.now()/1000)+120)]) {
    assert.throws(()=>validateInitData(bad,token));
  }
});
test('only actual members pass',()=>{
  for (const status of ['member','administrator','creator']) assert.equal(isMember({status}),true);
  for (const status of ['left','kicked','unknown','restricted']) assert.equal(isMember({status}),false);
  assert.equal(isMember({status:'restricted',is_member:true}),true);
});
test('data blocked without auth, denied after unsubscribe, Telegram outage fails closed',async t=>{
  let member = {status:'member'}, calls = 0;
  const fetcher = async (url, opts)=>{
    if(url.includes('api.telegram.org')) {
      calls++;
      assert.deepEqual(JSON.parse(opts.body),{chat_id:'@hermespunk',user_id:42});
      if(member === null) throw new Error('offline');
      return Response.json({ok:true,result:member});
    }
    return Response.json({schemaVersion:1,groups:[]});
  };
  const server=makeServer({token,fetcher});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const url=`http://127.0.0.1:${server.address().port}`;
  const headers={'X-Telegram-Init-Data':signed()};
  assert.equal((await fetch(url+'/api/data/groups.json')).status,401);
  assert.equal(calls,0);
  assert.equal((await fetch(url+'/api/data/groups.json',{headers})).status,200);
  member={status:'left'};
  assert.equal((await fetch(url+'/api/data/groups.json',{headers})).status,403);
  member=null;
  assert.equal((await fetch(url+'/api/data/groups.json',{headers})).status,503);
  assert.equal((await fetch(url+'/data/groups.json')).status,404);
  assert.equal((await fetch(url+'/server.mjs')).status,404);
});
