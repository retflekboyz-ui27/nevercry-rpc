// 24/7 presence worker: keeps Discord Gateway connections alive, handles pushes,
// rotation and sleep timers. Works with Upstash Redis (Vercel web) or local FileStore.
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { getConfig, loadEnvFile } from './lib/config.js';
import { storeFromEnv, FileStore } from './lib/store.js';
import { PresenceManager } from './lib/gateway.js';
import { cleanCfg, normalizeOnlineStatus, wantsGateway } from './lib/presence.js';
import { ensureAccessToken } from './lib/oauth.js';
import { createVerifier } from './lib/verify.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const newId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

export function createWorker({ store, config, log = (...a) => console.log(new Date().toISOString(), ...a), verifier: providedVerifier }) {
  const verifier = providedVerifier || createVerifier({ config, log });
  const failures = new Map(); // userId -> { reqId, count, until }

  async function workerToken(user) {
    const res = await ensureAccessToken(user, { clientId: config.clientId, clientSecret: config.clientSecret });
    if (res.changed) {
      await store.updateUser(user.id, cur => {
        if (!cur) return null;
        cur.accessToken = user.accessToken;
        if (user.refreshToken) cur.refreshToken = user.refreshToken;
        if (user.scopes !== undefined) cur.scopes = user.scopes;
        cur.tokenExpiresAt = user.tokenExpiresAt;
        return cur;
      });
    }
    return res.token;
  }

  const pm = new PresenceManager({
    appId: config.clientId || '0',
    autoReconnect: false, // the reconcile loop re-reads config before reconnecting
    getToken: workerToken,
    saveUser: async user => {
      const active = wantsGateway(user.cfg);
      await store.updateUser(user.id, cur => {
        if (!cur) return null;
        if (!active) {
          cur.gatewayActive = false;
        } else {
          cur.gatewayActive = true;
          cur.lastOk = user.lastOk || Date.now();
          cur.transport = user.transport || 'Gateway';
          cur.lastError = '';
        }
        return cur;
      });
    },
    log
  });

  async function clearUser(user) {
    const local = { ...user, cfg: { ...(user.cfg || {}), presence: false, statusOn: false } };
    try { await pm.clear(local); }
    catch (e) { log(`clear failed user=${user.id}: ${e.message}`); }
  }

  async function reconcile(inputUser, now) {
    let user = inputUser;
    const uid = user.id;
    let cfg = user.cfg || {};

    // Verification gate: only verified guild members may keep or start presence.
    const wantsPresence = !!(cfg.presence || cfg.statusOn || user.gatewayActive || pm.isActive(uid) || (user.reqId && user.reqId !== (user.ackedReqId || '')));
    if (config.verify && config.verify.enabled !== false && wantsPresence) {
      try { await workerToken(user); } catch (e) { log(`token refresh failed user=${uid}: ${e.message}`); }
      const check = await verifier.check(user);
      if (!check.verified) {
        log(`verification required, stopping user=${uid}`);
        await clearUser(user);
        const pendingReq = user.reqId || '';
        const pending = !!pendingReq && pendingReq !== (user.ackedReqId || '');
        await store.updateUser(uid, cur => {
          if (!cur) return null;
          cur.cfg = { ...(cur.cfg || {}), presence: false, statusOn: false };
          cur.gatewayActive = false;
          if (pending) {
            cur.ackedReqId = pendingReq;
            cur.ackedAt = Date.now();
            cur.ackedOk = false;
            cur.ackError = 'Verification required';
          }
          return cur;
        });
        return pending;
      }
    }

    // Sleep timer stops RPC activity; status online (if enabled) stays active.
    if (cfg.presence && cfg.sleepHours > 0 && user.activatedAt && now - user.activatedAt > cfg.sleepHours * 3600 * 1000) {
      log(`sleep timer stopping RPC activity user=${uid}`);
      const reqId = newId();
      const updated = await store.updateUser(uid, cur => {
        if (!cur) return null;
        cur.cfg = { ...(cur.cfg || {}), presence: false };
        cur.reqId = reqId;
        return cur;
      });
      if (updated) {
        user = updated;
        cfg = user.cfg || {};
      }
    }

    // Rotation (uses automation templates, separate from shared presets)
    if (cfg.presence && cfg.rotOn && Array.isArray(cfg.autoCards) && cfg.autoCards.length > 1) {
      const last = user.lastRotateAt || user.activatedAt || now;
      if (now - last >= (cfg.rotSec || 60) * 1000) {
        const reqId = newId();
        const updated = await store.updateUser(uid, cur => {
          if (!cur || !cur.cfg || !cur.cfg.presence) return cur;
          const c = cur.cfg;
          const auto = Array.isArray(c.autoCards) ? c.autoCards : [];
          if (auto.length < 2) return cur;
          const idx = ((cur.rotationIndex || 0) + 1) % auto.length;
          const merged = cleanCfg({ ...auto[idx], presence: true, mode: c.mode }, {
            ...c,
            cards: Array.isArray(c.cards) ? c.cards : [],
            autoCards: auto,
            presence: true
          });
          merged.cards = Array.isArray(c.cards) ? c.cards : [];
          merged.autoCards = auto;
          merged.status = normalizeOnlineStatus(c.status);
          merged.statusOn = !!c.statusOn;
          merged.mode = c.mode;
          merged.rotOn = c.rotOn;
          merged.rotSec = c.rotSec;
          merged.sleepHours = c.sleepHours;
          merged.presence = true;
          cur.cfg = merged;
          cur.rotationIndex = idx;
          cur.lastRotateAt = now;
          cur.reqId = reqId;
          return cur;
        });
        if (!updated) return false;
        user = updated;
        cfg = user.cfg;
      }
    }

    const reqId = user.reqId || '';
    const hasPending = !!reqId && reqId !== (user.ackedReqId || '');
    const active = pm.isActive(uid);
    const gatewayWanted = wantsGateway(cfg);

    if (!gatewayWanted) {
      if (active) await clearUser(user);
      if (hasPending || user.gatewayActive !== false) {
        await store.updateUser(uid, cur => {
          if (!cur) return null;
          cur.gatewayActive = false;
          if (hasPending) {
            cur.ackedReqId = reqId;
            cur.ackedAt = Date.now();
            cur.ackedOk = true;
            cur.ackError = '';
          }
          return cur;
        });
        if (hasPending) return true;
      }
      return false;
    }

    // If the active session was identified with an older mode/device, push so
    // Gateway reconnects with properties matching the current profile mode.
    if (!hasPending && active && pm.matchesConfig(uid, cfg)) return false;

    const fail = failures.get(uid);
    if (!hasPending && fail && fail.until > now) return false;

    try {
      await pm.push(user);
      failures.delete(uid);
      await store.updateUser(uid, cur => {
        if (!cur) return null;
        cur.gatewayActive = true;
        cur.lastOk = Date.now();
        cur.transport = 'Gateway';
        cur.lastError = '';
        if (hasPending) {
          cur.ackedReqId = reqId;
          cur.ackedAt = Date.now();
          cur.ackedOk = true;
          cur.ackError = '';
        }
        return cur;
      });
      return hasPending;
    } catch (e) {
      log(`push failed user=${uid}: ${e.message}`);
      const prevCount = fail && fail.reqId === reqId ? fail.count : 0;
      const count = prevCount + 1;
      failures.set(uid, { reqId, count, until: Date.now() + Math.min(30000, 3000 * 2 ** (count - 1)) });
      await store.updateUser(uid, cur => {
        if (!cur) return null;
        cur.gatewayActive = false;
        cur.lastError = e.message || 'Push failed';
        if (hasPending) {
          cur.ackedReqId = reqId;
          cur.ackedAt = Date.now();
          cur.ackedOk = false;
          cur.ackError = e.message || 'Push failed';
        }
        return cur;
      });
      return hasPending;
    }
  }

  let stopped = false;
  let timer = null;
  let fastUntil = 0;
  let lastBeat = 0;

  async function tick() {
    if (stopped) return;
    const now = Date.now();
    let handledRequest = false;
    try {
      if (now - lastBeat > 60000) {
        await store.setHeartbeat({ pid: process.pid, host: os.hostname() }, 150000);
        lastBeat = now;
      }
      const users = await store.listUsers();
      const seen = new Set();
      for (const u of users) {
        if (stopped) break;
        seen.add(String(u.id));
        try {
          if (await reconcile(u, Date.now())) handledRequest = true;
        } catch (e) {
          log(`reconcile error user=${u.id}: ${e.message}`);
        }
      }
      // Stop gateway sessions for deleted / wiped users
      for (const uid of [...pm.sessions.keys()]) {
        if (!seen.has(String(uid))) {
          await clearUser({ id: uid, cfg: { presence: false, statusOn: false } });
        }
      }
      if (handledRequest) fastUntil = Date.now() + 15000;
    } catch (e) {
      log('worker tick error:', e.message);
    }
    if (stopped) return;
    const delay = Date.now() < fastUntil ? Math.min(1500, config.workerPollMs) : config.workerPollMs;
    timer = setTimeout(tick, delay);
  }

  function start() {
    stopped = false;
    lastBeat = 0;
    tick();
  }

  function stop() {
    stopped = true;
    clearTimeout(timer);
    pm.shutdown();
  }

  return { start, stop, tick, pm };
}

export function startWorker(opts) {
  const worker = createWorker(opts);
  worker.start();
  return worker;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  loadEnvFile();
  const config = getConfig();
  const log = (...a) => console.log(new Date().toISOString(), ...a);
  const store = storeFromEnv();
  if (store instanceof FileStore) {
    log('WARNING: worker running on local FileStore — only use this for single-process local mode (local.js embeds the worker). Production needs UPSTASH_REDIS_REST_URL/TOKEN.');
  }
  if (!config.configured) log('WARNING: DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET missing — presence pushes will fail.');
  const worker = startWorker({ store, config, log });
  log(`Nevercry worker started (poll ${config.workerPollMs}ms, pid ${process.pid})`);
  const shutdown = () => {
    log('worker shutting down');
    worker.stop();
    setTimeout(() => process.exit(0), 400).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('unhandledRejection', e => log('unhandledRejection:', e && e.message));
}
