import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const CHANNEL = '@hermespunk';
const ORIGIN = 'https://raw.githubusercontent.com/neironkaworkegor-ctrl/raspisanie/main/data/';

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
  const headers = {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'",
  };
  return http.createServer(async (req, res) => {
    const send = (status, type, body) => { res.writeHead(status, { ...headers, 'Content-Type': type }); res.end(body); };
    try {
      const path = new URL(req.url, 'http://local').pathname;
      if (req.method !== 'GET') return send(405, 'application/json', '{}');
      if (path === '/healthz') return send(200, 'application/json', '{"ok":true}');
      if (path === '/api/access' || path.startsWith('/api/data/')) {
        const status = await permission(req);
        if (status !== 200) return send(status, 'application/json', JSON.stringify({
          error: status === 401 ? 'open_in_telegram' : status === 403 ? 'subscribe' : 'check_unavailable',
        }));
        if (path === '/api/access') return send(200, 'application/json', '{"ok":true}');
        const dataPath = path.slice('/api/data/'.length);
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
