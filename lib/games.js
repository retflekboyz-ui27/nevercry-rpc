// Discord detectable-game catalogue with on-disk cache + popular fallback.
import fs from 'node:fs';
import path from 'node:path';
import { canonicalProviderName } from './presence.js';

const POPULAR = [
  'Roblox', 'Minecraft', 'VALORANT', 'Grand Theft Auto V', 'Fortnite', 'Apex Legends',
  'Counter-Strike 2', 'League of Legends', 'Cyberpunk 2077', 'Overwatch 2', 'Genshin Impact',
  'Dota 2', 'PUBG: BATTLEGROUNDS', 'Rocket League', 'Among Us', 'osu!', 'Warframe', 'Destiny 2', 'Elden Ring'
];

const CACHE_VERSION = 2;
const CACHE_TTL_MS = 7 * 864e5;
const CDN = 'https://cdn.discordapp.com/app-icons';
const RPC_TTL_MS = 6 * 3600e3;
const RPC_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
  accept: 'application/json, text/plain, */*',
  'accept-language': 'en-US,en;q=0.9'
};
// Game names Discord's client matches for provider icons (canonicalised in presence.js).
const canonicalName = v => canonicalProviderName(v) || String(v || '').trim();
const iconUrl = (id, hash) => (id && hash ? `${CDN}/${encodeURIComponent(id)}/${encodeURIComponent(hash)}.png?size=128` : '');
const svg = label => 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="20" fill="#2b2d31"/><text x="50" y="60" text-anchor="middle" font-family="Arial,sans-serif" font-weight="800" font-size="30" fill="#f2f3f5">${label}</text></svg>`
);

const FALLBACK = POPULAR.slice(0, 12).map((name, i) => ({
  id: 'fallback-' + i, name, aliases: [], icon_url: svg(name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase())
}));

function normalizeStored(g) {
  if (!g || !g.id || !g.name) return null;
  return {
    id: String(g.id),
    name: canonicalName(g.name),
    aliases: Array.isArray(g.aliases) ? g.aliases.map(String) : [],
    icon_url: typeof g.icon_url === 'string' ? g.icon_url : ''
  };
}

export function createGames({ cacheFile, fetchImpl = fetch, rpcCacheMs = RPC_TTL_MS, now = Date.now } = {}) {
  let listPromise = null;
  const rpcCache = new Map();

  async function fetchJson(url, headers) {
    const r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  async function load() {
    if (listPromise) return listPromise;
    listPromise = (async () => {
      try {
        if (cacheFile && fs.existsSync(cacheFile)) {
          const st = fs.statSync(cacheFile);
          if (Date.now() - st.mtimeMs < CACHE_TTL_MS) {
            const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
            if (cached && cached.version === CACHE_VERSION && Array.isArray(cached.games) && cached.games.length) {
              return cached.games.map(normalizeStored).filter(Boolean);
            }
          }
        }
      } catch {}
      try {
        const raw = await fetchJson('https://discord.com/api/v10/applications/detectable', { 'user-agent': 'NevercryStudio/1.0' });
        if (!Array.isArray(raw)) throw new Error('detectable response is not an array');
        const games = [];
        for (const g of raw) {
          if (!g || !g.id || !g.name) continue;
          const coverHash = typeof g.cover_image_hash === 'string' ? g.cover_image_hash : '';
          const directIcon = iconUrl(g.id, typeof g.icon_hash === 'string' ? g.icon_hash : '');
          games.push({
            id: String(g.id),
            name: canonicalName(g.name),
            aliases: (g.aliases || []).map(String),
            icon_url: directIcon || iconUrl(g.id, coverHash)
          });
        }
        try {
          if (cacheFile) {
            fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
            fs.writeFileSync(cacheFile, JSON.stringify({ version: CACHE_VERSION, at: Date.now(), games }));
          }
        } catch {}
        return games;
      } catch {
        return FALLBACK;
      }
    })();
    return listPromise;
  }

  async function search(q = '', limit = 24) {
    const games = await load();
    const query = String(q || '').trim().toLowerCase();
    if (!query) {
      const out = [];
      const seen = new Set();
      for (const name of POPULAR) {
        const g = games.find(x => x.name.toLowerCase() === name.toLowerCase() || (x.aliases || []).some(a => a.toLowerCase() === name.toLowerCase()));
        if (g && !seen.has(g.id)) { out.push(g); seen.add(g.id); }
      }
      for (const g of games) {
        if (out.length >= limit) break;
        if (!seen.has(g.id)) { out.push(g); seen.add(g.id); }
      }
      return out.slice(0, limit);
    }
    const starts = [], includes = [];
    for (const g of games) {
      const n = g.name.toLowerCase();
      if (n.startsWith(query)) starts.push(g);
      else if (n.includes(query) || (g.aliases || []).some(a => a.toLowerCase().includes(query))) includes.push(g);
      if (starts.length >= limit) break;
    }
    return [...starts, ...includes].slice(0, limit);
  }

  // Public RPC endpoint exposes the app's square icon + canonical name even when detectable omits icon_hash.
  async function rpcInfo(id, refresh = false) {
    const hit = rpcCache.get(id);
    const ttl = hit && hit.data ? rpcCacheMs : Math.min(rpcCacheMs, 60e3);
    if (!refresh && hit && now() - hit.at < ttl) return hit.data;
    let data = null;
    try {
      const j = await fetchJson(`https://discord.com/api/v10/applications/${encodeURIComponent(id)}/rpc`, RPC_HEADERS);
      if (j && typeof j === 'object') {
        data = {
          name: typeof j.name === 'string' ? j.name : '',
          icon: typeof j.icon === 'string' ? j.icon : '',
          cover_image: typeof j.cover_image === 'string' ? j.cover_image : ''
        };
      }
    } catch {}
    rpcCache.set(id, { at: now(), data });
    return data;
  }

  async function info(id, name = '', refresh = false) {
    const games = await load();
    const sid = String(id);
    let g = games.find(x => x.id === sid);
    if (!g && name) {
      const wanted = String(name).trim().toLowerCase();
      g = games.find(x => x.name.toLowerCase() === wanted || (x.aliases || []).some(a => a.toLowerCase() === wanted));
    }
    // A saved numeric Discord application ID can still resolve via the public RPC endpoint.
    if (!g && /^\d{15,22}$/.test(sid)) {
      const rpc = await rpcInfo(sid, refresh);
      if (rpc && (rpc.name || rpc.icon || rpc.cover_image)) {
        const rpcIcon = iconUrl(sid, rpc.icon || '');
        const rpcCover = iconUrl(sid, rpc.cover_image || '');
        const result = { id: sid, name: canonicalName(rpc.name || name || 'Unknown game'), icon_url: rpcIcon || rpcCover || '' };
        if (rpcCover && rpcCover !== result.icon_url) result.cover_url = rpcCover;
        return result;
      }
    }
    if (!g) return null;
    const rpc = /^\d{15,22}$/.test(g.id) ? await rpcInfo(g.id, refresh) : null;
    const rpcIcon = iconUrl(g.id, rpc?.icon || '');
    const rpcCover = iconUrl(g.id, rpc?.cover_image || '');
    const icon_url = rpcIcon || g.icon_url || rpcCover || '';
    const result = {
      id: g.id,
      name: canonicalName(rpc?.name || g.name),
      icon_url
    };
    if (rpcCover && rpcCover !== icon_url) result.cover_url = rpcCover;
    return result;
  }

  return { search, info, load };
}
