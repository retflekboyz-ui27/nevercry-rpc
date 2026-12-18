// Discord detectable-game catalogue with on-disk cache + popular fallback.
import fs from 'node:fs';
import path from 'node:path';

const POPULAR = [
  'Roblox', 'Minecraft', 'VALORANT', 'Grand Theft Auto V', 'Fortnite', 'Apex Legends',
  'Counter-Strike 2', 'League of Legends', 'Cyberpunk 2077', 'Overwatch 2', 'Genshin Impact',
  'Dota 2', 'PUBG: BATTLEGROUNDS', 'Rocket League', 'Among Us', 'osu!', 'Warframe', 'Destiny 2', 'Elden Ring'
];

const svg = (label, bg) => 'data:image/svg+xml;utf8,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="20" fill="${bg}"/><text x="50" y="60" text-anchor="middle" font-family="Arial,sans-serif" font-weight="800" font-size="30" fill="#fff">${label}</text></svg>`
);

const FALLBACK = POPULAR.slice(0, 12).map((name, i) => ({
  id: 'fallback-' + i, name, aliases: [], icon_url: svg(name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(), '#181b25')
}));

export function createGames({ cacheFile }) {
  let listPromise = null;

  async function load() {
    if (listPromise) return listPromise;
    listPromise = (async () => {
      try {
        if (fs.existsSync(cacheFile)) {
          const st = fs.statSync(cacheFile);
          if (Date.now() - st.mtimeMs < 7 * 864e5) {
            const data = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
            if (Array.isArray(data) && data.length) return data;
          }
        }
      } catch {}
      try {
        const r = await fetch('https://discord.com/api/v10/applications/detectable', { headers: { 'user-agent': 'NevercryStudio/1.0' } });
        if (!r.ok) throw new Error('detectable ' + r.status);
        const raw = await r.json();
        const games = [];
        for (const g of raw) {
          if (!g || !g.id || !g.name) continue;
          const icon_url = g.icon_hash ? `https://cdn.discordapp.com/app-icons/${g.id}/${g.icon_hash}.png?size=128` : '';
          games.push({ id: String(g.id), name: String(g.name), aliases: (g.aliases || []).map(String), icon_url });
        }
        try {
          fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
          fs.writeFileSync(cacheFile, JSON.stringify(games));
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
        const g = games.find(x => x.name.toLowerCase() === name.toLowerCase());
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

  async function info(id, name = '', refresh = false) {
    if (refresh) listPromise = null;
    const games = await load();
    let g = games.find(x => x.id === String(id));
    if (!g && name) {
      const n = String(name).toLowerCase();
      g = games.find(x => x.name.toLowerCase() === n);
    }
    if (!g) return null;
    return { id: g.id, name: g.name, icon_url: g.icon_url };
  }

  return { search, info, load };
}
