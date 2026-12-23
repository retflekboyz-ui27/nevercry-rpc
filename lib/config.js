// Environment loading + shared config.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SCOPE } from './oauth.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadEnvFile(file = path.join(ROOT, '.env')) {
  try {
    const envText = fs.readFileSync(file, 'utf8');
    for (const line of envText.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch {}
}

export function getConfig(env = process.env) {
  const clientId = env.DISCORD_CLIENT_ID || '';
  const clientSecret = env.DISCORD_CLIENT_SECRET || '';
  return {
    root: ROOT,
    port: Number(env.SERVER_PORT || env.PORT || 3000),
    publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
    clientId,
    clientSecret,
    configured: !!(clientId && clientSecret),
    scopes: (env.DISCORD_SCOPES || DEFAULT_SCOPE).trim(),
    links: {
      support: env.LINK_SUPPORT || '',
      youtube: env.LINK_YOUTUBE || '',
      github: env.LINK_GITHUB || ''
    },
    dataDir: env.DATA_DIR || path.join(ROOT, 'data'),
    gamesCache: env.GAMES_CACHE || (env.VERCEL ? '/tmp/games-cache.json' : path.join(env.DATA_DIR || path.join(ROOT, 'data'), 'games-cache.json')),
    cookie: 'nc_sid',
    sessionTtlMs: 30 * 864e5,
    proxySecret: env.PROXY_SECRET || '',
    verify: {
      enabled: env.VERIFY_DISABLED !== '1',
      guildId: env.DISCORD_GUILD_ID || '1513487980390649987',
      channelId: env.DISCORD_VERIFY_CHANNEL_ID || '1570691073070858310',
      channelName: env.DISCORD_VERIFY_CHANNEL_NAME || '✅・tools-verification',
      roleId: env.DISCORD_VERIFY_ROLE_ID || '1513487980642439342',
      roleName: env.DISCORD_VERIFY_ROLE_NAME || '@RPC users',
      inviteUrl: env.DISCORD_INVITE_URL || 'https://discord.gg/Pabs24KGAy',
      cacheMs: Math.max(0, Number(env.VERIFY_CACHE_MS || 60000))
    },
    ackTimeoutMs: Number(env.ACK_TIMEOUT_MS || 10500),
    workerPollMs: Number(env.WORKER_POLL_MS || ((env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) ? 8000 : 1500))
  };
}
