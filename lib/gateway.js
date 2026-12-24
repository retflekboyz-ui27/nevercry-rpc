// Discord Gateway + presence manager (OAuth bearer token, scope sdk.social_layer_presence).
import { API } from './oauth.js';
import { buildActivity, buildPresence, effectiveGatewayStatus, identifyKey, identifyProperties, wantsGateway } from './presence.js';

export const GATEWAY_URL = 'wss://gateway.discord.gg/?v=9&encoding=json';
const INTENTS = (1 << 12) | (1 << 18) | (1 << 19) | (1 << 22) | (1 << 23) | (1 << 27) | (1 << 28) | (1 << 29);
const CAPABILITIES = (1 << 4) | (1 << 5) | (1 << 12) | (1 << 16);
const OPEN_TIMEOUT = 20000;

class GatewaySession {
  constructor({ token, onClose, properties }) {
    this.token = token;
    this.onClose = onClose;
    this.properties = properties || identifyProperties(null);
    this.ws = null;
    this.seq = 0;
    this.ack = true;
    this.closed = false;
    this.ready = false;
    this.heartbeat = null;
    this.heartbeatTimer = null;
    this.readyResolve = null;
    this.readyReject = null;
    this.timer = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
      this.timer = setTimeout(() => this.fail(new Error('Gateway connection timed out')), OPEN_TIMEOUT);
      let ws;
      try { ws = new WebSocket(GATEWAY_URL); } catch (e) { return this.fail(e); }
      this.ws = ws;
      ws.addEventListener('message', ev => this.onMessage(String(ev.data)));
      ws.addEventListener('close', ev => this.onWsClose(ev.code, ev.reason));
      ws.addEventListener('error', () => { /* close follows */ });
    });
  }

  fail(err) {
    clearTimeout(this.timer);
    if (this.readyReject) this.readyReject(err);
    this.readyReject = null;
    this.readyResolve = null;
  }

  send(op, d) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try { this.ws.send(JSON.stringify({ op, d })); return true; } catch { return false; }
  }

  sendPresence(activity, status = 'online') {
    return this.send(3, buildPresence({ status }, activity));
  }

  onMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (typeof msg.s === 'number') this.seq = msg.s;
    switch (msg.op) {
      case 10: { // HELLO
        const interval = (msg.d && msg.d.heartbeat_interval) || 41250;
        this.startHeartbeat(interval);
        this.send(2, {
          capabilities: CAPABILITIES,
          intents: INTENTS,
          token: /^Bearer\s/i.test(this.token) ? this.token : 'Bearer ' + this.token,
          properties: this.properties
        });
        break;
      }
      case 1: this.send(1, this.seq || null); break;
      case 11: this.ack = true; break;
      case 7: this.close(4000, 'reconnect requested'); break;
      case 9: this.close(4000, 'invalid session'); break;
      case 0:
        if (msg.t === 'READY') {
          this.ready = true;
          clearTimeout(this.timer);
          if (this.readyResolve) this.readyResolve();
          this.readyResolve = null;
          this.readyReject = null;
        }
        break;
    }
  }

  startHeartbeat(interval) {
    clearInterval(this.heartbeat);
    clearTimeout(this.heartbeatTimer);
    const beat = () => {
      if (this.closed) return;
      if (!this.ack) { this.close(4009, 'heartbeat ack missed'); return; }
      this.ack = false;
      this.send(1, this.seq || null);
    };
    this.heartbeatTimer = setTimeout(beat, Math.floor(interval * Math.random()));
    this.heartbeat = setInterval(beat, interval);
  }

  close(code = 1000, reason = 'client disconnect') {
    this.closed = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.heartbeatTimer);
    clearTimeout(this.timer);
    try { if (this.ws && this.ws.readyState <= 1) this.ws.close(code, reason); } catch {}
  }

  onWsClose(code, reason) {
    const wasClosed = this.closed;
    this.closed = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.heartbeatTimer);
    clearTimeout(this.timer);
    if (this.readyReject) {
      this.fail(new Error(`Gateway closed before ready (${code})`));
      return;
    }
    if (!wasClosed && this.onClose) this.onClose(code, reason || '');
  }
}

export class PresenceManager {
  constructor({ appId, getToken, saveUser, log = () => {}, autoReconnect = true }) {
    this.appId = appId;
    this.getToken = getToken;
    this.saveUser = saveUser;
    this.log = log;
    this.autoReconnect = autoReconnect;
    this.sessions = new Map(); // userId -> { sess, ready }
    this.locks = new Map();
    this.assetCache = new Map();
    this.reconnectTimers = new Map();
    this.shuttingDown = false;
  }

  withLock(userId, fn) {
    const prev = this.locks.get(userId) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const stored = next.finally(() => { if (this.locks.get(userId) === stored) this.locks.delete(userId); });
    this.locks.set(userId, stored);
    return stored;
  }

  makeAssetResolver(token) {
    return async raw => {
      const s = String(raw || '').trim();
      if (!s) return null;
      if (/^(mp:|spotify:|youtube:|twitch:)/.test(s)) return s;
      if (/^\d{17,20}$/.test(s)) return s;
      if (/^https?:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//i.test(s)) {
        return 'mp:' + s.replace(/^https?:\/\/[^/]+\//i, '');
      }
      if (!/^https?:\/\//i.test(s)) return null;
      if (this.assetCache.has(s)) return this.assetCache.get(s);
      try {
        const r = await fetch(`${API}/applications/${this.appId}/external-assets`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls: [s] })
        });
        if (!r.ok) return null;
        const arr = await r.json();
        const p = Array.isArray(arr) && arr[0] && arr[0].external_asset_path;
        if (!p) return null;
        const val = 'mp:' + p;
        if (this.assetCache.size > 500) this.assetCache.clear();
        this.assetCache.set(s, val);
        return val;
      } catch { return null; }
    };
  }

  async sendToGateway(user, activity, status = 'online') {
    const properties = identifyProperties(user.cfg);
    const propsKey = identifyKey(user.cfg);
    const entry = this.sessions.get(user.id);
    if (entry && entry.ready && !entry.sess.closed && entry.propsKey === propsKey) {
      const ok = entry.sess.sendPresence(activity, status);
      if (ok) return true;
      this.dropSession(user.id, true, entry.sess);
    } else if (entry) {
      // Mode/device changed: Discord only classifies the platform during
      // identify, so close the old session and open a fresh one.
      this.dropSession(user.id, true);
    }
    const token = await this.getToken(user);
    const sess = new GatewaySession({
      token,
      properties,
      onClose: (code, reason) => {
        this.log(`gateway closed user=${user.id} code=${code} ${reason}`);
        this.dropSession(user.id, false, sess);
        if (this.autoReconnect && !this.shuttingDown && wantsGateway(user.cfg)) this.scheduleReconnect(user);
      }
    });
    this.sessions.set(user.id, { sess, ready: false, propsKey });
    await sess.connect();
    const cur = this.sessions.get(user.id);
    if (cur && cur.sess === sess) cur.ready = true;
    if (sess.closed) throw new Error('Gateway closed right after connecting');
    const ok = sess.sendPresence(activity, status);
    if (!ok) throw new Error('Failed to send presence update');
    return true;
  }

  dropSession(userId, close, onlyIf) {
    const cur = this.sessions.get(userId);
    if (!cur) return;
    if (onlyIf && cur.sess !== onlyIf) return;
    this.sessions.delete(userId);
    if (close) { try { cur.sess.close(1000, 'replaced'); } catch {} }
  }

  scheduleReconnect(user) {
    if (this.reconnectTimers.has(user.id)) return;
    const t = setTimeout(() => {
      this.reconnectTimers.delete(user.id);
      if (!wantsGateway(user.cfg) || this.shuttingDown) return;
      this.push(user).catch(err => this.log(`reconnect failed user=${user.id}: ${err.message}`));
    }, 4000);
    this.reconnectTimers.set(user.id, t);
  }

  push(user) {
    return this.withLock(user.id, async () => {
      const cfg = user.cfg || {};
      const token = await this.getToken(user);
      const activity = cfg.presence ? await buildActivity(cfg, {
        appId: this.appId,
        resolveAsset: this.makeAssetResolver(token)
      }) : null;
      await this.sendToGateway(user, activity, effectiveGatewayStatus(cfg));
      user.lastOk = Date.now();
      user.transport = 'Gateway';
      await this.saveUser(user);
      return true;
    });
  }

  clear(user) {
    return this.withLock(user.id, async () => {
      user.cfg = { ...(user.cfg || {}), presence: false, statusOn: false };
      await this.saveUser(user);
      const entry = this.sessions.get(user.id);
      if (entry && entry.ready && !entry.sess.closed) {
        entry.sess.sendPresence(null, 'invisible');
        const sess = entry.sess;
        setTimeout(() => { try { sess.close(1000, 'stopped'); } catch {} }, 250);
      }
      this.sessions.delete(user.id);
      const timer = this.reconnectTimers.get(user.id);
      if (timer) { clearTimeout(timer); this.reconnectTimers.delete(user.id); }
      return true;
    });
  }

  isActive(userId) {
    const e = this.sessions.get(userId);
    return !!(e && e.ready && !e.sess.closed);
  }

  matchesConfig(userId, cfg) {
    const e = this.sessions.get(userId);
    return !!(e && e.ready && !e.sess.closed && e.propsKey === identifyKey(cfg));
  }

  shutdown() {
    this.shuttingDown = true;
    for (const t of this.reconnectTimers.values()) clearTimeout(t);
    this.reconnectTimers.clear();
    for (const e of this.sessions.values()) { try { e.sess.close(1000, 'server shutdown'); } catch {} }
    this.sessions.clear();
  }
}
