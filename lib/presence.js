// Pure config sanitising + Discord activity payload building.

export const ONLINE_STATUSES = ['online', 'idle', 'dnd', 'offline'];
export const PRESENCE_MODES = ['mobile', 'desktop', 'console', 'vr'];

export const DEFAULT_CFG = {
  presence: false,
  statusOn: false,
  status: 'online',
  mode: 'desktop',
  activity: 0,
  device: 'Desktop',
  name: '',
  details: '',
  state: '',
  link: '',
  large: '',
  small: '',
  pcur: '',
  pmax: '',
  b1l: '',
  b1u: '',
  b2l: '',
  b2u: '',
  timing: 'elapsed',
  tsAgo: 0,
  tsLen: 0,
  game: null,
  cards: [],
  autoCards: [],
  rotOn: false,
  rotSec: 60,
  sleepHours: 0
};

const str = (v, max = 128) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const MODE_BY_DEVICE = {
  Desktop: 'desktop', PC: 'desktop',
  Android: 'mobile', Samsung: 'mobile', iOS: 'mobile',
  Xbox: 'console', 'PlayStation 5': 'console', 'PlayStation 4': 'console',
  'Meta Quest': 'vr', VR: 'vr'
};
const DEVICE_PLATFORM = {
  Desktop: 'desktop', PC: 'desktop', 'PlayStation 5': 'ps5', 'PlayStation 4': 'ps4', Xbox: 'xbox',
  'Meta Quest': 'meta_quest', VR: 'meta_quest', Android: 'android', iOS: 'ios', Samsung: 'android'
};
const MODE_DEFAULT_PLATFORM = { desktop: 'desktop', mobile: 'android', console: 'xbox', vr: 'meta_quest' };

// Discord classifies a Gateway session's platform from identify properties,
// especially properties.browser (Client Status Type). Some browser conventions:
// Discord Client -> desktop, Discord Android/iOS -> mobile, Discord Embedded ->
// embedded, Discord VR -> vr. Changing the mode therefore requires a fresh
// identify (reconnect) so Discord moves the session to the right client_status.
const DESKTOP_PROPERTIES = {
  os: 'Windows', os_version: '10.0.26100', os_arch: 'x64', app_arch: 'x64',
  browser: 'Discord Client', device: 'Desktop',
  browser_user_agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.328 Chrome/134.0.6998.179 Electron/35.1.5 Safari/537.36',
  browser_version: '35.1.5', client_version: '1.0.328', client_build_number: 397417,
  native_build_number: 63309, release_channel: 'stable', system_locale: 'en-US'
};
const ANDROID_PROPERTIES = {
  os: 'Android', os_version: '34', browser: 'Discord Android', device: 'a20e',
  browser_user_agent: '', browser_version: '', client_version: '280.2 - rn',
  client_build_number: 4025, release_channel: 'stable', system_locale: 'en-US', design_id: 2
};
const IOS_PROPERTIES = {
  os: 'iOS', os_version: '17.4.1', browser: 'Discord iOS', device: 'iPhone14,5',
  browser_user_agent: '', browser_version: '', client_version: '227.0',
  client_build_number: 58755, release_channel: 'stable', system_locale: 'en-US', design_id: 2
};
const VR_PROPERTIES = {
  os: 'Android', os_version: '12', browser: 'Discord VR', device: 'Quest 3',
  browser_user_agent: 'Discord VR/1.0', browser_version: '1.0',
  client_version: '1.0', client_build_number: 1, release_channel: 'stable', system_locale: 'en-US'
};
const CONSOLE_PROPERTIES = {
  os: 'Xbox', browser: 'Discord Embedded', device: 'Xbox',
  browser_user_agent: 'Discord Embedded/0.0.8', browser_version: '0.0.8',
  client_version: '0.0.8', client_build_number: 4440, release_channel: 'stable', system_locale: 'en-US'
};

export function identifyProperties(cfg) {
  const mode = PRESENCE_MODES.includes(cfg?.mode) ? cfg.mode : modeFromDevice(cfg?.device);
  const device = str(cfg?.device, 32) || 'Desktop';
  if (mode === 'mobile') {
    if (device === 'iOS') return { ...IOS_PROPERTIES };
    return { ...ANDROID_PROPERTIES, device: device === 'Samsung' ? 'SM-S918B' : ANDROID_PROPERTIES.device };
  }
  if (mode === 'vr') return { ...VR_PROPERTIES };
  if (mode === 'console') {
    const playstation = /^PlayStation/i.test(device);
    return { ...CONSOLE_PROPERTIES, os: playstation ? 'Playstation' : 'Xbox', device: playstation ? (device || 'PlayStation 5') : 'Xbox' };
  }
  return { ...DESKTOP_PROPERTIES };
}

export function identifyKey(cfg) {
  return JSON.stringify(identifyProperties(cfg));
}

export function normalizeOnlineStatus(v) {
  return ONLINE_STATUSES.includes(v) ? v : 'online';
}

// User-facing "offline" is Discord's "invisible" status (stay connected, appear offline).
export function gatewayStatus(v) {
  if (v === 'invisible') return 'invisible';
  const s = normalizeOnlineStatus(v);
  return s === 'offline' ? 'invisible' : s;
}

// Online status and RPC activity are independent switches. Either one keeps the
// gateway session open; the selected status only applies while statusOn is on.
export function wantsGateway(cfg) {
  return !!(cfg && (cfg.presence || cfg.statusOn));
}

export function effectiveGatewayStatus(cfg) {
  if (cfg && cfg.statusOn) return gatewayStatus(cfg.status);
  return cfg && cfg.presence ? 'online' : 'invisible';
}

export function modeFromDevice(device) {
  return MODE_BY_DEVICE[str(device, 32)] || 'desktop';
}

// Mode (client status) and device (activity platform) are independent.
// Device 'Desktop' is the default and means "follow the mode".
export function activityPlatform(cfg) {
  const device = str(cfg?.device, 32) || 'Desktop';
  if (device !== 'Desktop' && DEVICE_PLATFORM[device]) return DEVICE_PLATFORM[device];
  const mode = PRESENCE_MODES.includes(cfg?.mode) ? cfg.mode : modeFromDevice(device);
  return MODE_DEFAULT_PLATFORM[mode];
}
// Discord's activity header only draws provider icons when the name matches exactly (case-sensitive).
const PROVIDER_NAME_MAP = new Map([
  ['roblox', 'Roblox'],
  ['league of legends', 'League of Legends']
]);
export function canonicalProviderName(v) {
  const s = str(v, 128);
  return PROVIDER_NAME_MAP.get(s.toLowerCase()) || s;
}
const httpUrl = (v, max = 512) => {
  const s = str(v, max);
  return /^https?:\/\//i.test(s) ? s : '';
};
// Artwork kept in saved presets may also be one of the generated inline images.
const imageSrc = (v, max = 512) => {
  const s = str(v, max);
  if (/^https?:\/\//i.test(s)) return s;
  if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(s)) return s;
  if (/^data:image\/svg\+xml(?:;charset=utf-8)?,[^<>"']+$/i.test(s)) return s;
  return '';
};
const int = (v, min, max, fallback = 0) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
};

export function cleanGame(g) {
  if (!g || typeof g !== 'object') return null;
  const name = str(g.name, 100);
  if (!name) return null;
  const id = str(String(g.id ?? ''), 32);
  const icon = imageSrc(g.icon_url || g.icon, 4096);
  return { id, name, ...(icon ? { icon } : {}) };
}

export function cleanCard(c, base = {}) {
  const src = c && typeof c === 'object' ? { ...c } : {};
  delete src.cards;
  delete src.autoCards;
  delete src.presence;
  delete src.statusOn;
  return cleanCfg({ ...base, ...src, cards: [], autoCards: [] }, { ...DEFAULT_CFG, ...base, cards: [], autoCards: [] });
}

export function cleanCfg(input, base = DEFAULT_CFG) {
  const i = input && typeof input === 'object' ? input : {};
  const out = { ...base };
  if ('activity' in i) out.activity = int(i.activity, 0, 5, 0);
  if ('device' in i) out.device = str(i.device, 32) || 'Desktop';
  if ('mode' in i) out.mode = PRESENCE_MODES.includes(i.mode) ? i.mode : modeFromDevice(out.device);
  else if ('device' in i || !PRESENCE_MODES.includes(out.mode)) out.mode = modeFromDevice(out.device);
  if ('status' in i) out.status = normalizeOnlineStatus(i.status);
  else out.status = normalizeOnlineStatus(out.status);
  if ('statusOn' in i && typeof i.statusOn === 'boolean') out.statusOn = i.statusOn;
  if (typeof out.statusOn !== 'boolean') out.statusOn = false;
  if ('name' in i) out.name = str(i.name, 128);
  if ('details' in i) out.details = str(i.details, 128);
  if ('state' in i) out.state = str(i.state, 128);
  if ('link' in i) out.link = httpUrl(i.link, 512) && /^https?:\/\//i.test(str(i.link, 512)) ? str(i.link, 512) : '';
  if ('large' in i) out.large = httpUrl(i.large, 512) && /^https?:\/\//i.test(str(i.large, 512)) ? str(i.large, 512) : '';
  if ('small' in i) out.small = httpUrl(i.small, 512) && /^https?:\/\//i.test(str(i.small, 512)) ? str(i.small, 512) : '';
  if ('pcur' in i) out.pcur = i.pcur === '' ? '' : int(i.pcur, 0, 99, 0);
  if ('pmax' in i) out.pmax = i.pmax === '' ? '' : int(i.pmax, 0, 99, 0);
  if ('b1l' in i) out.b1l = str(i.b1l, 32);
  if ('b1u' in i) out.b1u = httpUrl(i.b1u);
  if ('b2l' in i) out.b2l = str(i.b2l, 32);
  if ('b2u' in i) out.b2u = httpUrl(i.b2u);
  if ('timing' in i) out.timing = ['elapsed', 'range', 'none'].includes(i.timing) ? i.timing : 'elapsed';
  if ('tsAgo' in i) out.tsAgo = int(i.tsAgo, 0, 10080, 0);
  if ('tsLen' in i) out.tsLen = int(i.tsLen, 0, 10080, 0);
  if ('game' in i) out.game = cleanGame(i.game);
  if ('presence' in i && typeof i.presence === 'boolean') out.presence = i.presence;
  if ('rotOn' in i) out.rotOn = !!i.rotOn;
  else if (!Array.isArray(base.autoCards)) out.rotOn = false;
  if ('rotSec' in i) out.rotSec = int(i.rotSec, 30, 3600, 60);
  if ('sleepHours' in i) out.sleepHours = int(i.sleepHours, 0, 168, 0);
  if (Array.isArray(i.cards)) out.cards = i.cards.slice(0, 20).map(c => cleanCard(c));
  if (Array.isArray(i.autoCards)) out.autoCards = i.autoCards.slice(0, 20).map(c => cleanCard(c));
  else if (Array.isArray(base.autoCards)) out.autoCards = base.autoCards.slice(0, 20).map(c => cleanCard(c));
  else out.autoCards = [];
  return out;
}

export function buildPresence(cfg, activity) {
  const payload = { activities: activity ? [activity] : [], afk: false, since: null, status: gatewayStatus(cfg?.status) };
  return payload;
}

// Resolve assets via callback(value) -> string|null, then build the activity object.
export async function buildActivity(cfg, { appId, resolveAsset = async v => v, now = Date.now() }) {
  const game = cfg.game && cfg.game.name ? cfg.game : null;
  // Typed text wins when it only differs in letter case (e.g. ROBLOX); artwork still comes from the game.
  const typed = str(cfg.name, 128);
  const gameName = game ? canonicalProviderName(game.name) : '';
  const name = ((!game || typed.toLowerCase() === gameName.toLowerCase() ? typed : gameName) || gameName || 'Nevercry Studio').slice(0, 128);
  const type = Number(cfg.activity);
  const activity = {
    name,
    type: [0, 1, 2, 3, 5].includes(type) ? type : 0,
    application_id: appId
  };
  if (type === 1 && cfg.link) activity.url = cfg.link;
  if (cfg.details) activity.details = cfg.details;
  if (cfg.state) activity.state = cfg.state;

  let start, end;
  if (cfg.timing === 'elapsed') {
    start = now - int(cfg.tsAgo, 0, 10080) * 60000;
  } else if (cfg.timing === 'range') {
    start = now - int(cfg.tsAgo, 0, 10080) * 60000;
    const len = int(cfg.tsLen, 0, 10080);
    if (len > 0) end = start + len * 60000;
  }
  if (start !== undefined || end !== undefined) {
    activity.timestamps = {};
    if (start !== undefined) activity.timestamps.start = start;
    if (end !== undefined) activity.timestamps.end = end;
  }

  const largeRaw = cfg.large || (game && /^https?:\/\//i.test(game.icon || '') ? game.icon : '');
  const large = largeRaw ? await resolveAsset(largeRaw) : null;
  const small = cfg.small ? await resolveAsset(cfg.small) : null;
  if (large || small) {
    activity.assets = {};
    if (large) { activity.assets.large_image = large; if (name) activity.assets.large_text = name; }
    if (small) { activity.assets.small_image = small; if (cfg.state || cfg.details) activity.assets.small_text = (cfg.state || cfg.details).slice(0, 128); }
  }

  const pcur = Number(cfg.pcur), pmax = Number(cfg.pmax);
  if (Number.isFinite(pcur) && Number.isFinite(pmax) && pmax > 0 && pcur >= 0) {
    existingParty(pcur, pmax, activity);
  }

  const buttons = [];
  const urls = [];
  if (cfg.b1l && /^https?:\/\//i.test(cfg.b1u || '')) { buttons.push(cfg.b1l); urls.push(cfg.b1u); }
  if (cfg.b2l && /^https?:\/\//i.test(cfg.b2u || '')) { buttons.push(cfg.b2l); urls.push(cfg.b2u); }
  if (buttons.length) {
    activity.buttons = buttons;
    activity.metadata = { button_urls: urls };
  }

  activity.platform = activityPlatform(cfg);
  return activity;
}

function existingParty(cur, max, activity) {
  activity.party = { size: [Math.min(cur, max), max] };
}
