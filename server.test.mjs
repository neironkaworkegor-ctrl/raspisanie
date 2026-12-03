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

test('teacher queries remain behind the subscription gate and honor the selected week', async t => {
  const branch = '844a7035-7a9a-11df-b9d8-005056bd3ce5';
  const teacher = '3f8a5676-83c6-11e1-9e2b-001517777135';
  let member = true, lookups = 0, wrongBranch = false, weekLookups = 0;
  const server = makeServer({ token, fetcher: async url => {
    if (url.startsWith('https://api.telegram.org/')) return Response.json({ ok: true, result: { status: member ? 'member' : 'left' } });
    if (url.endsWith('/get_employees/' + branch)) { lookups++; return Response.json([{ GUID: teacher, Name: 'Тестовый Преподаватель', Position: 'Должность' }]); }
    assert.ok(url.endsWith('/get_schedule/employee/' + branch + '/' + teacher + '/2026.11.30'));
    weekLookups++;
    return Response.json({ date: { to_sch: '20261130' }, schedule: { monday: [{
      FilialGUID: wrongBranch ? 'wrong-branch' : branch, Data: '30.11.2026', Time: 'Пара 1',
      Time_start: '08:00', Time_end: '09:30', Discipline: 'Предмет', Group: 'Тестовая группа',
      Classroom: '210', Type: 'Лекция', SubGroup: '',
    }] } });
  } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/data/teachers`;
  const headers = { 'X-Telegram-Init-Data': signed() };
  const path = '/' + teacher + '/2026-11-30';
  assert.equal((await fetch(base)).status, 401);
  assert.equal((await fetch(base + path)).status, 401);
  assert.equal(lookups, 0);
  assert.deepEqual(await (await fetch(base, { headers })).json(), { teachers: [{ id: teacher, name: 'Тестовый Преподаватель' }] });
  assert.equal((await fetch(base, { headers })).status, 200);
  assert.equal(lookups, 1);
  assert.equal((await fetch(base + '/' + teacher + '/2026-11-31', { headers })).status, 404);
  assert.equal((await fetch(base + '/' + teacher + '/2026-12-01', { headers })).status, 404);
  const week = await (await fetch(base + path, { headers })).json();
  assert.equal(week.teacherId, teacher);
  assert.equal(Object.keys(week.days).length, 7);
  assert.equal(week.days['2026-11-30'][0].group, 'Тестовая группа');
  assert.equal(week.days['2026-11-30'][0].start, '08:00');
  assert.equal(weekLookups, 1);
  wrongBranch = true;
  assert.equal((await fetch(base + path + '?refresh=1', { headers })).status, 502);
  member = false;
  assert.equal((await fetch(base + path, { headers })).status, 403);
});
