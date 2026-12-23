import assert from 'node:assert/strict';
import { DEFAULT_CFG, cleanCfg, cleanCard, buildActivity } from './lib/presence.js';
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
  const card = cleanCard({ name: 'Hello', presence: true, details: 'd', autoCards: [{ name: 'Nested' }] });
  assert.equal(card.name, 'Hello');
  assert.equal(card.presence, false);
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

test('buildActivity maps device to platform', async () => {
  assert.equal((await buildActivity({ ...DEFAULT_CFG, device: 'PlayStation 5' }, { appId: '42' })).platform, 'ps5');
  assert.equal((await buildActivity({ ...DEFAULT_CFG, device: 'Whatever' }, { appId: '42' })).platform, 'desktop');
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
