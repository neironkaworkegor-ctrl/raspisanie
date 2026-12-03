import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const CHANNEL = '@hermespunk';
const ORIGIN = 'https://raw.githubusercontent.com/neironkaworkegor-ctrl/raspisanie/main/data/';

const RUC_API = 'https://api-schedule.ruc.su/api/v1';
const SARANSK = '844a7035-7a9a-11df-b9d8-005056bd3ce5';
const GUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const DAY_MS = 86400000;
const clean = value => typeof value === 'string' ? value.trim() : '';

function teacherMonday(value) {
  const ms = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(ms)) return null;
  const day = new Date(ms);
  return day.toISOString().slice(0, 10) === value && day.getUTCDay() === 1 ? ms : null;
}

function teacherWeek(payload, monday, id) {
  const base = teacherMonday(monday);
  if (String(payload?.date?.to_sch) !== monday.replaceAll('-', ''))
    throw new Error('RUC returned another week');
  const raw = payload.schedule;
  if (!raw || typeof raw !== 'object' || (Array.isArray(raw) && raw.length))
    throw new Error('Invalid RUC schedule');
  const days = Object.fromEntries(Array.from({ length: 7 }, (_, i) =>
    [new Date(base + DAY_MS * i).toISOString().slice(0, 10), []]));
  for (const rows of Object.values(raw)) {
    if (!Array.isArray(rows)) throw new Error('Invalid RUC timetable day');
    for (const row of rows) {
      const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(row.Data);
      const key = match && `${match[3]}-${match[2]}-${match[1]}`;
      if (!key || !Object.hasOwn(days, key) || row.FilialGUID !== SARANSK)
        throw new Error('RUC returned another date or branch');
      const classNumber = /^(?:(урок|пара)\s*)?(\d+)\.?$/i.exec(clean(String(row.Time ?? '')));
      const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
      const validTimes = time.test(row.Time_start) && time.test(row.Time_end) && row.Time_start < row.Time_end;
      days[key].push({
        number: classNumber ? Number(classNumber[2]) : 0,
        unit: classNumber?.[1]?.toLowerCase() === 'урок' ? 'урок' : 'пара',
        subject: clean(row.Discipline) || 'Занятие',
        group: clean(row.Group), room: clean(row.Classroom),
        type: clean(row.Type), subgroup: clean(row.SubGroup),
        start: validTimes ? row.Time_start : '', end: validTimes ? row.Time_end : '',
      });
    }
  }
  for (const rows of Object.values(days)) rows.sort((a, b) =>
    (a.start || '99').localeCompare(b.start || '99') || a.number - b.number || a.group.localeCompare(b.group, 'ru'));
  return { teacherId: id, week: monday, days, checkedAt: new Date().toISOString() };
}

export function validateInitData(raw, token, now = Date.now()) {
  if (typeof raw !== 'string' || raw.length > 16384) throw new Error('auth');
  const params = new URLSearchParams(raw);
  const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length) throw new Error('auth');
  const hash = params.get('hash');
  if (!/^[a-f0-9]{64}$/.test(hash || '')) throw new Error('auth');
  params.delete('hash');
  const check = [...params.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const expected = createHmac('sha256', secret).update(check).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) throw new Error('auth');
  const date = Number(params.get('auth_date'));
  if (!date || date * 1000 > now + 30000 || now - date * 1000 > 3600000) throw new Error('auth');
  const user = JSON.parse(params.get('user') || 'null');
  if (!Number.isSafeInteger(user?.id) || user.id <= 0) throw new Error('auth');
  return user.id;
}

export function isMember(member) {
  return ['creator', 'administrator', 'member'].includes(member?.status) ||
    (member?.status === 'restricted' && member.is_member === true);
}

export function makeServer({ token, fetcher = fetch, publicDir = new URL('./public/', import.meta.url) }) {
  if (!token) throw new Error('Set BOT_TOKEN in server secrets.');
  async function telegram(method, args) {
    const r = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args), signal: AbortSignal.timeout(10000),
    });
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error('telegram');
    return data.result;
  }
  async function permission(req) {
    let uid;
    try { uid = validateInitData(req.headers['x-telegram-init-data'], token); }
    catch { return 401; }
    try {
      return isMember(await telegram('getChatMember', { chat_id: CHANNEL, user_id: uid })) ? 200 : 403;
    } catch { return 503; }
  }
  const teacherCache = new Map();
  async function getTeacherData(key, route, ttl, normalize, force = false) {
    const current = teacherCache.get(key);
    if (current && (current.pending || (!force && current.expires > Date.now()))) return current.promise;
    if (teacherCache.size >= 128 && !current) {
      const disposable = [...teacherCache].find(([, entry]) => !entry.pending);
      if (disposable) teacherCache.delete(disposable[0]);
    }
    const entry = { pending: true, expires: 0 };
    entry.promise = (async () => {
      const response = await fetcher(RUC_API + route, {
        headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000), redirect: 'error',
      });
      if (!response.ok) throw new Error('RUC unavailable');
      const result = normalize(await response.json());
      entry.pending = false;
      entry.expires = Date.now() + ttl;
      return result;
    })().catch(error => {
      if (teacherCache.get(key) === entry) teacherCache.delete(key);
      throw error;
    });
    if (teacherCache.size < 128 || current) teacherCache.set(key, entry);
    return entry.promise;
  }
  const headers = {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'",
  };
  return http.createServer(async (req, res) => {
    const send = (status, type, body) => { res.writeHead(status, { ...headers, 'Content-Type': type }); res.end(body); };
    try {
      const requestURL = new URL(req.url, 'http://local');
      const path = requestURL.pathname;
      if (req.method !== 'GET') return send(405, 'application/json', '{}');
      if (path === '/healthz') return send(200, 'application/json', '{"ok":true}');
      if (path === '/api/access' || path.startsWith('/api/data/')) {
        const status = await permission(req);
        if (status !== 200) return send(status, 'application/json', JSON.stringify({
          error: status === 401 ? 'open_in_telegram' : status === 403 ? 'subscribe' : 'check_unavailable',
        }));
        if (path === '/api/access') return send(200, 'application/json', '{"ok":true}');
        const dataPath = path.slice('/api/data/'.length);
        if (dataPath === 'teachers' || dataPath.startsWith('teachers/')) {
          const force = requestURL.searchParams.get('refresh') === '1';
          try {
            if (dataPath === 'teachers') {
              const list = await getTeacherData('teachers', '/get_employees/' + SARANSK, 15 * 60_000, rows => {
                if (!Array.isArray(rows) || !rows.length) throw new Error('Invalid RUC teacher list');
                const people = new Map();
                for (const row of rows) {
                  const name = clean(row?.Name);
                  if (name && GUID.test(row?.GUID)) people.set(row.GUID, { id: row.GUID, name });
                }
                if (!people.size) throw new Error('Empty RUC teacher list');
                return [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
              });
              return send(200, 'application/json; charset=utf-8', JSON.stringify({ teachers: list }));
            }
            const [, teacher, week, extra] = dataPath.split('/');
            if (extra !== undefined || !GUID.test(teacher) || !/^20\d{2}-\d{2}-\d{2}$/.test(week) || teacherMonday(week) === null)
              return send(404, 'application/json', '{}');
            const result = await getTeacherData(dataPath,
              '/get_schedule/employee/' + SARANSK + '/' + teacher + '/' + week.replaceAll('-', '.'),
              90_000, payload => teacherWeek(payload, week, teacher), force);
            return send(200, 'application/json; charset=utf-8', JSON.stringify(result));
          } catch {
            return send(502, 'application/json', '{"error":"teacher_schedule_unavailable"}');
          }
        }
        if (!/^(groups\.json|years\/[a-f0-9-]{36}\.json)$/.test(dataPath)) return send(404, 'application/json', '{}');
        const upstream = await fetcher(ORIGIN + dataPath, { signal: AbortSignal.timeout(15000), redirect: 'error' });
        if (!upstream.ok) return send(502, 'application/json', '{"error":"schedule_unavailable"}');
        const body = await upstream.text();
        JSON.parse(body);
        return send(200, 'application/json; charset=utf-8', body);
      }
      const file = { '/': ['index.html', 'text/html'], '/index.html': ['index.html', 'text/html'],
        '/app.js': ['app.js', 'text/javascript'], '/gate.js': ['gate.js', 'text/javascript'] }[path];
      if (!file) return send(404, 'text/plain', 'Not found');
      return send(200, file[1] + '; charset=utf-8', await readFile(new URL(file[0], publicDir)));
    } catch { send(503, 'application/json', '{"error":"temporarily_unavailable"}'); }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = makeServer({ token: process.env.BOT_TOKEN });
  server.listen(Number(process.env.PORT || 3000), '0.0.0.0', () => console.log('Schedule server started'));
}
