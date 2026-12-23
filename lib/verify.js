// Server-side verification: the user must be in our Discord guild and hold the verified role.
// Membership + roles are read with the OAuth `guilds.members.read` scope.
import { API } from './oauth.js';

export const VERIFY_SCOPE = 'guilds.members.read';

export function verificationGuide(config) {
  const v = (config && config.verify) || {};
  const guildId = String(v.guildId || '');
  const channelId = String(v.channelId || '');
  return {
    inviteUrl: v.inviteUrl || '',
    guildId,
    channelId,
    channelName: v.channelName || '',
    channelUrl: guildId && channelId ? `https://discord.com/channels/${guildId}/${channelId}` : '',
    roleId: String(v.roleId || ''),
    roleName: v.roleName || ''
  };
}

export function hasScope(user, scope = VERIFY_SCOPE) {
  const scopes = String((user && user.scopes) || '').split(/\s+/).filter(Boolean);
  return scopes.includes(scope);
}

export function createVerifier({ config, log = () => {}, fetchImpl, now = () => Date.now() } = {}) {
  const doFetch = fetchImpl || ((...args) => fetch(...args));
  const cache = new Map();
  const verifyCfg = (config && config.verify) ? config.verify : { enabled: false };
  const cacheMs = Math.max(0, Number(verifyCfg.cacheMs ?? 60000));
  const guide = verificationGuide(config);

  function invalidate(userId) {
    if (userId == null) cache.clear();
    else cache.delete(String(userId));
  }

  function makeState(extra) {
    return { required: verifyCfg.enabled !== false, guide, ...extra };
  }

  async function fetchState(user) {
    const checkedAt = now();
    if (verifyCfg.enabled === false) {
      return makeState({ verified: true, inGuild: true, hasRole: true, needsAuth: false, checkedAt });
    }
    if (!verifyCfg.guildId || !verifyCfg.roleId) {
      return makeState({
        verified: false, inGuild: false, hasRole: false, needsAuth: false,
        reason: 'config', error: 'Verification is not configured', checkedAt
      });
    }
    if (!hasScope(user)) {
      return makeState({ verified: false, inGuild: false, hasRole: false, needsAuth: true, reason: 'scope', checkedAt });
    }
    let r;
    try {
      r = await doFetch(`${API}/users/@me/guilds/${encodeURIComponent(verifyCfg.guildId)}/member`, {
        headers: { Authorization: `Bearer ${user.accessToken || ''}` }
      });
    } catch (e) {
      log('verification lookup failed:', e && e.message);
      return makeState({
        verified: false, inGuild: false, hasRole: false, needsAuth: false,
        reason: 'unavailable', error: 'Discord API unreachable', checkedAt
      });
    }
    if (r.status === 404) {
      return makeState({ verified: false, inGuild: false, hasRole: false, needsAuth: false, checkedAt });
    }
    if (r.status === 401 || r.status === 403) {
      return makeState({
        verified: false, inGuild: false, hasRole: false, needsAuth: true,
        reason: r.status === 401 ? 'unauthorized' : 'forbidden', checkedAt
      });
    }
    let j = {};
    try { j = await r.json(); } catch {}
    if (!r.ok) {
      log('verification lookup error:', r.status, j && j.message);
      return makeState({
        verified: false, inGuild: false, hasRole: false, needsAuth: false,
        reason: 'unavailable', error: 'Discord API error', checkedAt
      });
    }
    const roles = Array.isArray(j.roles) ? j.roles.map(String) : [];
    const hasRole = roles.includes(String(verifyCfg.roleId));
    return makeState({ verified: hasRole, inGuild: true, hasRole, needsAuth: false, checkedAt });
  }

  async function check(user, { force = false } = {}) {
    if (!user || user.id == null) {
      return makeState({
        verified: false, inGuild: false, hasRole: false, needsAuth: false,
        reason: 'unauthenticated', checkedAt: now()
      });
    }
    const key = String(user.id);
    const token = String(user.accessToken || '');
    const t = now();
    const hit = cache.get(key);
    if (!force && hit && hit.token === token && t - hit.at < cacheMs) return hit.state;
    const next = await fetchState(user);
    cache.set(key, { token, at: t, state: next });
    return next;
  }

  return { check, invalidate, hasScope };
}
