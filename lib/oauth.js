// Discord OAuth2 helpers.
export const API = 'https://discord.com/api/v10';
export const DEFAULT_SCOPE = 'identify sdk.social_layer_presence guilds.members.read';

export function oauthAuthorizeUrl({ clientId, redirectUri, state, scope = DEFAULT_SCOPE }) {
  const q = new URLSearchParams({
    client_id: clientId, response_type: 'code', scope, redirect_uri: redirectUri, state
  });
  return 'https://discord.com/oauth2/authorize?' + q.toString();
}

async function tokenRequest(fields) {
  const r = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || `Token request failed (${r.status})`);
  return j;
}

export const exchangeCode = ({ clientId, clientSecret, code, redirectUri }) =>
  tokenRequest({ client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code', code, redirect_uri: redirectUri });

export const refreshToken = ({ clientId, clientSecret, refreshToken }) =>
  tokenRequest({ client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken });

export async function fetchMe(accessToken) {
  const r = await fetch(`${API}/users/@me`, { headers: { Authorization: `Bearer ${accessToken}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `Discord user request failed (${r.status})`);
  return j;
}

export function avatarUrl(u) {
  if (u.avatar) return `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128`;
  const idx = Number((BigInt(u.id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

// Refresh the access token if needed; mutates `user` and reports whether it changed.
export async function ensureAccessToken(user, { clientId, clientSecret }) {
  const now = Date.now();
  if (user.accessToken && (!user.tokenExpiresAt || now < user.tokenExpiresAt - 60000)) {
    return { token: user.accessToken, changed: false };
  }
  if (!user.refreshToken) throw new Error('Discord session expired — please log in again');
  const tok = await refreshToken({ clientId, clientSecret, refreshToken: user.refreshToken });
  user.accessToken = tok.access_token;
  if (tok.refresh_token) user.refreshToken = tok.refresh_token;
  if (tok.scope) user.scopes = tok.scope;
  user.tokenExpiresAt = now + (tok.expires_in || 604800) * 1000;
  return { token: user.accessToken, changed: true };
}
