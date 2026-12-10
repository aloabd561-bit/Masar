// BOLTS game server: public rooms, friends online status and cloud saves.
// Served at /api/* and stored in Netlify Blobs.
import { getStore } from '@netlify/blobs';

const ROOM_TTL = 60 * 1000; // a listed room is refreshed every 20 s by its host
const ONLINE_TTL = 2 * 60 * 1000; // presence beats every 45 s
const MAX_SAVE = 256 * 1024;
const ROOM_RE = /^[A-Z0-9]{5}$/;
const FRIEND_RE = /^[A-Z0-9]{6,8}$/;
const SAVE_RE = /^[A-Za-z0-9_-]{20,40}$/;
// cloud saves written before this server may sit in one of these stores
const OLD_SAVE_STORES = ['saves', 'cloud-saves', 'cloudsaves', 'bolts-saves', 'cloud', 'save'];

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const live = () => getStore({ name: 'bolts-live', consistency: 'strong' });
const saves = () => getStore({ name: 'bolts-saves', consistency: 'strong' });
const clean = (s, n) => String(s == null ? '' : s).replace(/[<>]/g, '').trim().slice(0, n);
const int = (v, lo, hi, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const body = async (req) => { try { return await req.json(); } catch (e) { return null; } };

async function rooms(req, url) {
  const st = live();
  if (req.method === 'GET') {
    const now = Date.now(), out = [];
    const { blobs } = await st.list({ prefix: 'room/' });
    await Promise.all(blobs.map(async ({ key }) => {
      const r = await st.get(key, { type: 'json' }).catch(() => null);
      if (r && now - r.t < ROOM_TTL) out.push({ code: r.code, host: r.host, mode: r.mode, players: r.players, max: r.max });
      else await st.delete(key).catch(() => {});
    }));
    return json({ rooms: out.slice(0, 50) });
  }
  if (req.method === 'POST') {
    const b = await body(req);
    const code = clean(b && b.code, 5).toUpperCase();
    if (!ROOM_RE.test(code)) return json({ error: 'bad code' }, 400);
    const max = int(b.max, 2, 4, 4);
    await st.setJSON('room/' + code, { code, host: clean(b.host, 16) || 'Player', mode: clean(b.mode, 16) || 'any', players: int(b.players, 1, max, 1), max, t: Date.now() });
    return json({ ok: true });
  }
  if (req.method === 'DELETE') {
    const code = clean(url.searchParams.get('code'), 5).toUpperCase();
    if (!ROOM_RE.test(code)) return json({ error: 'bad code' }, 400);
    await st.delete('room/' + code);
    return json({ ok: true });
  }
  return json({ error: 'method not allowed' }, 405);
}

async function presence(req, url) {
  const st = live();
  if (req.method === 'POST') {
    const b = await body(req);
    const code = clean(b && b.code, 8).toUpperCase();
    if (!FRIEND_RE.test(code)) return json({ error: 'bad code' }, 400);
    const room = b.room ? clean(b.room, 5).toUpperCase() : null;
    await st.setJSON('who/' + code, { name: clean(b.name, 16) || 'Player', level: int(b.level, 1, 9999, 1), room: room && ROOM_RE.test(room) ? room : null, t: Date.now() });
    return json({ ok: true });
  }
  if (req.method === 'GET') {
    const codes = [...new Set(String(url.searchParams.get('codes') || '').split(',').map((c) => c.trim().toUpperCase()).filter((c) => FRIEND_RE.test(c)))].slice(0, 50);
    const now = Date.now(), friends = {};
    await Promise.all(codes.map(async (c) => {
      const p = await st.get('who/' + c, { type: 'json' }).catch(() => null);
      if (!p) { friends[c] = null; return; }
      const online = now - p.t < ONLINE_TTL;
      friends[c] = { name: p.name, level: p.level, online, room: online ? p.room : null };
    }));
    return json({ friends });
  }
  return json({ error: 'method not allowed' }, 405);
}

async function save(req, id) {
  if (!SAVE_RE.test(id)) return json({ error: 'bad id' }, 400);
  if (req.method === 'PUT' || req.method === 'POST') {
    const text = await req.text();
    if (text.length > MAX_SAVE) return json({ error: 'too big' }, 413);
    let data; try { data = JSON.parse(text); } catch (e) { return json({ error: 'bad json' }, 400); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return json({ error: 'bad save' }, 400);
    await saves().setJSON(id, { save: data, t: Date.now() });
    return json({ ok: true });
  }
  if (req.method === 'GET') {
    const got = await saves().get(id, { type: 'json' }).catch(() => null);
    if (got && got.save) return json({ save: got.save });
    for (const name of OLD_SAVE_STORES) {
      const old = await getStore(name).get(id, { type: 'json' }).catch(() => null);
      if (old && typeof old === 'object') return json({ save: old.save && typeof old.save === 'object' ? old.save : old });
    }
    return json({ error: 'not found' }, 404);
  }
  return json({ error: 'method not allowed' }, 405);
}

export default async (req) => {
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  try {
    if (parts[0] === 'rooms' && parts.length === 1) return await rooms(req, url);
    if (parts[0] === 'presence' && parts.length === 1) return await presence(req, url);
    if (parts[0] === 'save' && parts.length === 2) return await save(req, decodeURIComponent(parts[1]));
    return json({ error: 'not found' }, 404);
  } catch (e) {
    return json({ error: 'server error' }, 500);
  }
};

export const config = { path: '/api/*' };
