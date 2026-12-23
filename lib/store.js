// Persistence layer: local JSON file (dev / single host) or Upstash Redis REST (Vercel + worker).
import fs from 'node:fs';
import path from 'node:path';

function cleanSessions(db, now = Date.now()) {
  let changed = false;
  for (const [sid, s] of Object.entries(db.sessions || {})) {
    if (!s || (s.expiresAt && now > s.expiresAt)) { delete db.sessions[sid]; changed = true; }
  }
  return changed;
}

const randomId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

export class FileStore {
  constructor({ dataDir }) {
    this.kind = 'file';
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'db.json');
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.db = { sessions: {}, users: {}, oauthStates: {}, heartbeat: null };
    try {
      const loaded = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.db = {
        sessions: loaded.sessions || {},
        users: loaded.users || {},
        oauthStates: loaded.oauthStates || {},
        heartbeat: loaded.heartbeat || null
      };
    } catch {}
    this.timer = null;
  }

  async init() {}

  flush(now = false) {
    if (now) {
      clearTimeout(this.timer); this.timer = null;
      try {
        const tmp = this.file + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(this.db), { mode: 0o600 });
        fs.renameSync(tmp, this.file);
      } catch (e) { console.error('store flush:', e.message); }
      return;
    }
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(true), 150);
    if (this.timer.unref) this.timer.unref();
  }

  async getSession(sid) {
    const s = this.db.sessions[sid];
    if (!s) return null;
    if (s.expiresAt && Date.now() > s.expiresAt) { delete this.db.sessions[sid]; this.flush(); return null; }
    return structuredClone(s);
  }

  async setSession(sid, value, ttlSec = 0) {
    this.db.sessions[sid] = { ...value, ...(ttlSec ? { expiresAt: Date.now() + ttlSec * 1000 } : {}) };
    cleanSessions(this.db);
    this.flush();
  }

  async deleteSession(sid) {
    if (sid in this.db.sessions) { delete this.db.sessions[sid]; this.flush(); }
  }

  async deleteSessionsForUser(userId) {
    for (const [sid, s] of Object.entries(this.db.sessions)) {
      if (s && String(s.userId) === String(userId)) delete this.db.sessions[sid];
    }
    this.flush();
  }

  async setOAuthState(state, ttlSec = 600) {
    const now = Date.now();
    for (const [k, exp] of Object.entries(this.db.oauthStates)) if (!exp || now > exp) delete this.db.oauthStates[k];
    this.db.oauthStates[state] = now + ttlSec * 1000;
    this.flush();
  }

  async consumeOAuthState(state) {
    const exp = this.db.oauthStates[state];
    delete this.db.oauthStates[state];
    if (exp === undefined) return false;
    this.flush();
    return Date.now() <= exp;
  }

  async getUser(id) {
    const u = this.db.users[id];
    return u ? structuredClone(u) : null;
  }

  async saveMedia(id, mime, data) {
    if (!/^[a-f0-9]{16,64}$/.test(String(id))) return false;
    const dir = path.join(this.dataDir, 'media');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, id + '.bin'), data, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ mime }), { mode: 0o600 });
    return true;
  }

  async getMedia(id) {
    if (!/^[a-f0-9]{16,64}$/.test(String(id))) return null;
    try {
      const dir = path.join(this.dataDir, 'media');
      const meta = JSON.parse(fs.readFileSync(path.join(dir, id + '.json'), 'utf8'));
      const data = fs.readFileSync(path.join(dir, id + '.bin'));
      return { mime: meta.mime, data };
    } catch { return null; }
  }

  async listUsers() {
    return Object.values(this.db.users).map(u => structuredClone(u));
  }

  async updateUser(id, fn) {
    const cur = this.db.users[id];
    if (!cur) return null;
    const draft = structuredClone(cur);
    const out = fn(draft);
    const next = out === undefined ? draft : out;
    if (next) { this.db.users[id] = structuredClone(next); this.flush(); }
    return next ? structuredClone(next) : null;
  }

  async createUser(id, init) {
    if (!this.db.users[id]) { this.db.users[id] = structuredClone(init); this.flush(); }
    return this.db.users[id] ? structuredClone(this.db.users[id]) : null;
  }

  async deleteUser(id) {
    if (id in this.db.users) { delete this.db.users[id]; this.flush(); }
  }

  async setHeartbeat(value, ttlMs = 15000) {
    this.db.heartbeat = { ...value, at: Date.now(), expiresAt: Date.now() + ttlMs };
    this.flush();
  }

  async getHeartbeat() {
    const h = this.db.heartbeat;
    if (!h) return null;
    if (h.expiresAt && Date.now() > h.expiresAt) return null;
    return h;
  }
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

export class RedisStore {
  constructor({ url, token, prefix = 'nc' }) {
    this.kind = 'redis';
    this.url = url.replace(/\/$/, '');
    this.token = token;
    this.prefix = prefix;
    this.usersKey = `${prefix}:users`;
    this.sessionsKey = `${prefix}:sessions`;
    this.lockKey = `${prefix}:lock`;
    this.heartbeatKey = `${prefix}:worker`;
    this.statePrefix = `${prefix}:oauth:`;
  }

  async cmd(...args) {
    const r = await fetch(this.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args.map(a => (typeof a === 'object' && a !== null ? JSON.stringify(a) : String(a))))
    });
    const text = await r.text();
    let j;
    try { j = JSON.parse(text); } catch { throw new Error('Redis error (' + r.status + '): ' + text.slice(0, 120)); }
    if (!r.ok || j.error) throw new Error('Redis error: ' + (j.error || r.status));
    return j.result;
  }

  async init() {}

  async lock(fn) {
    const token = randomId();
    for (let i = 0; i < 40; i++) {
      const ok = await this.cmd('SET', this.lockKey, token, 'NX', 'PX', '5000');
      if (ok === 'OK') {
        try { return await fn(); }
        finally {
          try {
            const cur = await this.cmd('GET', this.lockKey);
            if (cur === token) await this.cmd('DEL', this.lockKey);
          } catch {}
        }
      }
      await sleep(120);
    }
    throw new Error('Storage busy, please retry');
  }

  async readMap(key) {
    const raw = await this.cmd('GET', key);
    if (!raw) return {};
    try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
  }

  async writeMap(key, map) { await this.cmd('SET', key, JSON.stringify(map)); }

  async getSession(sid) {
    const sessions = await this.readMap(this.sessionsKey);
    const s = sessions[sid];
    if (!s) return null;
    if (s.expiresAt && Date.now() > s.expiresAt) {
      await this.lock(async () => {
        const cur = await this.readMap(this.sessionsKey);
        if (cur[sid] && cur[sid].expiresAt && Date.now() > cur[sid].expiresAt) {
          delete cur[sid]; await this.writeMap(this.sessionsKey, cur);
        }
      }).catch(() => {});
      return null;
    }
    return s;
  }

  async setSession(sid, value, ttlSec = 0) {
    await this.lock(async () => {
      const sessions = await this.readMap(this.sessionsKey);
      cleanSessions({ sessions });
      sessions[sid] = { ...value, ...(ttlSec ? { expiresAt: Date.now() + ttlSec * 1000 } : {}) };
      await this.writeMap(this.sessionsKey, sessions);
    });
  }

  async deleteSession(sid) {
    await this.lock(async () => {
      const sessions = await this.readMap(this.sessionsKey);
      if (sid in sessions) { delete sessions[sid]; await this.writeMap(this.sessionsKey, sessions); }
    });
  }

  async deleteSessionsForUser(userId) {
    await this.lock(async () => {
      const sessions = await this.readMap(this.sessionsKey);
      let changed = false;
      for (const [sid, s] of Object.entries(sessions)) {
        if (s && String(s.userId) === String(userId)) { delete sessions[sid]; changed = true; }
      }
      if (changed) await this.writeMap(this.sessionsKey, sessions);
    });
  }

  async setOAuthState(state, ttlSec = 600) {
    await this.cmd('SET', this.statePrefix + state, '1', 'EX', ttlSec);
  }

  async consumeOAuthState(state) {
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(String(state || ''))) return false;
    const key = this.statePrefix + state;
    return this.lock(async () => {
      const cur = await this.cmd('GET', key);
      if (!cur) return false;
      await this.cmd('DEL', key);
      return true;
    });
  }

  async getUser(id) {
    const users = await this.readMap(this.usersKey);
    return users[id] || null;
  }

  async saveMedia(id, mime, data) {
    if (!/^[a-f0-9]{16,64}$/.test(String(id))) return false;
    await this.cmd('SET', `${this.prefix}:media:${id}`, JSON.stringify({
      mime,
      data: Buffer.from(data).toString('base64')
    }));
    return true;
  }

  async getMedia(id) {
    if (!/^[a-f0-9]{16,64}$/.test(String(id))) return null;
    const raw = await this.cmd('GET', `${this.prefix}:media:${id}`);
    if (!raw) return null;
    try {
      const j = JSON.parse(raw);
      if (!j || typeof j.mime !== 'string' || typeof j.data !== 'string') return null;
      return { mime: j.mime, data: Buffer.from(j.data, 'base64') };
    } catch { return null; }
  }

  async listUsers() {
    const users = await this.readMap(this.usersKey);
    return Object.values(users);
  }

  async createUser(id, init) {
    return this.lock(async () => {
      const users = await this.readMap(this.usersKey);
      if (!users[id]) { users[id] = init; await this.writeMap(this.usersKey, users); }
      return users[id] || null;
    });
  }

  async updateUser(id, fn) {
    return this.lock(async () => {
      const users = await this.readMap(this.usersKey);
      const cur = users[id];
      if (!cur) return null;
      const out = fn(cur);
      const next = out === undefined ? cur : out;
      if (next) { users[id] = next; await this.writeMap(this.usersKey, users); }
      return next || null;
    });
  }

  async deleteUser(id) {
    await this.lock(async () => {
      const users = await this.readMap(this.usersKey);
      if (id in users) { delete users[id]; await this.writeMap(this.usersKey, users); }
    });
  }

  async setHeartbeat(value, ttlMs = 15000) {
    await this.cmd('SET', this.heartbeatKey, JSON.stringify({ ...value, at: Date.now() }), 'PX', ttlMs);
  }

  async getHeartbeat() {
    const raw = await this.cmd('GET', this.heartbeatKey);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }
}

export function storeFromEnv(env = process.env) {
  const dataDir = env.DATA_DIR || path.resolve('data');
  const hasRedis = !!(env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN);
  if (hasRedis) return new RedisStore({ url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN, prefix: env.REDIS_PREFIX || 'nc' });
  if (env.VERCEL) throw new Error('Storage not configured: set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN in Vercel project env vars');
  return new FileStore({ dataDir });
}
