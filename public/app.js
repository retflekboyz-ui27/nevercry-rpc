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
  const initials = String(name || 'GAME').split(/\s+/).slice(0, 2).map(x => x[0] || '').join('').toUpperCase();
  return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160">' +
    '<defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#9b7bff"/><stop offset="1" stop-color="#21172f"/></linearGradient></defs>' +
    '<rect width="160" height="160" rx="24" fill="#11131b"/>' +
    '<rect x="5" y="5" width="150" height="150" rx="21" fill="url(#g)" opacity=".72"/>' +
    '<text x="80" y="96" text-anchor="middle" font-family="Arial,sans-serif" font-size="48" font-weight="700" fill="white">' + initials.replace(/[&<>]/g, '') + '</text></svg>'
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
  o.game = GAME ? { id: GAME.id, name: GAME.name, icon: (typeof GAME.icon === 'string' && isImageSrc(GAME.icon)) ? GAME.icon : undefined } : null;
  return o;
}

function formDataSafe() {
  return {
    game: GAME, activity: +($('#activity')?.value || 0), name: $('#name')?.value || '', details: $('#details')?.value || '', state: $('#state')?.value || '',
    large: $('#large')?.value || '', small: $('#small')?.value || '', b1l: $('#b1l')?.value || '', b1u: $('#b1u')?.value || '',
    b2l: $('#b2l')?.value || '', b2u: $('#b2u')?.value || '',
    timing: $('#timing')?.value || 'elapsed', tsAgo: $('#tsAgo')?.value || 0, tsLen: $('#tsLen')?.value || 0
  };
}

function updatePreview() {
  const d = formDataSafe();
  const hasGame = !!(d.game && d.game.name);
  const game = hasGame ? d.game.name : (d.name.trim() || 'Custom activity');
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
  ['pvType', 'edType'].forEach(id => { const el = $('#' + id); if (el) el.textContent = typeName; });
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
  const stat = $('#statGame');
  if (stat) stat.textContent = hasActivity ? game : 'Nothing yet';
}

$$('#page-studio input, #page-studio select').forEach(el => el.addEventListener('input', updatePreview));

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
    $('#headStatus').textContent = ME.active ? 'Presence active' : 'Connected';
    $('#headDot').classList.toggle('on', !!ME.active);
    $('#statStatus').textContent = ME.active ? 'Live' : 'Offline';
    $('#statGame').textContent = CFG.game?.name || CFG.name || 'Nothing yet';
    $('#statTransport').textContent = ME.transport ? ME.transport + (ME.lastOk ? ' · updated ' + ago(ME.lastOk) : '') : '—';
    $('#statCards').textContent = (CFG.cards || []).length;
    $('#previewState').textContent = ME.active ? 'Live' : 'Offline';
    $('#previewDot').classList.toggle('on', !!ME.active);
    $('#engineState').textContent = ME.active ? (ME.transport || 'Running') : 'No active presence';
    $('#engineDot').classList.toggle('on', !!ME.active);
    setSwitch($('#presenceToggle'), !!ME.active || pendingActivation);
    $('#presenceToggle').title = ME.active ? 'Turn RPC off' : (pendingActivation ? 'RPC setup pending' : 'Set up RPC');
    $('#presenceMessage').textContent = ME.active
      ? 'Your RPC is currently running on your Discord account. It stays active when you leave this website. Use the switch or Stop RPC to turn it off.'
      : (pendingActivation ? 'Setup is waiting. Choose your activity and press Save & Push RPC to activate it.'
        : 'No RPC is running. Turn the switch on to configure and publish a new activity.');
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
    g.info = info;
    g.art = gameArtUrl(g, info);
  } catch {
    g.art = gameArtUrl(g, null);
  }
  return g;
}
