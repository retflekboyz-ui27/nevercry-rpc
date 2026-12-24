import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  DEFAULT_CFG, cleanCfg, cleanCard, buildActivity, buildPresence,
  canonicalProviderName, gatewayStatus, activityPlatform,
  wantsGateway, effectiveGatewayStatus, identifyProperties, identifyKey
} from './lib/presence.js';
import { PresenceManager } from './lib/gateway.js';
import { createGames } from './lib/games.js';
import { getConfig } from './lib/config.js';
import { DEFAULT_SCOPE } from './lib/oauth.js';
import { createVerifier, verificationGuide } from './lib/verify.js';

let passed = 0;
const tests = [];
function test(name, fn) { tests.push([name, fn]); }

test('cleanCfg fills defaults', () => {
  const c = cleanCfg({});
  assert.equal(c.activity, 0);
  assert.equal(c.timing, 'elapsed');
  assert.deepEqual(c.cards, []);
});

test('cleanCfg clamps numbers and validates urls', () => {
  const c = cleanCfg({ pcur: 500, pmax: -3, large: 'javascript:alert(1)', link: 'https://twitch.tv/x', tsAgo: 999999 });
  assert.equal(c.pcur, 99);
  assert.equal(c.pmax, 0);
  assert.equal(c.large, '');
  assert.equal(c.link, 'https://twitch.tv/x');
  assert.equal(c.tsAgo, 10080);
});

test('cleanCfg keeps empty party fields empty', () => {
  const c = cleanCfg({ pcur: '', pmax: '' });
  assert.equal(c.pcur, '');
  assert.equal(c.pmax, '');
});

test('cleanCfg validates online status and keeps profile mode independent from activity device', () => {
  assert.equal(cleanCfg({}).status, 'online');
  assert.equal(cleanCfg({}).mode, 'desktop');
  assert.equal(cleanCfg({}).statusOn, false);
  assert.equal(cleanCfg({ status: 'idle' }).status, 'idle');
  assert.equal(cleanCfg({ status: 'dnd' }).status, 'dnd');
  assert.equal(cleanCfg({ status: 'offline' }).status, 'offline');
  assert.equal(cleanCfg({ status: 'invisible' }).status, 'online');
  assert.equal(cleanCfg({ status: 'busy' }).status, 'online');
  assert.equal(cleanCfg({ statusOn: true }).statusOn, true);
  assert.equal(cleanCfg({ statusOn: false }).statusOn, false);
  assert.equal(cleanCfg({ statusOn: 'yes' }).statusOn, false);
  assert.equal(cleanCfg({}, { ...DEFAULT_CFG, statusOn: true }).statusOn, true);
  // Activity device never overwrites the profile mode.
  assert.equal(cleanCfg({ device: 'PlayStation 5' }).mode, 'desktop');
  assert.equal(cleanCfg({ device: 'Android' }).mode, 'desktop');
  assert.equal(cleanCfg({ device: 'Meta Quest' }).mode, 'desktop');
  const combo = cleanCfg({ mode: 'vr', device: 'PlayStation 5' });
  assert.equal(combo.mode, 'vr');
  assert.equal(combo.device, 'PlayStation 5');
  assert.equal(cleanCfg({ mode: 'console', device: 'Desktop' }).mode, 'console');
  assert.equal(cleanCfg({ mode: 'mobile', device: 'Desktop' }).mode, 'mobile');
  assert.equal(cleanCfg({ mode: 'bogus', device: 'Xbox' }).mode, 'desktop');
  // Saving activity fields preserves the stored profile mode.
  assert.equal(cleanCfg({ device: 'Xbox' }, combo).mode, 'vr');
  assert.equal(cleanCfg({ device: 'Xbox' }, combo).device, 'Xbox');
  const base = { ...DEFAULT_CFG, device: 'Xbox' };
  delete base.mode;
  delete base.status;
  delete base.statusOn;
  const migrated = cleanCfg({}, base);
  assert.equal(migrated.mode, 'console');
  assert.equal(migrated.status, 'online');
  assert.equal(migrated.statusOn, false);
});

test('cleanCard keeps online status and mode but never enables statusOn', () => {
  const card = cleanCard({ status: 'dnd', mode: 'vr', device: 'Meta Quest', presence: true, statusOn: true });
  assert.equal(card.status, 'dnd');
  assert.equal(card.mode, 'vr');
  assert.equal(card.device, 'Meta Quest');
  assert.equal(card.presence, false);
  assert.equal(card.statusOn, false);
});

test('buildPresence maps online status to Discord gateway values', () => {
  const activity = { name: 'Test', type: 0 };
  assert.equal(buildPresence({ status: 'online' }, activity).status, 'online');
  assert.equal(buildPresence({ status: 'idle' }, activity).status, 'idle');
  assert.equal(buildPresence({ status: 'dnd' }, activity).status, 'dnd');
  assert.equal(buildPresence({ status: 'offline' }, activity).status, 'invisible');
  assert.equal(buildPresence({ status: 'invisible' }, activity).status, 'invisible');
  assert.equal(buildPresence({ status: 'bogus' }, activity).status, 'online');
  assert.equal(gatewayStatus('offline'), 'invisible');
  const idle = buildPresence({ status: 'idle' }, activity);
  assert.deepEqual(idle.activities, [activity]);
  assert.equal(idle.afk, false);
  assert.equal(buildPresence({ status: 'dnd' }, null).activities.length, 0);
});

test('online status and RPC activity switches are independent', () => {
  assert.equal(wantsGateway({}), false);
  assert.equal(wantsGateway({ presence: true }), true);
  assert.equal(wantsGateway({ statusOn: true }), true);
  assert.equal(wantsGateway({ presence: true, statusOn: false }), true);
  assert.equal(effectiveGatewayStatus({ presence: false, statusOn: false }), 'invisible');
  // statusOn applies the selected status; RPC-only falls back to online.
  assert.equal(effectiveGatewayStatus({ presence: false, statusOn: true, status: 'online' }), 'online');
  assert.equal(effectiveGatewayStatus({ presence: false, statusOn: true, status: 'idle' }), 'idle');
  assert.equal(effectiveGatewayStatus({ presence: false, statusOn: true, status: 'dnd' }), 'dnd');
  assert.equal(effectiveGatewayStatus({ presence: false, statusOn: true, status: 'offline' }), 'invisible');
  assert.equal(effectiveGatewayStatus({ presence: true, statusOn: false, status: 'dnd' }), 'online');
  assert.equal(effectiveGatewayStatus({ presence: true, statusOn: true, status: 'idle' }), 'idle');
});

test('identify properties map profile mode to Discord client status platform', () => {
  const desktop = identifyProperties(cleanCfg({ mode: 'desktop', device: 'Meta Quest' }));
  assert.equal(desktop.browser, 'Discord Client');
  const android = identifyProperties(cleanCfg({ mode: 'mobile', device: 'Android' }));
  assert.equal(android.browser, 'Discord Android');
  assert.equal(android.os, 'Android');
  const ios = identifyProperties(cleanCfg({ mode: 'mobile', device: 'iOS' }));
  assert.equal(ios.browser, 'Discord iOS');
  assert.equal(ios.os, 'iOS');
  const vr = identifyProperties(cleanCfg({ mode: 'vr', device: 'PlayStation 5' }));
  assert.equal(vr.browser, 'Discord VR');
  assert.equal(identifyProperties(cleanCfg({ mode: 'mobile', device: 'PlayStation 5' })).browser, 'Discord Android');
  const xbox = identifyProperties(cleanCfg({ mode: 'console', device: 'Desktop' }));
  assert.equal(xbox.browser, 'Discord Embedded');
  assert.equal(xbox.os, 'Xbox');
  const ps = identifyProperties(cleanCfg({ mode: 'console', device: 'PlayStation 5' }));
  assert.equal(ps.browser, 'Discord Embedded');
  assert.equal(ps.os, 'Playstation');
  assert.notEqual(identifyKey(cleanCfg({ mode: 'desktop' })), identifyKey(cleanCfg({ mode: 'vr', device: 'Meta Quest' })));
});

test('gateway identifies with profile mode while activity device stays independent', async () => {
  const sockets = [];
  class FakeWS {
    constructor() {
      this.readyState = 1;
      this.listeners = {};
      this.sent = [];
      sockets.push(this);
      setTimeout(() => this.emit('message', { data: JSON.stringify({ op: 10, d: { heartbeat_interval: 600000 } }) }), 0);
    }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    emit(type, ev) { for (const fn of this.listeners[type] || []) fn(ev); }
    send(raw) {
      const msg = JSON.parse(raw);
      this.sent.push(msg);
      if (msg.op === 2) setTimeout(() => this.emit('message', { data: JSON.stringify({ op: 0, t: 'READY', s: 1, d: {} }) }), 0);
    }
    close(code, reason) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.emit('close', { code: code || 1000, reason: reason || '' });
    }
  }
  const prevWS = globalThis.WebSocket;
  globalThis.WebSocket = FakeWS;
  try {
    const pm = new PresenceManager({ appId: '42', getToken: async () => 'tok', saveUser: async () => {}, autoReconnect: false });
    const user = { id: 'u1', cfg: cleanCfg({ presence: true, statusOn: true, status: 'dnd', mode: 'desktop', device: 'PlayStation 5' }) };
    await pm.push(user);
    assert.equal(sockets.length, 1);
    assert.equal(sockets[0].sent[0].op, 2);
    assert.equal(sockets[0].sent[0].d.properties.browser, 'Discord Client');
    assert.equal(sockets[0].sent[1].op, 3);
    assert.equal(sockets[0].sent[1].d.status, 'dnd');
    assert.equal(sockets[0].sent[1].d.activities[0].platform, 'ps5');
    assert.ok(pm.matchesConfig('u1', user.cfg));

    // Status-only change keeps the same Gateway session.
    user.cfg = cleanCfg({ status: 'idle', statusOn: true, presence: true }, user.cfg);
    await pm.push(user);
    assert.equal(sockets.length, 1);
    assert.equal(sockets[0].sent.at(-1).op, 3);
    assert.equal(sockets[0].sent.at(-1).d.status, 'idle');
    assert.equal(sockets[0].sent.at(-1).d.activities[0].platform, 'ps5');

    // Profile mode change needs a new identify, while the activity stays PS5.
    user.cfg = cleanCfg({ mode: 'vr' }, user.cfg);
    assert.equal(user.cfg.device, 'PlayStation 5');
    assert.equal(pm.matchesConfig('u1', user.cfg), false);
    await pm.push(user);
    assert.equal(sockets.length, 2);
    assert.equal(sockets[0].readyState, 3);
    assert.equal(sockets[1].sent[0].op, 2);
    assert.equal(sockets[1].sent[0].d.properties.browser, 'Discord VR');
    assert.equal(sockets[1].sent[1].op, 3);
    assert.equal(sockets[1].sent[1].d.status, 'idle');
    assert.equal(sockets[1].sent[1].d.activities[0].platform, 'ps5');
    assert.ok(pm.matchesConfig('u1', user.cfg));

    // Changing the activity platform alone keeps the VR identify and updates op 3.
    user.cfg = cleanCfg({ device: 'Xbox' }, user.cfg);
    assert.equal(user.cfg.mode, 'vr');
    assert.ok(pm.matchesConfig('u1', user.cfg));
    await pm.push(user);
    assert.equal(sockets.length, 2);
    assert.equal(sockets[1].sent.at(-1).op, 3);
    assert.equal(sockets[1].sent.at(-1).d.activities[0].platform, 'xbox');
    pm.shutdown();
  } finally {
    globalThis.WebSocket = prevWS;
  }
});

test('cleanCfg rejects unknown timing', () => {
  assert.equal(cleanCfg({ timing: 'bogus' }).timing, 'elapsed');
  assert.equal(cleanCfg({ timing: 'range' }).timing, 'range');
});

test('cleanCfg sanitises game', () => {
  assert.equal(cleanCfg({ game: { name: '' } }).game, null);
  const g = cleanCfg({ game: { id: '123', name: 'Minecraft', icon: 'https://cdn.example/x.png' } }).game;
  assert.deepEqual(g, { id: '123', name: 'Minecraft', icon: 'https://cdn.example/x.png' });
});

test('cleanCard strips presence flag and nested lists', () => {
  const card = cleanCard({ name: 'Hello', presence: true, statusOn: true, details: 'd', autoCards: [{ name: 'Nested' }] });
  assert.equal(card.name, 'Hello');
  assert.equal(card.presence, false);
  assert.equal(card.statusOn, false);
  assert.deepEqual(card.autoCards, []);
});

test('automation defaults off with separate empty templates list', () => {
  const fresh = cleanCfg({});
  assert.equal(fresh.rotOn, false);
  assert.deepEqual(fresh.autoCards, []);
  const legacyBase = { ...DEFAULT_CFG };
  delete legacyBase.autoCards;
  legacyBase.rotOn = true;
  const migrated = cleanCfg({}, legacyBase);
  assert.equal(migrated.rotOn, false);
  assert.deepEqual(migrated.autoCards, []);
  const custom = cleanCfg({ rotOn: true, autoCards: [{ name: 'A' }, { name: 'B' }] });
  assert.equal(custom.rotOn, true);
  assert.equal(custom.autoCards.length, 2);
});

test('cleanCard keeps preset media (custom images and inline game icon)', () => {
  const icon = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>');
  const card = cleanCard({
    name: 'Media preset',
    large: 'https://cdn.example/art.png',
    small: 'https://cdn.example/small.png',
    game: { id: '123', name: 'Minecraft', icon }
  });
  assert.equal(card.large, 'https://cdn.example/art.png');
  assert.equal(card.small, 'https://cdn.example/small.png');
  assert.equal(card.game.name, 'Minecraft');
  assert.equal(card.game.icon, icon);
});

test('cleanGame rejects unsafe icon URLs', () => {
  assert.equal(cleanCfg({ game: { id: '1', name: 'Bad', icon: 'javascript:alert(1)' } }).game.icon, undefined);
  assert.equal(cleanCfg({ game: { id: '1', name: 'Bad', icon: 'data:text/html,<script>' } }).game.icon, undefined);
});

test('buildActivity builds a custom activity', async () => {
  const a = await buildActivity({ ...DEFAULT_CFG, name: 'My app', details: 'Working', timing: 'elapsed', tsAgo: 5 }, { appId: '42', now: 1_000_000 });
  assert.equal(a.name, 'My app');
  assert.equal(a.application_id, '42');
  assert.equal(a.details, 'Working');
  assert.equal(a.timestamps.start, 1_000_000 - 5 * 60000);
  assert.equal(a.timestamps.end, undefined);
});

test('buildActivity range timestamp adds end', async () => {
  const a = await buildActivity({ ...DEFAULT_CFG, timing: 'range', tsAgo: 10, tsLen: 90 }, { appId: '42', now: 0 });
  assert.equal(a.timestamps.start, -10 * 60000);
  assert.equal(a.timestamps.end, -10 * 60000 + 90 * 60000);
});

test('buildActivity resolves assets through callback', async () => {
  const seen = [];
  const a = await buildActivity({ ...DEFAULT_CFG, large: 'https://example.com/a.png', small: 'https://example.com/b.png' }, {
    appId: '42',
    resolveAsset: async v => { seen.push(v); return 'mp:external/' + seen.length; }
  });
  assert.deepEqual(seen, ['https://example.com/a.png', 'https://example.com/b.png']);
  assert.equal(a.assets.large_image, 'mp:external/1');
  assert.equal(a.assets.small_image, 'mp:external/2');
  assert.equal(a.assets.large_text, 'Nevercry Studio');
});

test('buildActivity adds buttons and party', async () => {
  const a = await buildActivity({
    ...DEFAULT_CFG, b1l: 'Go', b1u: 'https://example.com', b2l: 'No url', b2u: '', pcur: 2, pmax: 5
  }, { appId: '42' });
  assert.deepEqual(a.buttons, ['Go']);
  assert.deepEqual(a.metadata.button_urls, ['https://example.com']);
  assert.deepEqual(a.party, { size: [2, 5] });
});

test('buildActivity sets activity type and stream url', async () => {
  const a = await buildActivity({ ...DEFAULT_CFG, activity: 1, link: 'https://twitch.tv/chan' }, { appId: '42' });
  assert.equal(a.type, 1);
  assert.equal(a.url, 'https://twitch.tv/chan');
  const w = await buildActivity({ ...DEFAULT_CFG, activity: 3 }, { appId: '42' });
  assert.equal(w.type, 3);
  assert.equal(w.url, undefined);
});

test('buildActivity uses game name and icon', async () => {
  const a = await buildActivity({ ...DEFAULT_CFG, game: { id: '1', name: 'Minecraft', icon: 'https://cdn.example/icon.png' } }, {
    appId: '42', resolveAsset: async v => (v === 'https://cdn.example/icon.png' ? 'mp:external/icon' : null)
  });
  assert.equal(a.name, 'Minecraft');
  assert.equal(a.assets.large_image, 'mp:external/icon');
});

test('buildActivity maps activity device to Discord platform independently from profile mode', async () => {
  assert.equal(activityPlatform(cleanCfg({ device: 'PlayStation 5' })), 'ps5');
  assert.equal(activityPlatform(cleanCfg({ mode: 'vr', device: 'PlayStation 5' })), 'ps5');
  assert.equal((await buildActivity(cleanCfg({ device: 'PlayStation 5' }), { appId: '42' })).platform, 'ps5');
  assert.equal((await buildActivity({ ...DEFAULT_CFG, device: 'Whatever' }, { appId: '42' })).platform, 'desktop');
  const devices = {
    'Desktop': 'desktop',
    'Android': 'android',
    'Samsung': 'android',
    'iOS': 'ios',
    'Xbox': 'xbox',
    'PlayStation 5': 'ps5',
    'PlayStation 4': 'ps4',
    'Meta Quest': 'meta_quest',
    'VR': 'meta_quest'
  };
  for (const [device, platform] of Object.entries(devices)) {
    assert.equal((await buildActivity(cleanCfg({ device }), { appId: '42' })).platform, platform, device);
  }
  // Profile mode does not override the activity device/platform.
  assert.equal((await buildActivity(cleanCfg({ mode: 'desktop', device: 'Xbox' }), { appId: '42' })).platform, 'xbox');
  assert.equal((await buildActivity(cleanCfg({ mode: 'mobile', device: 'Desktop' }), { appId: '42' })).platform, 'desktop');
  assert.equal((await buildActivity(cleanCfg({ mode: 'mobile', device: 'iOS' }), { appId: '42' })).platform, 'ios');
  assert.equal((await buildActivity(cleanCfg({ mode: 'console', device: 'Desktop' }), { appId: '42' })).platform, 'desktop');
  assert.equal((await buildActivity(cleanCfg({ mode: 'console', device: 'PlayStation 5' }), { appId: '42' })).platform, 'ps5');
  assert.equal((await buildActivity(cleanCfg({ mode: 'vr', device: 'Desktop' }), { appId: '42' })).platform, 'desktop');
  assert.equal((await buildActivity(cleanCfg({ mode: 'vr', device: 'PlayStation 5' }), { appId: '42' })).platform, 'ps5');
});

test('buildActivity sends provider names and Discord platform values for header icons', async () => {
  assert.equal(canonicalProviderName('  ROBLOX '), 'ROBLOX');
  assert.equal(canonicalProviderName('Roblox'), 'ROBLOX');
  assert.equal(canonicalProviderName('league of legends'), 'League of Legends');
  assert.equal(canonicalProviderName('Grand Theft Auto VI'), 'Grand Theft Auto VI');
  const r = await buildActivity({ ...DEFAULT_CFG, game: { id: '1', name: 'Roblox' } }, { appId: '42' });
  assert.equal(r.name, 'ROBLOX');
  assert.equal(r.application_id, '42');
  const lol = await buildActivity({ ...DEFAULT_CFG, game: { id: '2', name: 'LEAGUE OF LEGENDS' } }, { appId: '42' });
  assert.equal(lol.name, 'League of Legends');
  const expected = {
    Desktop: 'desktop', 'PlayStation 5': 'ps5', 'PlayStation 4': 'ps4', Xbox: 'xbox',
    'Meta Quest': 'meta_quest', VR: 'meta_quest', Android: 'android', Samsung: 'android', iOS: 'ios'
  };
  for (const [device, platform] of Object.entries(expected)) {
    assert.equal((await buildActivity(cleanCfg({ device }), { appId: '42' })).platform, platform, device);
  }
});

test('game catalogue falls back to cover art and enriches icons via public RPC', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nevercry-games-'));
  const cacheFile = path.join(dir, 'games-cache.json');
  const calls = { detectable: 0, rpc: [] };
  const detectable = [
    { id: '363445589247131668', name: 'ROBLOX', icon_hash: null, cover_image_hash: 'coverhash', aliases: ['Roblox'] },
    { id: '1445160676522856458', name: 'Grand Theft Auto VI', icon_hash: null, cover_image_hash: null, aliases: [] },
    { id: '111111111111111111', name: 'Direct Game', icon_hash: 'directhash', cover_image_hash: 'directcover', aliases: [] }
  ];
  const rpc = {
    '363445589247131668': { name: 'Roblox', icon: 'rpcicon', cover_image: 'rpccover' },
    '1445160676522856458': { name: 'Grand Theft Auto VI', icon: 'gtaicon', cover_image: 'gtacover' },
    '999999999999999999': { name: 'Mystery App', icon: 'mysteryicon', cover_image: '' }
  };
  const fetchImpl = async url => {
    url = String(url);
    if (url.endsWith('/applications/detectable')) {
      calls.detectable++;
      return Response.json(detectable);
    }
    const m = url.match(/\/applications\/(\d+)\/rpc$/);
    if (m) {
      calls.rpc.push(m[1]);
      return rpc[m[1]] ? Response.json(rpc[m[1]]) : new Response('{}', { status: 404 });
    }
    return new Response('{}', { status: 404 });
  };
  try {
    const games = createGames({ cacheFile, fetchImpl, now: () => 1000 });
    const results = await games.search('roblox');
    assert.equal(results[0].name, 'ROBLOX');
    assert.equal(results[0].icon_url, 'https://cdn.discordapp.com/app-icons/363445589247131668/coverhash.png?size=128');
    const direct = await games.search('direct game');
    assert.equal(direct[0].icon_url, 'https://cdn.discordapp.com/app-icons/111111111111111111/directhash.png?size=128');

    const info = await games.info('363445589247131668');
    assert.deepEqual(info, {
      id: '363445589247131668', name: 'ROBLOX',
      icon_url: 'https://cdn.discordapp.com/app-icons/363445589247131668/rpcicon.png?size=128',
      cover_url: 'https://cdn.discordapp.com/app-icons/363445589247131668/rpccover.png?size=128'
    });
    await games.info('363445589247131668');
    assert.deepEqual(calls.rpc, ['363445589247131668'], 'RPC info is cached');
    await games.info('363445589247131668', '', true);
    assert.equal(calls.rpc.length, 2, 'refresh bypasses RPC cache');
    assert.equal(calls.detectable, 1, 'refresh does not reload the catalogue');

    const gta = await games.info('1445160676522856458');
    assert.equal(gta.name, 'Grand Theft Auto VI');
    assert.equal(gta.icon_url, 'https://cdn.discordapp.com/app-icons/1445160676522856458/gtaicon.png?size=128');
    const extra = await games.info('999999999999999999');
    assert.equal(extra.name, 'Mystery App');
    assert.equal(extra.icon_url, 'https://cdn.discordapp.com/app-icons/999999999999999999/mysteryicon.png?size=128');
    assert.equal(await games.info('fallback-0'), null);

    const cached = createGames({ cacheFile, fetchImpl: async () => { throw new Error('network down'); } });
    const fromCache = await cached.info('363445589247131668');
    assert.equal(fromCache.name, 'ROBLOX');
    assert.equal(fromCache.icon_url, 'https://cdn.discordapp.com/app-icons/363445589247131668/coverhash.png?size=128');
    const cachedGta = await cached.info('1445160676522856458');
    assert.equal(cachedGta.name, 'Grand Theft Auto VI');
    assert.equal(cachedGta.icon_url, '', 'cached metadata stays usable when RPC is offline');
    const offlineExtra = await cached.info('999999999999999999');
    assert.equal(offlineExtra, null, 'unknown numeric IDs need a live RPC response');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('preview header renders platform, provider and game icons', () => {
  const src = fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
  const stub = () => ({
    addEventListener() {}, style: {}, dataset: {}, title: '', value: '', textContent: '', innerHTML: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, removeAttribute() {}, getAttribute() { return null; }, hidden: false
  });
  const ctx = { document: { querySelector: stub, querySelectorAll: () => [] }, console, URLSearchParams, setTimeout, clearTimeout };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const render = (type, data) => vm.runInContext(`previewTagMarkup(${JSON.stringify(type)}, ${JSON.stringify(data)})`, ctx);

  const ps = render('Playing', { activity: 0, device: 'PlayStation 5', title: 'GTA VI' });
  assert.match(ps, /data-tag-kind="platform" data-tag-icon="playstation"/);
  assert.match(ps, /<span class="previewtag-text">Playing<\/span>/);
  assert.doesNotMatch(ps, /class="previewtag-icon" hidden/);
  assert.match(render('Playing', { activity: 0, device: 'Xbox' }), /data-tag-icon="xbox"/);
  assert.match(render('Playing', { activity: 0, device: 'Meta Quest' }), /data-tag-icon="quest"/);
  assert.match(render('Playing', { activity: 0, device: 'VR' }), /data-tag-icon="quest"/);
  assert.match(render('Playing', { activity: 0, device: 'Desktop', game: { id: '1', name: 'ROBLOX' }, title: 'ROBLOX' }), /data-tag-kind="provider" data-tag-icon="roblox"/);
  assert.match(render('Playing', { activity: 0, device: 'Desktop', game: { id: '1', name: 'Roblox' }, title: 'ROBLOX' }), /data-tag-kind="provider" data-tag-icon="roblox"/);
  assert.match(render('Playing', { activity: 0, device: 'Desktop', game: { id: '2', name: 'League of Legends' }, title: 'League of Legends' }), /data-tag-kind="provider" data-tag-icon="league"/);
  assert.match(render('Playing', { activity: 0, device: 'Android', mode: 'mobile', title: 'Custom' }), /data-tag-icon="android"/);
  assert.match(render('Playing', { activity: 0, device: 'iOS', mode: 'mobile', title: 'Custom' }), /data-tag-icon="ios"/);
  // Preview activity icons follow the Studio device, not the profile mode.
  assert.match(render('Playing', { activity: 0, device: 'PlayStation 5', mode: 'vr', title: 'GTA VI' }), /data-tag-icon="playstation"/);
  assert.match(render('Playing', { activity: 0, device: 'PlayStation 4', mode: 'console', title: 'GTA VI' }), /data-tag-icon="playstation"/);
  assert.match(render('Playing', { activity: 0, device: 'Android', mode: 'desktop', title: 'Custom' }), /data-tag-icon="android"/);
  assert.match(render('Playing', { activity: 0, device: 'Desktop', mode: 'mobile', title: 'Custom' }), /class="previewtag-icon" hidden/);
  assert.match(render('Playing', { activity: 0, device: 'Desktop', mode: 'console', title: 'GTA VI' }), /class="previewtag-icon" hidden/);
  assert.match(render('Playing', { activity: 0, device: 'Desktop', mode: 'vr', title: 'Custom' }), /class="previewtag-icon" hidden/);

  const gtaArt = 'https://cdn.example/gta.png?a=1&b=%22x';
  const game = render('Playing', { activity: 0, device: 'Desktop', game: { id: '3', name: 'Grand Theft Auto VI', icon: gtaArt }, title: 'Grand Theft Auto VI' });
  assert.match(game, /data-tag-kind="game" data-tag-icon="game"/);
  assert.match(game, /<img src="https:\/\/cdn\.example\/gta\.png\?a=1&amp;b=%22x" alt="">/);
  const custom = render('Playing', { activity: 0, device: 'Desktop', title: 'Custom' });
  assert.match(custom, /class="previewtag-icon" hidden aria-hidden="true"><\/span><span class="previewtag-text">Playing<\/span>/);
  const stream = render('Streaming', { activity: 1, device: 'PlayStation 5', title: 'GTA VI' });
  assert.match(stream, /class="previewtag-icon" hidden/);
  assert.match(stream, /<span class="previewtag-text">Streaming<\/span>/);
  const fallback = vm.runInContext(`fallbackArt('Grand Theft Auto')`, ctx);
  assert.match(fallback, /^data:image\/svg\+xml;charset=UTF-8,/);
  assert.doesNotMatch(fallback, /linearGradient|gradient/i);
});

test('online status preview is independent from RPC activity and switches are separate', () => {
  const src = fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="statusToggle"[^>]*aria-label="Toggle status online"/);
  assert.match(html, /id="presenceToggle"[^>]*aria-label="Toggle RPC activity"/);
  const stub = () => ({
    addEventListener() {}, style: {}, dataset: {}, title: '', value: '', textContent: '', innerHTML: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, removeAttribute() {}, getAttribute() { return null; }, hidden: false
  });
  const ctx = { document: { querySelector: stub, querySelectorAll: () => [] }, console, URLSearchParams, setTimeout, clearTimeout };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const preview = patch => vm.runInContext(`
    ME = ${JSON.stringify(patch.me || {})};
    CFG = ${JSON.stringify(patch.cfg || {})};
    previewStatus(CFG);
  `, ctx);
  assert.equal(preview({ me: { active: false, rpcActive: false }, cfg: { statusOn: true, status: 'online', presence: false } }), 'online');
  assert.equal(preview({ me: { active: false, rpcActive: false }, cfg: { statusOn: true, status: 'idle', presence: false } }), 'idle');
  assert.equal(preview({ me: { active: false, rpcActive: false }, cfg: { statusOn: true, status: 'dnd', presence: false } }), 'dnd');
  assert.equal(preview({ me: { active: false, rpcActive: false }, cfg: { statusOn: true, status: 'offline', presence: false } }), 'offline');
  assert.equal(preview({ me: { active: true, rpcActive: false }, cfg: { statusOn: false, status: 'dnd', presence: false } }), 'offline');
  assert.equal(preview({ me: { active: true, rpcActive: true }, cfg: { statusOn: false, status: 'dnd', presence: true } }), 'online');
});

test('default OAuth scope includes guild membership read', () => {
  const scopes = DEFAULT_SCOPE.split(/\s+/);
  assert.ok(scopes.includes('identify'));
  assert.ok(scopes.includes('sdk.social_layer_presence'));
  assert.ok(scopes.includes('guilds.members.read'));
});

test('config exposes verification server, channel and role defaults', () => {
  const c = getConfig({});
  assert.equal(c.verify.enabled, true);
  assert.equal(c.verify.guildId, '1513487980390649987');
  assert.equal(c.verify.channelId, '1570691073070858310');
  assert.equal(c.verify.channelName, '✅・tools-verification');
  assert.equal(c.verify.roleId, '1513487980642439342');
  assert.equal(c.verify.roleName, '@RPC users');
  assert.equal(c.verify.inviteUrl, 'https://discord.gg/Pabs24KGAy');
  const guide = verificationGuide(c);
  assert.equal(guide.channelName, '✅・tools-verification');
  assert.equal(guide.roleName, '@RPC users');
  assert.equal(guide.channelUrl, 'https://discord.com/channels/1513487980390649987/1570691073070858310');
  assert.equal(getConfig({ VERIFY_DISABLED: '1' }).verify.enabled, false);
});

const verifyConfig = {
  verify: {
    enabled: true,
    guildId: 'g1',
    channelId: 'c1',
    roleId: 'r1',
    inviteUrl: 'https://discord.gg/test',
    cacheMs: 60000
  }
};
const verifyUser = id => ({ id, accessToken: 'tok', scopes: 'identify guilds.members.read' });

test('verifier requires guilds.members.read scope', async () => {
  let calls = 0;
  const v = createVerifier({
    config: verifyConfig,
    fetchImpl: async () => { calls++; return new Response('{}', { status: 200 }); }
  });
  const state = await v.check({ id: '1', accessToken: 'tok', scopes: 'identify' });
  assert.equal(state.verified, false);
  assert.equal(state.needsAuth, true);
  assert.equal(state.reason, 'scope');
  assert.equal(calls, 0);
  assert.equal(state.guide.roleId, 'r1');
});

test('verifier rejects users outside the guild (404)', async () => {
  const v = createVerifier({
    config: verifyConfig,
    fetchImpl: async () => new Response('{"message":"Unknown Guild"}', { status: 404 })
  });
  const state = await v.check(verifyUser('2'));
  assert.equal(state.inGuild, false);
  assert.equal(state.hasRole, false);
  assert.equal(state.verified, false);
  assert.equal(state.needsAuth, false);
});

test('verifier requires the configured role', async () => {
  const v = createVerifier({
    config: verifyConfig,
    fetchImpl: async () => new Response(JSON.stringify({ roles: ['other-role'] }), { status: 200 })
  });
  const state = await v.check(verifyUser('3'));
  assert.equal(state.inGuild, true);
  assert.equal(state.hasRole, false);
  assert.equal(state.verified, false);
});

test('verifier accepts the verified role and caches the lookup', async () => {
  let calls = 0;
  let now = 1000;
  const v = createVerifier({
    config: verifyConfig,
    now: () => now,
    fetchImpl: async () => { calls++; return new Response(JSON.stringify({ roles: ['r1'] }), { status: 200 }); }
  });
  assert.equal((await v.check(verifyUser('4'))).verified, true);
  assert.equal((await v.check(verifyUser('4'))).verified, true);
  assert.equal(calls, 1);
  now += 61000;
  await v.check(verifyUser('4'));
  assert.equal(calls, 2);
  await v.check(verifyUser('4'), { force: true });
  assert.equal(calls, 3);
});

test('verifier asks for reconnect on 403 and fails closed on network errors', async () => {
  const v403 = createVerifier({
    config: verifyConfig,
    fetchImpl: async () => new Response('{}', { status: 403 })
  });
  const s403 = await v403.check(verifyUser('5'));
  assert.equal(s403.needsAuth, true);
  assert.equal(s403.verified, false);

  const vErr = createVerifier({
    config: verifyConfig,
    fetchImpl: async () => { throw new Error('offline'); }
  });
  const sErr = await vErr.check(verifyUser('6'));
  assert.equal(sErr.verified, false);
  assert.equal(sErr.reason, 'unavailable');
});

test('verifier can be disabled with VERIFY_DISABLED', async () => {
  const v = createVerifier({ config: { verify: { enabled: false, cacheMs: 0 } } });
  const state = await v.check({ id: '7', accessToken: 'tok' });
  assert.equal(state.required, false);
  assert.equal(state.verified, true);
});

for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log('ok   ' + name); }
  catch (e) { console.error('FAIL ' + name + '\n     ' + e.message); process.exitCode = 1; }
}

console.log('\n' + passed + ' tests passed');
