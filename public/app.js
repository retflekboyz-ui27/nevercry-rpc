const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
let ME = null, CFG = {}, GAME = null;
let formInitialized = false;
let gameSearchSeq = 0;
let hasAuthenticatedSession = false;
let pendingActivation = false;

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

async function api(path, body, allow401 = false) {
  const r = await fetch('/api/' + path, {
    credentials: 'same-origin',
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  let j;
  try { j = await r.json(); } catch { j = { error: 'Unexpected server response' }; }
  if (r.status === 403 && j.code === 'verification_required') {
    if (ME && j.verification) {
      ME.verification = j.verification;
      ME.verified = !!j.verification.verified;
      applyVerificationUi();
    }
    page('live', true);
    throw Error(j.error || 'Verifikasi akun diperlukan.');
  }
  if (r.status === 401 && !allow401) {
    if (!api.busy) {
      api.busy = true;
      try {
        const c = await fetch('/api/me', { credentials: 'same-origin' });
        if (c.ok) {
          const m = await c.json();
          if (m.user) { api.busy = false; return api(path, body, allow401); }
        }
      } catch (e) {}
      api.busy = false;
    }
    showHome('Sesi berakhir. Silakan login kembali.');
    throw Error('Session expired. Please log in again.');
  }
  if (!r.ok && !(allow401 && r.status === 401)) throw Error(j.error || ('Request failed (' + r.status + ')'));
  return j;
}

function showHome(msg) {
  const was = hasAuthenticatedSession;
  ME = null;
  hasAuthenticatedSession = false;
  $('#app').classList.add('hidden');
  $('#homepage').classList.remove('hidden');
  if (msg && was) toast(msg);
}

function ago(t) {
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  return s < 60 ? s + 's ago' : s < 3600 ? Math.floor(s / 60) + 'm ago' : Math.floor(s / 3600) + 'h ago';
}

function toast(t) {
  const x = $('#toast');
  x.textContent = t;
  x.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => x.classList.remove('show'), 2600);
}

function isVerified() {
  return !!(ME && ME.verification && ME.verification.verified);
}

function applyVerificationUi() {
  const v = (ME && ME.verification) || {};
  const verified = !!v.verified;
  const guide = v.guide || {};
  const live = $('#page-live');
  if (live) live.classList.toggle('verify-locked', !verified);
  const panel = $('#verifyPanel');
  if (panel) panel.classList.toggle('verified', verified);
  const badgeText = $('#verifyBadgeText');
  const badgeDot = $('#verifyDot');
  const title = $('#verifyTitle');
  const sub = $('#verifySub');
  const needsAuth = !verified && !!v.needsAuth;
  if (verified) {
    if (badgeText) badgeText.textContent = 'Terverifikasi';
    if (badgeDot) badgeDot.classList.add('on');
    if (title) title.textContent = 'Akun terverifikasi';
    if (sub) sub.textContent = 'Akses dashboard aktif. Kamu sudah join server dan memiliki role terverifikasi.';
  } else {
    if (badgeText) badgeText.textContent = needsAuth ? 'Perlu izin' : 'Belum terverifikasi';
    if (badgeDot) badgeDot.classList.remove('on');
    if (title) title.textContent = 'Verifikasi akun';
    if (sub) sub.textContent = 'Dashboard terkunci sampai kamu join server Discord, verifikasi di channel verifikasi, dan mendapatkan role terverifikasi.';
  }
  const guideEl = $('#verifyGuide');
  if (guideEl) guideEl.hidden = verified;
  if (guide.inviteUrl) { const a = $('#verifyJoin'); if (a) a.href = guide.inviteUrl; }
  if (guide.channelUrl) { const a = $('#verifyChannel'); if (a) a.href = guide.channelUrl; }
  if (guide.channelName) { const el = $('#verifyChannelName'); if (el) el.textContent = guide.channelName; }
  if (guide.roleName) { const el = $('#verifyRoleName'); if (el) el.textContent = guide.roleName; }
  const checkBtn = $('#verifyCheck');
  const relogin = $('#verifyRelogin');
  if (checkBtn) checkBtn.hidden = needsAuth;
  if (relogin) relogin.hidden = !needsAuth;
  const note = $('#verifyNote');
  if (note) {
    if (verified) note.textContent = '';
    else if (needsAuth) note.textContent = 'Sesi Discord kamu belum memberi izin untuk mengecek server. Tekan Hubungkan ulang Discord, setujui izinnya, lalu ikuti langkah verifikasi di atas.';
    else if (v.error) note.textContent = 'Pemeriksaan verifikasi gagal: ' + v.error + '. Coba tekan Cek verifikasi lagi.';
    else if (v.inGuild && !v.hasRole) note.textContent = 'Kamu sudah di server, tetapi role terverifikasi belum terdeteksi. Selesaikan verifikasi di channel verifikasi lalu tekan Cek verifikasi.';
    else note.textContent = 'Setelah join server, verifikasi di channel, dan mendapatkan role, tekan Cek verifikasi.';
  }
  const access = $('#accessState');
  if (access) access.textContent = verified ? 'Terverifikasi — akses aktif' : (needsAuth ? 'Perlu hubungkan ulang Discord' : 'Belum terverifikasi');
}

function page(name, force) {
  if (!force && ME && ME.user && name !== 'live' && !isVerified()) {
    toast('Verifikasi akun dulu di halaman Live.');
    name = 'live';
  }
  $$('[data-page]').forEach(b => b.classList.toggle('active', b.dataset.page === name));
  $$('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + name));
  const titles = { live: 'Live Overview', studio: 'Presence Studio', preset: 'Preset', automate: 'Automations' };
  $('#pageTitle').textContent = titles[name] || 'Live Overview';
  $('#crumb').textContent = 'CONTROL CENTER / ' + name.toUpperCase();
  if (name === 'preset' && isVerified()) renderPresets();
  if (name === 'automate' && isVerified()) renderAutoTemplates();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

$$('[data-page]').forEach(b => b.addEventListener('click', () => page(b.dataset.page)));
$$('[data-jump]').forEach(b => b.addEventListener('click', () => page(b.dataset.jump)));

function setSwitch(el, on) {
  el.classList.toggle('on', !!on);
  el.dataset.on = on ? '1' : '0';
  el.setAttribute('aria-pressed', on ? 'true' : 'false');
}
function switchVal(el) { return el.dataset.on === '1'; }

const TYPE_NAMES = { 0: 'Playing', 1: 'Streaming', 2: 'Listening to', 3: 'Watching', 5: 'Competing in' };
const ONLINE_STATUSES = ['online', 'idle', 'dnd', 'offline'];
const PRESENCE_MODES = ['mobile', 'desktop', 'console', 'vr'];
const STATUS_LABELS = { online: 'Online', idle: 'Idle', dnd: 'DND', offline: 'Offline' };
const MODE_LABELS = { mobile: 'On Mobile', desktop: 'Desktop', console: 'Console', vr: 'VR' };
const MODE_BY_DEVICE = {
  Desktop: 'desktop', PC: 'desktop',
  Android: 'mobile', Samsung: 'mobile', iOS: 'mobile',
  Xbox: 'console', 'PlayStation 5': 'console', 'PlayStation 4': 'console',
  'Meta Quest': 'vr', VR: 'vr'
};
const normalizeStatus = v => (ONLINE_STATUSES.includes(v) ? v : 'online');
const normalizeMode = v => (PRESENCE_MODES.includes(v) ? v : 'desktop');
const modeFromDevice = device => MODE_BY_DEVICE[device] || 'desktop';
const currentStatus = () => normalizeStatus(CFG && CFG.status);
const statusControlled = () => !!(CFG && CFG.statusOn);
function rpcRunning() {
  return !!(ME && ME.active && CFG && CFG.presence);
}
function previewStatus(obj = CFG) {
  const src = obj && typeof obj === 'object' ? obj : CFG;
  if (src && src.statusOn) return normalizeStatus(src.status);
  return rpcRunning() ? 'online' : 'offline';
}
function effectiveMode(obj) {
  if (obj && typeof obj === 'object') {
    if (PRESENCE_MODES.includes(obj.mode)) return obj.mode;
    return modeFromDevice(obj.device || 'Desktop');
  }
  if (PRESENCE_MODES.includes(obj)) return obj;
  return modeFromDevice(typeof obj === 'string' ? obj : (CFG && CFG.device) || 'Desktop');
}

function syncPresenceControls(status = currentStatus(), mode = effectiveMode(CFG), statusOn = statusControlled()) {
  const s = normalizeStatus(status);
  const m = normalizeMode(mode);
  $$('[data-online-status]').forEach(b => b.setAttribute('aria-pressed', b.dataset.onlineStatus === s ? 'true' : 'false'));
  $$('[data-presence-mode]').forEach(b => b.setAttribute('aria-pressed', b.dataset.presenceMode === m ? 'true' : 'false'));
  const sw = $('#statusToggle');
  if (sw) {
    setSwitch(sw, !!statusOn);
    sw.title = statusOn ? 'Matikan kontrol status online' : 'Aktifkan kontrol status online';
  }
}

function paintStatusCard(card, pill, stateEl, st) {
  if (card) card.dataset.status = st;
  if (pill) pill.dataset.status = st;
  if (stateEl) stateEl.textContent = STATUS_LABELS[st] || 'Offline';
}

function applyLiveStatusUi(statusOn, status = currentStatus(), rpcOn = rpcRunning()) {
  const st = statusOn ? normalizeStatus(status) : (rpcOn ? 'online' : 'offline');
  paintStatusCard($('#livePreviewCard'), $('#previewPill'), $('#previewState'), st);
  const headStatus = $('#statStatus');
  if (headStatus) headStatus.textContent = STATUS_LABELS[st] || 'Offline';
  const studioCard = $('#studioPreviewCard');
  if (studioCard) studioCard.dataset.status = st;
}

const TAG_SVG = d => '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="' + d + '"/></svg>';
const TAG_ICONS = {
  playstation: {
    label: 'PlayStation',
    svg: TAG_SVG('M8.984 2.596v17.547l3.915 1.261V6.688c0-.69.304-1.151.794-.991.636.18.76.814.76 1.505v5.875c2.441 1.193 4.362-.002 4.362-3.152 0-3.237-1.126-4.675-4.438-5.827-1.307-.448-3.728-1.186-5.39-1.502zm4.656 16.241l6.296-2.275c.715-.258.826-.625.246-.818-.586-.192-1.637-.139-2.357.123l-4.205 1.5V14.98l.24-.085s1.201-.42 2.913-.615c1.696-.18 3.785.03 5.437.661 1.848.601 2.04 1.472 1.576 2.072-.465.6-1.622 1.036-1.622 1.036l-8.544 3.107V18.86zM1.807 18.6c-1.9-.545-2.214-1.668-1.352-2.32.801-.586 2.16-1.052 2.16-1.052l5.615-2.013v2.313L4.205 17c-.705.271-.825.632-.239.826.586.195 1.637.15 2.343-.12L8.247 17v2.074c-.12.03-.256.044-.39.073-1.939.331-3.996.196-6.038-.479z')
  },
  xbox: {
    label: 'Xbox',
    svg: TAG_SVG('M4.102 21.033C6.211 22.881 8.977 24 12 24c3.026 0 5.789-1.119 7.902-2.967 1.877-1.912-4.316-8.709-7.902-11.417-3.582 2.708-9.779 9.505-7.898 11.417zm11.16-14.406c2.5 2.961 7.484 10.313 6.076 12.912C23.002 17.48 24 14.861 24 12.004c0-3.34-1.365-6.362-3.57-8.536 0 0-.027-.022-.082-.042-.063-.022-.152-.045-.281-.045-.592 0-1.985.434-4.805 3.246zM3.654 3.426c-.057.02-.082.041-.086.042C1.365 5.642 0 8.664 0 12.004c0 2.854.998 5.473 2.661 7.533-1.401-2.605 3.579-9.951 6.08-12.91-2.82-2.813-4.216-3.245-4.806-3.245-.131 0-.223.021-.281.046v-.002zM12 3.551S9.055 1.828 6.755 1.746c-.903-.033-1.454.295-1.521.339C7.379.646 9.659 0 11.984 0H12c2.334 0 4.605.646 6.766 2.085-.068-.046-.615-.372-1.52-.339C14.946 1.828 12 3.545 12 3.545v.006z')
  },
  quest: {
    label: 'Meta Quest',
    svg: TAG_SVG('M18.135 13.949c-.319.221-.675.355-1.057.416s-.761.049-1.142.049H8.063c-.382 0-.762.014-1.145-.049-.381-.063-.734-.195-1.057-.416-.643-.451-1.027-1.17-1.027-1.951 0-.796.387-1.515 1.029-1.95.314-.225.674-.359 1.049-.42s.75-.061 1.141-.061h7.875c.375 0 .765-.014 1.14.046s.735.194 1.051.405c.645.434 1.02 1.17 1.02 1.949 0 .78-.391 1.5-1.035 1.95l.031.032zm3.174-7.555c-.845-.678-1.812-1.146-2.865-1.398-.6-.146-1.203-.211-1.822-.23-.449-.015-.899-.01-1.364-.01H8.76c-.457 0-.915-.005-1.372.01-.618.021-1.222.083-1.825.23-1.051.254-2.025.723-2.865 1.4C.99 7.761 0 9.82 0 12c0 2.182.99 4.241 2.689 5.606.846.678 1.815 1.146 2.865 1.4.603.146 1.206.211 1.823.229.45.016.9.012 1.365.012h6.496c.449 0 .914.004 1.364-.012.615-.018 1.215-.082 1.814-.229 1.05-.256 2.011-.723 2.866-1.402C23.01 16.24 24 14.18 24 12c0-2.181-.99-4.241-2.691-5.606z')
  },
  roblox: {
    label: 'Roblox',
    svg: TAG_SVG('M18.926 23.998 0 18.892 5.075.002 24 5.108ZM15.348 10.09l-5.282-1.453-1.414 5.273 5.282 1.453z')
  },
  league: {
    label: 'League of Legends',
    svg: TAG_SVG('m1.912 0 1.212 2.474v19.053L1.912 24h14.73l1.337-4.682H8.33V0ZM12 1.516c-.913 0-1.798.112-2.648.312v1.74a9.738 9.738 0 0 1 2.648-.368c5.267 0 9.536 4.184 9.536 9.348a9.203 9.203 0 0 1-2.3 6.086l-.273.954-.602 2.112c2.952-1.993 4.89-5.335 4.89-9.122C23.25 6.468 18.213 1.516 12 1.516Zm0 2.673c-.924 0-1.814.148-2.648.414v13.713h8.817a8.246 8.246 0 0 0 2.36-5.768c0-4.617-3.818-8.359-8.529-8.359zM2.104 7.312A10.858 10.858 0 0 0 .75 12.576c0 1.906.492 3.7 1.355 5.266z')
  },
  android: {
    label: 'Android',
    svg: TAG_SVG('M18.4395 5.5586c-.675 1.1664-1.352 2.3318-2.0274 3.498-.0366-.0155-.0742-.0286-.1113-.043-1.8249-.6957-3.484-.8-4.42-.787-1.8551.0185-3.3544.4643-4.2597.8203-.084-.1494-1.7526-3.021-2.0215-3.4864a1.1451 1.1451 0 0 0-.1406-.1914c-.3312-.364-.9054-.4859-1.379-.203-.475.282-.7136.9361-.3886 1.5019 1.9466 3.3696-.0966-.2158 1.9473 3.3593.0172.031-.4946.2642-1.3926 1.0177C2.8987 12.176.452 14.772 0 18.9902h24c-.119-1.1108-.3686-2.099-.7461-3.0683-.7438-1.9118-1.8435-3.2928-2.7402-4.1836a12.1048 12.1048 0 0 0-2.1309-1.6875c.6594-1.122 1.312-2.2559 1.9649-3.3848.2077-.3615.1886-.7956-.0079-1.1191a1.1001 1.1001 0 0 0-.8515-.5332c-.5225-.0536-.9392.3128-1.0488.5449zm-.0391 8.461c.3944.5926.324 1.3306-.1563 1.6503-.4799.3197-1.188.0985-1.582-.4941-.3944-.5927-.324-1.3307.1563-1.6504.4727-.315 1.1812-.1086 1.582.4941zM7.207 13.5273c.4803.3197.5506 1.0577.1563 1.6504-.394.5926-1.1038.8138-1.584.4941-.48-.3197-.5503-1.0577-.1563-1.6504.4008-.6021 1.1087-.8106 1.584-.4941z')
  },
  ios: {
    label: 'iOS',
    svg: TAG_SVG('M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701')
  }
};
const CONSOLE_TAGS = {
  'PlayStation 5': 'playstation', 'PlayStation 4': 'playstation',
  Xbox: 'xbox', 'Meta Quest': 'quest', VR: 'quest'
};
const MOBILE_TAGS = { Android: 'android', Samsung: 'android', iOS: 'ios' };
const PROVIDER_TAGS = { roblox: 'roblox', 'league of legends': 'league' };

// Mirrors Discord's activity platform/provider detection, then falls back to game art.
function tagIconInfo(d) {
  if (Number(d?.activity) !== 0) return null;
  const device = String(d?.device || 'Desktop');
  const mode = effectiveMode({ mode: d?.mode, device });
  let fixed = null;
  if (CONSOLE_TAGS[device]) fixed = CONSOLE_TAGS[device];
  else if (device === 'Desktop' && mode === 'console') fixed = 'xbox';
  else if (device === 'Desktop' && mode === 'vr') fixed = 'quest';
  if (fixed) return { kind: 'platform', key: fixed, ...TAG_ICONS[fixed] };
  const title = String(d?.title || d?.game?.name || '').trim();
  // Discord only draws the provider icon for the exact spelling.
  const provider = ['Roblox', 'League of Legends'].includes(title) ? PROVIDER_TAGS[title.toLowerCase()] : null;
  if (provider) return { kind: 'provider', key: provider, ...TAG_ICONS[provider] };
  if (d?.game && d.game.name) {
    const src = artForGame(d.game);
    if (src) return { kind: 'game', key: 'game', label: d.game.name + ' icon', src };
  }
  if (mode === 'mobile') {
    const mobile = (MOBILE_TAGS[device] && device !== 'Samsung') ? MOBILE_TAGS[device] : 'android';
    return { kind: 'platform', key: mobile, ...TAG_ICONS[mobile] };
  }
  return null;
}

function previewTagMarkup(typeName, d) {
  const icon = tagIconInfo(d);
  const body = !icon ? '' : (icon.src ? '<img src="' + esc(icon.src) + '" alt="">' : icon.svg);
  const attrs = icon
    ? ' data-tag-kind="' + esc(icon.kind) + '" data-tag-icon="' + esc(icon.key) + '" title="' + esc(icon.label) + '"'
    : ' hidden';
  return '<span class="previewtag-icon"' + attrs + ' aria-hidden="true">' + body + '</span>'
    + '<span class="previewtag-text">' + esc(typeName) + '</span>';
}

function gameArtUrl(g, info) {
  const candidates = [
    info?.icon_url, g?.icon_url, info?.icon, g?.icon,
    info?.cover_url, g?.cover_url, info?.cover, g?.cover,
    info?.artwork_url, g?.artwork_url, info?.artwork, g?.artwork,
    info?.image_url, g?.image_url, info?.image, g?.image,
    info?.assets?.large_image, info?.assets?.largeImage,
    info?.application?.icon, info?.game?.icon,
    info?.data?.icon, info?.data?.image, info?.data?.cover,
    info?.logo_url, g?.logo_url, info?.logo, g?.logo
  ].filter(v => typeof v === 'string' && v.trim());
  let u = candidates[0] || '';
  if (u && !/^https?:|^data:image\//i.test(u)) {
    const id = g?.id || info?.id || info?.application?.id;
    if (/^[a-f0-9]{16,}$/i.test(u) && id) u = 'https://cdn.discordapp.com/app-icons/' + encodeURIComponent(id) + '/' + u + '.png?size=128';
    else u = '';
  }
  return u;
}

function fallbackArt(name) {
  const initials = String(name || 'GAME').split(/\s+/).slice(0, 2).map(x => x[0] || '').join('').toUpperCase().replace(/[&<>"']/g, '');
  return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160">' +
    '<rect width="160" height="160" rx="24" fill="#2b2d31"/>' +
    '<rect x="5" y="5" width="150" height="150" rx="21" fill="#3a3d44"/>' +
    '<text x="80" y="96" text-anchor="middle" font-family="Arial,sans-serif" font-size="48" font-weight="700" fill="#f2f3f5">' + initials + '</text></svg>'
  );
}

function artForGame(g) {
  return g?.icon || g?.art || gameArtUrl(g, g?.info) || fallbackArt(g?.name);
}

function isImageSrc(v) {
  const s = String(v || '').trim();
  if (/^https?:\/\//i.test(s)) return true;
  if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(s)) return true;
  return /^data:image\/svg\+xml(?:;charset=utf-8)?,[^<>"']+$/i.test(s);
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
}

function previewTiming(d) {
  const mode = d.timing || 'elapsed';
  if (mode === 'none') return { visible: false, text: '', label: '', percent: 0, showBar: false, kind: 'none' };
  const ago = Math.max(0, Math.min(10080, +d.tsAgo || 0));
  const len = Math.max(0, Math.min(10080, +d.tsLen || 0));
  if (mode === 'range' && len > 0) {
    const remain = Math.max(0, len - ago);
    const percent = Math.max(0, Math.min(100, (ago / len) * 100));
    const time = formatDuration(remain * 60000);
    return {
      visible: true,
      text: time,
      label: remain > 0 ? 'Sisa ' + time : 'Waktu habis',
      percent,
      showBar: true,
      kind: 'range'
    };
  }
  const time = formatDuration(ago * 60000);
  return { visible: true, text: time, label: 'Berjalan ' + time, percent: 100, showBar: false, kind: 'elapsed' };
}

function applyPreviewTiming(prefix, d) {
  const info = previewTiming(d);
  const listening = Number(d.activity) === 2;
  const timer = $('#' + prefix + 'Timer');
  if (timer) {
    timer.hidden = !(info.visible && !listening);
    const txt = $('#' + prefix + 'TimerText');
    if (txt) txt.textContent = info.text;
    if (info.visible) timer.setAttribute('aria-label', info.label || info.text);
  }
  const wrap = $('#' + prefix + 'TimeWrap');
  if (wrap) wrap.hidden = !(info.visible && listening);
  const txt = $('#' + prefix + 'Time');
  if (txt) txt.textContent = info.label || info.text;
  const track = $('#' + prefix + 'BarTrack');
  if (track) {
    track.hidden = !(info.visible && listening && info.showBar);
    track.setAttribute('aria-valuenow', String(Math.round(info.percent)));
  }
  const bar = $('#' + prefix + 'Bar');
  if (bar) bar.style.width = (info.visible && listening && info.showBar) ? info.percent.toFixed(1) + '%' : '0%';
}

const TIMER_ICON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21.58 16.09l-1.09-7.66C20.21 6.46 18.52 5 16.53 5H7.47C5.48 5 3.79 6.46 3.51 8.43l-1.09 7.66C2.2 17.63 3.39 19 4.94 19c.68 0 1.32-.27 1.8-.75L9 16h6l2.26 2.25c.48.48 1.12.75 1.8.75 1.55 0 2.74-1.37 2.52-2.91zM11 11H9v2H8v-2H6v-1h2V8h1v2h2v1zm4-1c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1zm2 3c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1z"/></svg>';

function cardArt(c) {
  const custom = isImageSrc(c && c.large) ? String(c.large).trim() : '';
  if (custom) return custom;
  const game = c && c.game && c.game.name ? c.game : null;
  return game ? artForGame(game) : '';
}

function cfgToForm() {
  const c = CFG;
  ['activity', 'device', 'name', 'details', 'state', 'link', 'large', 'small', 'pcur', 'pmax', 'b1l', 'b1u', 'b2l', 'b2u', 'timing', 'tsAgo', 'tsLen'].forEach(k => {
    if ($('#' + k)) $('#' + k).value = c[k] ?? ({ activity: 0, device: 'Desktop', timing: 'elapsed', tsAgo: 0, tsLen: 0 }[k] ?? '');
  });
  const device = $('#device')?.value || c.device || 'Desktop';
  CFG.mode = normalizeMode(c.mode || modeFromDevice(device));
  CFG.status = normalizeStatus(c.status);
  CFG.statusOn = !!c.statusOn;
  CFG.device = device;
  syncPresenceControls(CFG.status, CFG.mode, CFG.statusOn);
  GAME = c.game || null;
  if (GAME) GAME.icon = artForGame(GAME);
  $('#selectedGame').textContent = GAME ? 'Selected: ' + GAME.name : 'No game selected — custom activity will be used.';
  if (!formInitialized) $('#gameSearch').value = GAME ? GAME.name : '';
  setSwitch($('#rotSwitch'), !!c.rotOn);
  $('#rotSec').value = c.rotSec || 60;
  $('#sleepHours').value = c.sleepHours || 0;
  updatePreview();
}

function formData() {
  const o = {};
  ['activity', 'device', 'name', 'details', 'state', 'link', 'large', 'small', 'pcur', 'pmax', 'b1l', 'b1u', 'b2l', 'b2u', 'timing', 'tsAgo', 'tsLen'].forEach(k => o[k] = $('#' + k).value);
  o.activity = +o.activity;
  if (Number.isNaN(o.activity) || ![0, 1, 2, 3, 5].includes(o.activity)) o.activity = 0;
  o.tsAgo = Math.max(0, Math.min(10080, +o.tsAgo || 0));
  o.tsLen = Math.max(0, Math.min(10080, +o.tsLen || 0));
  o.mode = effectiveMode(CFG);
  o.status = currentStatus();
  o.game = GAME ? { id: GAME.id, name: GAME.name, icon: (typeof GAME.icon === 'string' && isImageSrc(GAME.icon)) ? GAME.icon : undefined } : null;
  return o;
}

function formDataSafe() {
  const device = $('#device')?.value || 'Desktop';
  return {
    game: GAME, activity: +($('#activity')?.value || 0), device, mode: effectiveMode(CFG),
    status: currentStatus(), statusOn: !!(CFG && CFG.statusOn),
    name: $('#name')?.value || '', details: $('#details')?.value || '', state: $('#state')?.value || '',
    large: $('#large')?.value || '', small: $('#small')?.value || '', b1l: $('#b1l')?.value || '', b1u: $('#b1u')?.value || '',
    b2l: $('#b2l')?.value || '', b2u: $('#b2u')?.value || '',
    timing: $('#timing')?.value || 'elapsed', tsAgo: $('#tsAgo')?.value || 0, tsLen: $('#tsLen')?.value || 0
  };
}

function updatePreview() {
  const d = formDataSafe();
  const hasGame = !!(d.game && d.game.name);
  const typed = d.name.trim();
  const game = hasGame
    ? (typed.toLowerCase() === d.game.name.toLowerCase() ? typed : d.game.name)
    : (typed || 'Custom activity');
  const hasActivity = hasGame || !!(d.name.trim() || d.details.trim() || d.state.trim() || d.large.trim() || d.small.trim());
  const details = d.details.trim();
  const state = d.state.trim();
  const typeName = TYPE_NAMES[Number(d.activity)] || 'Custom activity';

  ['livePreview', 'studioPreview'].forEach(id => { const el = $('#' + id); if (el) el.style.display = hasActivity ? 'block' : 'none'; });
  ['livePreviewEmpty', 'studioPreviewEmpty'].forEach(id => { const el = $('#' + id); if (el) el.style.display = hasActivity ? 'none' : 'block'; });
  ['pvGame', 'edGame'].forEach(id => { const el = $('#' + id); if (el) { el.textContent = game; el.title = game; } });
  ['pvDetails', 'edDetails'].forEach(id => {
    const el = $('#' + id);
    if (!el) return;
    el.textContent = details || (!state ? 'Your activity is ready' : '');
    el.hidden = !el.textContent;
  });
  ['pvState', 'edState'].forEach(id => {
    const el = $('#' + id);
    if (!el) return;
    el.textContent = state;
    el.hidden = !state;
  });
  ['pvType', 'edType'].forEach(id => {
    const el = $('#' + id);
    if (el) el.innerHTML = previewTagMarkup(typeName, { activity: d.activity, device: d.device, mode: d.mode, game: hasGame ? d.game : null, title: game });
  });
  ['pvArt', 'edArt'].forEach(id => {
    const im = $('#' + id);
    if (!im) return;
    const customArt = isImageSrc(d.large) ? d.large.trim() : '';
    const src = customArt || (hasGame ? artForGame(d.game) : '');
    im.style.display = src ? 'block' : 'none';
    if (src) { if (im.getAttribute('src') !== src) im.setAttribute('src', src); im.alt = game; }
    else im.removeAttribute('src');
    im.onerror = () => { im.style.display = 'none'; };
  });
  ['pvSmall', 'edSmall'].forEach(id => {
    const im = $('#' + id);
    if (!im) return;
    const src = isImageSrc(d.small) ? d.small.trim() : '';
    im.hidden = !src;
    if (src) { if (im.getAttribute('src') !== src) im.setAttribute('src', src); im.alt = state || details || game; }
    else im.removeAttribute('src');
    im.onerror = () => { im.hidden = true; };
  });
  ['pvButtons', 'edButtons'].forEach(id => {
    const el = $('#' + id);
    if (el) el.innerHTML = hasActivity
      ? [[d.b1l, d.b1u], [d.b2l, d.b2u]]
        .filter(x => x[0] && x[0].trim() && /^https?:\/\//i.test(x[1] || ''))
        .map(x => '<span>' + esc(x[0].trim()) + '</span>').join('')
      : '';
  });
  applyPreviewTiming('pv', d);
  applyPreviewTiming('ed', d);
  ['pvUser', 'edUser'].forEach(id => { const el = $('#' + id); if (el) el.textContent = ME?.user?.name || 'Discord User'; });
  applyLiveStatusUi(!!d.statusOn, d.status, rpcRunning());
  const stat = $('#statGame');
  if (stat) stat.textContent = hasActivity ? game : 'Nothing yet';
}

$$('#page-studio input, #page-studio select').forEach(el => el.addEventListener('input', updatePreview));
const deviceSelect = $('#device');
if (deviceSelect) deviceSelect.addEventListener('input', () => {
  CFG.device = deviceSelect.value;
  syncPresenceControls(normalizeStatus(CFG.status), CFG.mode, statusControlled());
  updatePreview();
});

let livePresenceBusy = false;
function setPresenceControlsDisabled(disabled) {
  $$('[data-online-status], [data-presence-mode]').forEach(b => { b.disabled = disabled; });
  const sw = $('#statusToggle');
  if (sw) sw.disabled = disabled;
}

async function applyLivePresence(patch) {
  if (livePresenceBusy) return;
  livePresenceBusy = true;
  const prev = {
    status: normalizeStatus(CFG.status),
    mode: effectiveMode(CFG),
    device: $('#device')?.value || CFG.device || 'Desktop',
    statusOn: statusControlled()
  };
  const nextStatus = normalizeStatus(patch.status ?? prev.status);
  const nextMode = normalizeMode(patch.mode ?? prev.mode);
  const nextDevice = patch.device || prev.device;
  const nextStatusOn = patch.statusOn !== undefined ? !!patch.statusOn : true;
  CFG = { ...CFG, status: nextStatus, mode: nextMode, device: nextDevice, statusOn: nextStatusOn };
  if ($('#device')) $('#device').value = nextDevice;
  syncPresenceControls(nextStatus, nextMode, nextStatusOn);
  updatePreview();
  setPresenceControlsDisabled(true);
  try {
    const j = await api('cfg', { status: nextStatus, mode: nextMode, device: nextDevice, statusOn: nextStatusOn });
    let message;
    const modeLabel = MODE_LABELS[nextMode] || nextMode;
    if (j.queued) message = nextStatusOn ? 'Perubahan status online & mode diantrikan ke worker' : 'Kontrol status online dimatikan (menunggu worker)';
    else if (nextStatusOn) message = 'Status ' + (STATUS_LABELS[nextStatus] || nextStatus) + ' · mode ' + modeLabel + ' diterapkan';
    else message = 'Kontrol status online dimatikan';
    toast(message);
    await refresh();
  } catch (e) {
    CFG = { ...CFG, status: prev.status, mode: prev.mode, device: prev.device, statusOn: prev.statusOn };
    if ($('#device')) $('#device').value = prev.device;
    syncPresenceControls(prev.status, prev.mode, prev.statusOn);
    updatePreview();
    toast(e.message || 'Gagal memperbarui status online');
  } finally {
    livePresenceBusy = false;
    setPresenceControlsDisabled(false);
  }
}

$$('[data-online-status]').forEach(btn => btn.addEventListener('click', () => {
  const status = normalizeStatus(btn.dataset.onlineStatus);
  if (status === normalizeStatus(CFG.status) && statusControlled()) return;
  applyLivePresence({ status, statusOn: true });
}));

$$('[data-presence-mode]').forEach(btn => btn.addEventListener('click', () => {
  const mode = normalizeMode(btn.dataset.presenceMode);
  const currentDevice = $('#device')?.value || CFG.device || 'Desktop';
  if (mode === effectiveMode(CFG) && statusControlled()) return;
  applyLivePresence({ mode, device: currentDevice, statusOn: true });
}));

const statusToggle = $('#statusToggle');
if (statusToggle) statusToggle.addEventListener('click', () => {
  if (livePresenceBusy) return;
  applyLivePresence({ statusOn: !statusControlled() });
});

async function saveCfg(extra = {}) {
  const data = { ...formData(), ...extra };
  const j = await api('cfg', data);
  CFG = { ...CFG, ...data };
  return j;
}

let gamesLoaded = false, gameInfoRequestedFor = '';

async function refresh() {
  try {
    const next = await api('me', undefined, true);
    if (!next.user && hasAuthenticatedSession && (refresh.lost = (refresh.lost || 0) + 1) < 3) { setTimeout(refresh, 1500); return; }
    refresh.lost = 0;
    if (!next.user) {
      if (hasAuthenticatedSession) toast('Sesi berakhir. Silakan login kembali.');
      ME = next;
      hasAuthenticatedSession = false;
      $('#app').classList.add('hidden');
      $('#homepage').classList.remove('hidden');
      return;
    }
    ME = next;
    hasAuthenticatedSession = true;
    $('#homepage').classList.add('hidden');
    $('#app').classList.remove('hidden');
    CFG = ME.cfg || {};
    $('#sideName').textContent = ME.user.name;
    $('#sideAvatar').src = ME.user.avatar || '';
    $('#menuSupport').href = ME.links?.support || '#';
    $('#menuSupport').style.display = ME.links?.support ? 'flex' : 'none';
    applyVerificationUi();
    if (!isVerified() && !$('#page-live').classList.contains('active')) page('live', true);
    $('#accountState').textContent = ME.user.name + ' · authenticated';
    const rpcOn = !!(ME.rpcActive ?? (ME.active && CFG.presence));
    const statusOn = !!CFG.statusOn;
    const statusLabel = STATUS_LABELS[normalizeStatus(CFG.status)] || 'Online';
    $('#headStatus').textContent = rpcOn ? 'RPC active' : (statusOn ? 'Status online active' : 'Connected');
    $('#headDot').classList.toggle('on', !!(ME.active && (rpcOn || statusOn)));
    const transportBits = [];
    if (ME.transport) transportBits.push(ME.transport + (ME.lastOk ? ' · updated ' + ago(ME.lastOk) : ''));
    if (rpcOn) transportBits.push('RPC activity on');
    if (statusOn) transportBits.push('status ' + statusLabel.toLowerCase());
    $('#statTransport').textContent = transportBits.length ? transportBits.join(' · ') : '—';
    $('#statCards').textContent = (CFG.cards || []).length;
    syncPresenceControls(normalizeStatus(CFG.status), effectiveMode(CFG), statusOn);
    $('#engineState').textContent = ME.active
      ? (ME.transport || 'Running') + (rpcOn ? ' · RPC' : '') + (statusOn ? ' · status' : '')
      : 'No active presence';
    $('#engineDot').classList.toggle('on', !!ME.active);
    setSwitch($('#presenceToggle'), rpcOn || pendingActivation);
    $('#presenceToggle').title = rpcOn ? 'Matikan RPC activity' : (pendingActivation ? 'Aktivasi RPC tertunda' : 'Aktifkan RPC activity');
    const modeLabelNow = MODE_LABELS[normalizeMode(effectiveMode(CFG))] || 'Desktop';
    if (rpcOn && statusOn) {
      $('#presenceMessage').textContent = 'RPC activity aktif dan status online ' + statusLabel + ' · mode ' + modeLabelNow + ' diterapkan. Keduanya tetap berjalan walau kamu menutup website ini.';
    } else if (rpcOn) {
      $('#presenceMessage').textContent = 'RPC activity aktif dengan status online bawaan. Kontrol status online terpisah dan sedang mati.';
    } else if (statusOn) {
      $('#presenceMessage').textContent = 'Status online ' + statusLabel + ' · mode ' + modeLabelNow + ' aktif tanpa RPC activity. RPC bisa dinyalakan terpisah kapan saja.';
    } else if (pendingActivation) {
      $('#presenceMessage').textContent = 'Aktivasi RPC menunggu. Pilih aktivitas lalu tekan Simpan & kirim.';
    } else {
      $('#presenceMessage').textContent = 'Status online dan RPC activity mati. Nyalakan salah satu switch untuk mulai.';
    }
    if (!formInitialized) { cfgToForm(); formInitialized = true; }
    if (isVerified() && !gamesLoaded) { gamesLoaded = true; loadGames(''); }
    updatePreview();
    if (isVerified() && GAME && gameInfoRequestedFor !== String(GAME.id)) {
      gameInfoRequestedFor = String(GAME.id);
      enrichGame(GAME).then(g => {
        if (GAME && String(GAME.id) === String(g.id)) { GAME.icon = artForGame(g); updatePreview(); }
      });
    }
    if (isVerified()) {
      renderPresets();
      renderAutoTemplates();
    }
    $('#footerLinks').innerHTML = [['Support', ME.links?.support], ['YouTube', ME.links?.youtube], ['GitHub', ME.links?.github]]
      .filter(x => x[1])
      .map(x => '<a style="margin-left:13px" href="' + esc(x[1]) + '" target="_blank">' + x[0] + ' ↗</a>')
      .join('');
  } catch (e) {
    toast(e.message);
  }
}

async function enrichGame(g) {
  try {
    const info = await api('gameinfo?id=' + encodeURIComponent(g.id) + '&name=' + encodeURIComponent(g.name));
    const oldName = String(g.name || '');
    g.info = info;
    if (info && typeof info.name === 'string' && info.name.trim()) g.name = info.name.trim();
    g.icon = gameArtUrl(g, info) || g.icon || '';
    g.art = g.icon || g.art || '';
    if (g.name !== oldName && GAME && String(GAME.id) === String(g.id)) {
      const selected = $('#selectedGame');
      if (selected) selected.textContent = 'Selected: ' + g.name;
      const search = $('#gameSearch');
      if (search && (!search.value.trim() || search.value.trim().toLowerCase() === oldName.toLowerCase())) search.value = g.name;
    }
  } catch {
    g.art = gameArtUrl(g, null) || g.art || g.icon || '';
  }
  return g;
}
