// Shared HTTP app (OAuth + API + static files). Used by local.js and Vercel api/index.js.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DEFAULT_CFG, cleanCfg, cleanCard } from './presence.js';
import { oauthAuthorizeUrl, exchangeCode, fetchMe, avatarUrl, ensureAccessToken } from './oauth.js';
import { createVerifier } from './verify.js';
import { createGames } from './games.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const newId = () => crypto.randomBytes(8).toString('hex');

export function createApp({ store, config, log = (...a) => console.log(new Date().toISOString(), ...a), games, verifier: providedVerifier }) {
  const gameSearch = games || createGames({ cacheFile: config.gamesCache });
  const verifier = providedVerifier || createVerifier({ config, log });

  // ---------- HTTP helpers ----------
  function send(res, status, body, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(body);
  }
  const sendJson = (res, status, obj, headers) => send(res, status, JSON.stringify(obj), headers);
  const sendText = (res, status, text, type = 'text/plain; charset=utf-8') => send(res, status, text, { 'Content-Type': type });

  function parseCookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }

  function originFor(req) {
    if (config.publicUrl) return config.publicUrl;
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
    return `${proto}://${host}`;
  }

  function cookieHeader(origin, sid, maxAge) {
    const secure = origin.startsWith('https://') ? '; Secure' : '';
    return `${config.cookie}=${encodeURIComponent(sid)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
  }

  function readJson(req, limit = 256 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', c => {
        size += c.length;
        if (size > limit) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
      });
      req.on('error', reject);
    });
  }

  async function auth(req) {
    const sid = parseCookies(req)[config.cookie];
    if (!sid) return null;
    const s = await store.getSession(sid);
    if (!s) return null;
    const user = await store.getUser(s.userId);
    if (user && user.cfg && !Array.isArray(user.cfg.autoCards)) {
      // Legacy configs used shared presets for rotation; migration defaults automation off.
      const cleaned = cleanCfg({ ...user.cfg, rotOn: false, autoCards: [] }, user.cfg);
      await store.updateUser(user.id, cur => {
        if (!cur) return null;
        if (!cur.cfg || Array.isArray(cur.cfg.autoCards)) return cur;
        cur.cfg = cleaned;
        return cur;
      });
      user.cfg = cleaned;
    }
    return user;
  }

  async function freshToken(user) {
    const res = await ensureAccessToken(user, { clientId: config.clientId, clientSecret: config.clientSecret });
    if (res.changed) {
      await store.updateUser(user.id, cur => {
        if (!cur) return null;
        cur.accessToken = user.accessToken;
        if (user.refreshToken) cur.refreshToken = user.refreshToken;
        if (user.scopes !== undefined) cur.scopes = user.scopes;
        cur.tokenExpiresAt = user.tokenExpiresAt;
        cur.name = user.name ?? cur.name;
        cur.avatar = user.avatar ?? cur.avatar;
        return cur;
      });
    }
    return res.token;
  }

  function userActive(user) {
    const cfg = user.cfg || {};
    if (user.gatewayActive === true) return true;
    if (user.gatewayActive === false) return false;
    return !!(cfg.presence && user.lastOk);
  }

  function mePayload(user, verification) {
    const active = userActive(user);
    const cfg = user.cfg || {};
    return {
      user: { id: user.id, name: user.name, avatar: user.avatar || '' },
      active,
      rpcActive: !!(active && cfg.presence),
      statusActive: !!(active && cfg.statusOn),
      transport: active ? (user.transport || 'Gateway') : null,
      lastOk: user.lastOk || null,
      lastError: user.lastError || null,
      cfg: user.cfg,
      links: config.links,
      configured: config.configured,
      verified: !!(verification && verification.verified),
      verification: verification || {
        required: true, verified: false, inGuild: false, hasRole: false, needsAuth: false
      }
    };
  }

  function notLoggedIn(res) {
    return sendJson(res, 401, { configured: config.configured, links: config.links });
  }

  async function waitForAck(userId, reqId, timeoutMs = config.ackTimeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const cur = await store.getUser(userId);
      if (cur && cur.ackedReqId === reqId) return cur;
      await sleep(180);
    }
    return null;
  }

  async function workerOnline() {
    try { return !!(await store.getHeartbeat()); } catch { return false; }
  }

  // Queue a presence config update and (if worker is online) wait for its ack.
  // presence (RPC activity) and statusOn (online status) are independent switches;
  // either one keeps the gateway session alive.
  async function applyCfg(user, body, res) {
    const now = Date.now();
    const flagProvided = ('presence' in body && typeof body.presence === 'boolean')
      || ('statusOn' in body && typeof body.statusOn === 'boolean');
    const applyLive = body.apply === true;
    let reqId = '';
    let shouldApply = false;

    await store.updateUser(user.id, cur => {
      if (!cur) return null;
      const prev = cur.cfg || {};
      const next = cleanCfg(body, prev);
      if (body.presence === true) {
        next.presence = true;
        cur.activatedAt = now;
        cur.lastRotateAt = now;
      } else if (body.presence === false) {
        next.presence = false;
      }
      if (body.statusOn === true) next.statusOn = true;
      else if (body.statusOn === false) next.statusOn = false;
      cur.cfg = next;
      shouldApply = flagProvided || (applyLive && (next.presence || next.statusOn));
      if (shouldApply) {
        reqId = newId();
        cur.reqId = reqId;
      }
      return cur;
    });

    if (!shouldApply) return sendJson(res, 200, { ok: true, confirmed: true });
    if (!(await workerOnline())) return sendJson(res, 200, { ok: true, confirmed: false, queued: true });
    const ack = await waitForAck(user.id, reqId);
    if (!ack) return sendJson(res, 200, { ok: true, confirmed: false, queued: true });
    if (ack.ackedOk === false) {
      await store.updateUser(user.id, cur => {
        if (!cur) return null;
        if (body.presence === true) cur.cfg = { ...(cur.cfg || {}), presence: false };
        if (body.statusOn === true) cur.cfg = { ...(cur.cfg || {}), statusOn: false };
        if (!cur.cfg.presence && !cur.cfg.statusOn) cur.gatewayActive = false;
        return cur;
      });
      return sendJson(res, 502, { error: ack.ackError || 'Discord rejected presence' });
    }
    return sendJson(res, 200, { ok: true, confirmed: true });
  }

  // ---------- OAuth + static routes ----------
  async function handleOAuth(req, res, url) {
    const p = url.pathname;
    const origin = originFor(req);
    const redirectUri = origin + '/auth/callback';

    if (p === '/login') {
      if (!config.configured) return send(res, 302, '', { Location: '/?error=not_configured' });
      const state = crypto.randomBytes(24).toString('hex');
      await store.setOAuthState(state, 600);
      return send(res, 302, '', { Location: oauthAuthorizeUrl({ clientId: config.clientId, redirectUri, state, scope: config.scopes }) });
    }

    if (p === '/auth/callback') {
      if (!config.configured) return send(res, 302, '', { Location: '/?error=not_configured' });
      const state = url.searchParams.get('state') || '';
      const validState = await store.consumeOAuthState(state);
      if (!validState) {
        if (url.searchParams.get('error')) {
          log('oauth error:', url.searchParams.get('error'));
          return send(res, 302, '', { Location: '/?error=' + encodeURIComponent(url.searchParams.get('error')) });
        }
        return send(res, 302, '', { Location: '/?error=invalid_state' });
      }
      if (url.searchParams.get('error')) {
        log('oauth error:', url.searchParams.get('error'));
        return send(res, 302, '', { Location: '/?error=' + encodeURIComponent(url.searchParams.get('error')) });
      }
      const code = url.searchParams.get('code');
      if (!code) return send(res, 302, '', { Location: '/?error=missing_code' });
      try {
        const tok = await exchangeCode({ clientId: config.clientId, clientSecret: config.clientSecret, code, redirectUri });
        const me = await fetchMe(tok.access_token);
        const profile = {
          name: me.global_name || me.username || 'Discord User',
          username: me.username || '',
          avatar: avatarUrl(me),
          accessToken: tok.access_token,
          ...(tok.refresh_token ? { refreshToken: tok.refresh_token } : {}),
          ...(tok.scope || config.scopes ? { scopes: tok.scope || config.scopes } : {}),
          tokenExpiresAt: Date.now() + (tok.expires_in || 604800) * 1000,
          lastLogin: Date.now()
        };
        const existing = await store.getUser(me.id);
        if (existing) {
          await store.updateUser(me.id, cur => {
            if (!cur) return null;
            Object.assign(cur, profile);
            const hadAuto = cur.cfg && Array.isArray(cur.cfg.autoCards);
            cur.cfg = cleanCfg(hadAuto ? (cur.cfg || {}) : { ...(cur.cfg || {}), rotOn: false, autoCards: [] }, { ...DEFAULT_CFG, cards: [] });
            return cur;
          });
        } else {
          await store.createUser(me.id, {
            id: me.id,
            ...profile,
            cfg: cleanCfg({}, { ...DEFAULT_CFG, cards: [] })
          });
        }
        if (typeof verifier.invalidate === 'function') verifier.invalidate(me.id);
        const sid = crypto.randomBytes(32).toString('hex');
        await store.setSession(sid, { userId: me.id }, config.sessionTtlMs / 1000);
        return send(res, 302, '', { Location: '/', 'Set-Cookie': cookieHeader(origin, sid, config.sessionTtlMs / 1000) });
      } catch (e) {
        log('oauth callback error:', e.message);
        return send(res, 302, '', { Location: '/?error=' + encodeURIComponent('login_failed') });
      }
    }

    if (p === '/logout') {
      const sid = parseCookies(req)[config.cookie];
      if (sid) await store.deleteSession(sid);
      return send(res, 302, '', { Location: '/', 'Set-Cookie': cookieHeader(origin, '', 0) });
    }
    return false;
  }

  function isValidImageBuffer(mime, buf) {
    if (!buf || !buf.length) return false;
    if (mime === 'image/png') return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (mime === 'image/jpeg') return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if (mime === 'image/gif') return buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('ascii'));
    if (mime === 'image/webp') return buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
    return false;
  }

  async function handleMedia(req, res, url) {
    const id = url.pathname.slice('/media/'.length);
    if (!/^[a-f0-9]{16,64}$/.test(id)) return sendText(res, 404, 'Not found');
    const media = await store.getMedia(id);
    if (!media || !media.data) return sendText(res, 404, 'Not found');
    return send(res, 200, media.data, {
      'Content-Type': media.mime,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff'
    });
  }

  function serveStatic(res, url) {
    if (url.pathname === '/site-links.js') {
      const body = 'window.NEVERCRY_LINKS = ' + JSON.stringify({ discord: config.links.support, youtube: config.links.youtube, github: config.links.github }) + ';\n';
      return send(res, 200, body, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
    }
    const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
    const TYPES = {
      '.html': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.json': 'application/json; charset=utf-8'
    };
    const type = TYPES[path.extname(pathname)];
    if (!type) return false;
    const publicDir = path.join(config.root, 'public');
    const file = path.join(publicDir, path.normalize(pathname));
    if (!file.startsWith(publicDir + path.sep)) return false;
    try {
      const body = fs.readFileSync(file);
      const cache = /\.(html|js|css)$/.test(pathname) ? 'no-cache' : 'public, max-age=300';
      return send(res, 200, body, { 'Content-Type': type, 'Cache-Control': cache });
    } catch {
      return false;
    }
  }

  // ---------- API routes ----------
  function sameOrigin(req) {
    if (!req.headers.origin) return true;
    try {
      const o = new URL(req.headers.origin);
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      return o.host === host;
    } catch { return false; }
  }

  const verificationRequired = (res, verification) => sendJson(res, 403, {
    error: 'Verifikasi akun diperlukan. Join server Discord, verifikasi di channel, dan ambil role terverifikasi terlebih dahulu.',
    code: 'verification_required',
    verification
  });

  async function handleApi(req, res, url) {
    const p = url.pathname;
    const user = await auth(req);

    if (p === '/api/me') {
      if (!user) return notLoggedIn(res);
      try { await freshToken(user); }
      catch (e) { return sendJson(res, 401, { configured: config.configured, links: config.links, error: e.message }); }
      const verification = await verifier.check(user);
      return sendJson(res, 200, mePayload(user, verification));
    }

    if (!user) return notLoggedIn(res);

    if (p === '/api/verify') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Invalid origin' });
      await readJson(req, 64 * 1024).catch(() => ({}));
      try { await freshToken(user); } catch {}
      const verification = await verifier.check(user, { force: true });
      return sendJson(res, 200, { ok: true, verified: verification.verified, verification });
    }

    try { await freshToken(user); } catch {}
    const verification = await verifier.check(user);
    let preloadedBody;
    if (!verification.verified) {
      // Unverified accounts can only stop activity or wipe their own data.
      if (p === '/api/account' && req.method === 'POST') {
        if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Invalid origin' });
        try { preloadedBody = await readJson(req); }
        catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
        if (!['stopall', 'wipe'].includes(preloadedBody.action)) return verificationRequired(res, verification);
      } else {
        return verificationRequired(res, verification);
      }
    }

    if (p === '/api/games' && req.method === 'GET') {
      const list = await gameSearch.search(url.searchParams.get('q') || '');
      return sendJson(res, 200, { games: list.map(g => ({ id: g.id, name: g.name, icon_url: g.icon_url })) });
    }
    if (p === '/api/gameinfo' && req.method === 'GET') {
      const g = await gameSearch.info(url.searchParams.get('id') || '', url.searchParams.get('name') || '', url.searchParams.get('refresh') === '1');
      if (!g) return sendJson(res, 404, { error: 'Game not found' });
      return sendJson(res, 200, g);
    }
    if (p === '/api/export' && req.method === 'GET') return sendJson(res, 200, { cfg: user.cfg });

    if (p === '/api/presets' && req.method === 'GET') {
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 80);
      const users = await store.listUsers();
      const presets = [];
      for (const owner of users) {
        const cards = Array.isArray(owner && owner.cfg && owner.cfg.cards) ? owner.cfg.cards : [];
        for (let index = 0; index < cards.length; index++) {
          const card = cleanCard(cards[index]);
          if (q) {
            const haystack = [
              owner.name, owner.username, card.name, card.details, card.state,
              card.game && card.game.name, card.b1l, card.b2l
            ].filter(Boolean).join(' ').toLowerCase();
            if (!haystack.includes(q)) continue;
          }
          presets.push({
            ownerId: String(owner.id),
            index,
            mine: String(owner.id) === String(user.id),
            creator: { id: String(owner.id), name: owner.name || 'Discord User', avatar: owner.avatar || '' },
            card
          });
        }
      }
      presets.sort((a, b) => (a.mine === b.mine ? 0 : a.mine ? -1 : 1));
      return sendJson(res, 200, { presets: presets.slice(0, 300), total: presets.length });
    }

    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
    if (!preloadedBody && !sameOrigin(req)) return sendJson(res, 403, { error: 'Invalid origin' });
    const body = preloadedBody || await readJson(req, p === '/api/media' ? 2 * 1024 * 1024 : 256 * 1024);

    if (p === '/api/media') {
      const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
      const m = dataUrl.match(/^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=]+)$/i);
      if (!m) return sendJson(res, 400, { error: 'Format gambar tidak didukung (gunakan PNG, JPG, WEBP, atau GIF)' });
      const kind = m[1].toLowerCase();
      const mime = 'image/' + (kind === 'jpg' ? 'jpeg' : kind);
      const buf = Buffer.from(m[2], 'base64');
      if (!buf.length) return sendJson(res, 400, { error: 'Gambar kosong' });
      if (buf.length > 640 * 1024) return sendJson(res, 413, { error: 'Ukuran gambar terlalu besar (maks. 640 KB)' });
      if (!isValidImageBuffer(mime, buf)) return sendJson(res, 400, { error: 'Isi file bukan gambar yang valid' });
      if (typeof store.saveMedia !== 'function') return sendJson(res, 500, { error: 'Media storage not configured' });
      const id = crypto.randomBytes(12).toString('hex');
      await store.saveMedia(id, mime, buf);
      const base = (config.publicUrl || originFor(req)).replace(/\/$/, '');
      return sendJson(res, 200, { ok: true, url: base + '/media/' + id, mime, size: buf.length });
    }

    if (p === '/api/cfg') return applyCfg(user, body, res);

    if (p === '/api/push') {
      const reqId = newId();
      const now = Date.now();
      await store.updateUser(user.id, cur => {
        if (!cur) return null;
        const cfg = { ...(cur.cfg || {}) };
        // Re-send the current state. If nothing is enabled yet, turn on RPC activity as before.
        if (!cfg.presence && !cfg.statusOn) {
          cfg.presence = true;
          cur.activatedAt = now;
          cur.lastRotateAt = now;
        }
        cur.cfg = cfg;
        cur.activatedAt ||= now;
        cur.lastRotateAt ||= now;
        cur.reqId = reqId;
        return cur;
      });
      if (!(await workerOnline())) return sendJson(res, 200, { ok: true, confirmed: false, queued: true });
      const ack = await waitForAck(user.id, reqId);
      if (!ack) return sendJson(res, 200, { ok: true, confirmed: false, queued: true });
      if (ack.ackedOk === false) return sendJson(res, 502, { error: ack.ackError || 'Discord rejected presence' });
      return sendJson(res, 200, { ok: true, confirmed: true });
    }

    if (p === '/api/cards') {
      const a = body.action;
      if (a === 'copy') return sendJson(res, 403, { error: 'Preset milik pengguna lain tidak dapat disimpan ulang' });
      if (a === 'useGlobal') {
        const ownerId = String(body.ownerId || '');
        const owner = ownerId && ownerId !== String(user.id) ? await store.getUser(ownerId) : user;
        const ownerCards = owner && owner.cfg && Array.isArray(owner.cfg.cards) ? owner.cfg.cards : [];
        const i = Number(body.i);
        if (!owner || !Number.isInteger(i) || i < 0 || i >= ownerCards.length) {
          return sendJson(res, 400, { error: 'Preset not found' });
        }
        const picked = cleanCard(ownerCards[i]);
        let globalErr = null;
        await store.updateUser(user.id, cur => {
          if (!cur) { globalErr = 'User not found'; return null; }
          const ownCards = (cur.cfg && cur.cfg.cards) || [];
          const ownAuto = (cur.cfg && cur.cfg.autoCards) || [];
          cur.cfg = cleanCfg({
            ...picked, cards: ownCards, autoCards: ownAuto,
            status: cur.cfg.status, mode: cur.cfg.mode, statusOn: cur.cfg.statusOn,
            rotOn: cur.cfg.rotOn, rotSec: cur.cfg.rotSec,
            sleepHours: cur.cfg.sleepHours, presence: cur.cfg.presence
          }, cur.cfg);
          return cur;
        });
        if (globalErr) return sendJson(res, globalErr === 'User not found' ? 401 : 400, { error: globalErr });
        return sendJson(res, 200, { ok: true });
      }
      let err = null;
      await store.updateUser(user.id, cur => {
        if (!cur) { err = 'User not found'; return null; }
        const cards = (cur.cfg && cur.cfg.cards) || [];
        if (a === 'add') {
          if (cards.length >= 20) { err = 'Preset limit reached (20)'; return cur; }
          cur.cfg.cards = [...cards, cleanCard(cur.cfg)];
        } else if (a === 'del' || a === 'use') {
          const i = Number(body.i);
          if (!Number.isInteger(i) || i < 0 || i >= cards.length) { err = 'Preset not found'; return cur; }
          if (a === 'del') cur.cfg.cards = cards.filter((_, idx) => idx !== i);
          else cur.cfg = cleanCfg({
            ...cards[i], cards,
            autoCards: (cur.cfg && cur.cfg.autoCards) || [],
            status: cur.cfg.status, mode: cur.cfg.mode, statusOn: cur.cfg.statusOn,
            rotOn: cur.cfg.rotOn, rotSec: cur.cfg.rotSec,
            sleepHours: cur.cfg.sleepHours, presence: cur.cfg.presence
          }, cur.cfg);
        } else { err = 'Unknown action'; return cur; }
        return cur;
      });
      if (err) return sendJson(res, err === 'User not found' ? 401 : 400, { error: err });
      return sendJson(res, 200, { ok: true });
    }

    if (p === '/api/auto') {
      const a = body.action;
      let err = null;
      await store.updateUser(user.id, cur => {
        if (!cur) { err = 'User not found'; return null; }
        const auto = Array.isArray(cur.cfg && cur.cfg.autoCards) ? cur.cfg.autoCards : [];
        if (a === 'add') {
          if (auto.length >= 20) { err = 'Template limit reached (20)'; return cur; }
          cur.cfg = cleanCfg({ ...cur.cfg, autoCards: [...auto, cleanCard(cur.cfg)] }, cur.cfg);
        } else if (a === 'del') {
          const i = Number(body.i);
          if (!Number.isInteger(i) || i < 0 || i >= auto.length) { err = 'Template not found'; return cur; }
          cur.cfg.autoCards = auto.filter((_, idx) => idx !== i);
        } else if (a === 'use') {
          const i = Number(body.i);
          if (!Number.isInteger(i) || i < 0 || i >= auto.length) { err = 'Template not found'; return cur; }
          const picked = cleanCard(auto[i]);
          cur.cfg = cleanCfg({
            ...picked,
            cards: (cur.cfg && cur.cfg.cards) || [],
            autoCards: auto,
            status: cur.cfg.status, mode: cur.cfg.mode, statusOn: cur.cfg.statusOn,
            rotOn: cur.cfg.rotOn, rotSec: cur.cfg.rotSec,
            sleepHours: cur.cfg.sleepHours, presence: cur.cfg.presence
          }, cur.cfg);
        } else { err = 'Unknown action'; }
        return cur;
      });
      if (err) return sendJson(res, err === 'User not found' ? 401 : 400, { error: err });
      return sendJson(res, 200, { ok: true });
    }

    if (p === '/api/account') {
      if (body.action === 'stopall') {
        const reqId = newId();
        await store.updateUser(user.id, cur => {
          if (!cur) return null;
          cur.cfg = { ...(cur.cfg || {}), presence: false, statusOn: false };
          cur.reqId = reqId;
          return cur;
        });
        const ack = (await workerOnline()) ? await waitForAck(user.id, reqId) : null;
        return sendJson(res, 200, { ok: true, confirmed: !!ack });
      }
      if (body.action === 'wipe') {
        const reqId = newId();
        await store.updateUser(user.id, cur => {
          if (!cur) return null;
          cur.cfg = { ...(cur.cfg || {}), presence: false, statusOn: false };
          cur.reqId = reqId;
          return cur;
        });
        if (await workerOnline()) await waitForAck(user.id, reqId, Math.min(config.ackTimeoutMs, 4000));
        await store.deleteUser(user.id);
        await store.deleteSessionsForUser(user.id);
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader(originFor(req), '', 0) });
      }
      return sendJson(res, 400, { error: 'Unknown action' });
    }

    if (p === '/api/import') {
      const incoming = body.cfg && typeof body.cfg === 'object' ? body.cfg : {};
      await store.updateUser(user.id, cur => {
        if (!cur) return null;
        cur.cfg = cleanCfg({ ...incoming, presence: cur.cfg.presence }, cur.cfg);
        return cur;
      });
      return sendJson(res, 200, { ok: true });
    }

    return sendJson(res, 404, { error: 'Not found' });
  }

  // ---------- request entry ----------
  async function handle(req, res) {
    try {
      const proto = req.headers['x-forwarded-proto'] || 'http';
      const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
      const url = new URL(req.url, `${proto}://${host}`);
      const p = url.pathname;
      if (config.proxySecret && req.headers['x-proxy-secret'] !== config.proxySecret) {
        return void sendJson(res, 403, { error: 'Forbidden' });
      }
      if (req.method === 'GET' && url.pathname.startsWith('/media/')) return void await handleMedia(req, res, url);
      if (['/login', '/auth/callback', '/logout'].includes(p)) return void await handleOAuth(req, res, url);
      if (req.method === 'GET' && serveStatic(res, url) !== false) return;
      if (url.pathname.startsWith('/api/')) return void await handleApi(req, res, url);
      return void sendText(res, 404, 'Not found');
    } catch (e) {
      log('request error:', e.message);
      const status = e.status || 500;
      try { sendJson(res, status, { error: status === 500 ? 'Internal server error' : e.message }); } catch {}
    }
  }

  return { handle, mePayload };
}
