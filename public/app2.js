const LOCAL_FALLBACK_GAMES = ['Roblox', 'Minecraft', 'VALORANT', 'Grand Theft Auto VI', 'Fortnite', 'Apex Legends', 'Counter-Strike 2', 'Cyberpunk 2077'].map((name, i) => ({
  id: 'local-' + i,
  name,
  icon_url: fallbackArt(name)
}));

async function loadGames(q = '') {
  const seq = ++gameSearchSeq;
  let games = [];
  try {
    const result = await api('games?q=' + encodeURIComponent(q));
    games = Array.isArray(result) ? result : (result.games || []);
  } catch (e) {
    const query = (q || '').toLowerCase();
    games = LOCAL_FALLBACK_GAMES.filter(g => g.name.toLowerCase().includes(query));
  }
  if (seq !== gameSearchSeq) return;
  $('#gameResults').innerHTML = games.map((g, i) => {
    const icon = g.icon_url || g.icon || g.art || fallbackArt(g.name);
    return '<button class="gamepick" type="button" data-game-index="' + i + '"><img src="' + esc(icon) + '" alt=""><span><b>' + esc(g.name) + '</b><small>Game profile</small></span></button>';
  }).join('') || '<div class="empty">No matching games found.</div>';
  $$('[data-game-index]').forEach(b => b.onclick = () => {
    GAME = games[+b.dataset.gameIndex];
    GAME.icon = gameArtUrl(GAME, null) || GAME.icon_url || GAME.icon || GAME.art || '';
    $('#selectedGame').textContent = 'Selected: ' + GAME.name;
    $('#gameSearch').value = GAME.name;
    $('#gameResults').innerHTML = '';
    updatePreview();
    gameInfoRequestedFor = String(GAME.id);
    enrichGame(GAME).then(g => {
      if (!GAME || String(GAME.id) !== String(g.id)) return;
      GAME = g;
      GAME.icon = artForGame(g);
      $('#selectedGame').textContent = 'Selected: ' + GAME.name;
      $('#gameSearch').value = GAME.name;
      updatePreview();
    });
  });
}

let searchTimer;
$('#gameSearch').addEventListener('input', e => {
  clearTimeout(searchTimer);
  const q = e.target.value;
  if (GAME && q.trim() !== GAME.name) {
    GAME = null;
    $('#selectedGame').textContent = 'Select a game from the results below.';
    updatePreview();
  }
  searchTimer = setTimeout(() => loadGames(q), 250);
});

$('#savePush').onclick = async () => {
  try {
    const j = await saveCfg({ presence: true });
    pendingActivation = !!j.queued;
    toast(j.queued ? 'RPC saved — worker akan push sebentar lagi' : (GAME?.id ? 'Game RPC started' : 'Custom RPC started'));
    await refresh();
  } catch (e) { toast(e.message); }
};

$('#saveOnly').onclick = async () => {
  try { await saveCfg(); toast('Settings saved'); } catch (e) { toast(e.message); }
};

$('#clearForm').onclick = () => {
  GAME = null;
  ['name', 'details', 'state', 'link', 'large', 'small', 'pcur', 'pmax', 'b1l', 'b1u', 'b2l', 'b2u'].forEach(k => $('#' + k).value = '');
  ['largeFile', 'smallFile'].forEach(id => { const f = $('#' + id); if (f) f.value = ''; });
  $('#selectedGame').textContent = 'No game selected — custom activity will be used.';
  $('#gameSearch').value = '';
  updatePreview();
};

$('#pushNow').onclick = async () => {
  try {
    const j = await api('push', {});
    toast(j.queued ? 'Update queued — worker akan push sebentar lagi' : 'Presence updated');
    refresh();
  } catch (e) { toast(e.message); }
};

$('#stopNow').onclick = async () => {
  try {
    const j = await api('cfg', { presence: false });
    pendingActivation = false;
    toast(j.confirmed === false ? 'Discord belum mengonfirmasi penghentian RPC. Coba refresh sebentar lagi.' : 'RPC activity dihentikan');
    await refresh();
  } catch (e) { toast(e.message); }
};

$('#presenceToggle').onclick = async () => {
  const rpcOn = !!(ME?.rpcActive ?? (ME?.active && CFG.presence));
  if (rpcOn) {
    try {
      const j = await api('cfg', { presence: false });
      pendingActivation = false;
      await refresh();
      toast(j.confirmed === false ? 'Discord belum mengonfirmasi penghentian RPC. Coba refresh sebentar lagi.' : 'RPC activity dimatikan');
    } catch (e) { toast(e.message); }
  } else if (pendingActivation) {
    pendingActivation = false;
    setSwitch($('#presenceToggle'), false);
    try { await api('cfg', { presence: false }); } catch (e) {}
    await refresh();
    toast('Aktivasi RPC dibatalkan');
  } else {
    const hasSavedActivity = !!(CFG.name || (CFG.game && CFG.game.name) || CFG.details || CFG.state);
    if (!hasSavedActivity) {
      pendingActivation = true;
      setSwitch($('#presenceToggle'), true);
      page('studio');
      toast('Atur aktivitasmu dulu, lalu tekan Simpan & kirim RPC untuk menyalakannya');
      return;
    }
    setSwitch($('#presenceToggle'), true);
    try {
      const j = await api('cfg', { presence: true });
      pendingActivation = !!j.queued;
      await refresh();
      toast(j.queued ? 'RPC activity diantrikan ke worker' : 'RPC activity dinyalakan');
    } catch (e) {
      await refresh();
      toast(e.message);
    }
  }
};

$('#goStudio').onclick = () => page('studio');
$('#rotSwitch').onclick = () => setSwitch($('#rotSwitch'), !switchVal($('#rotSwitch')));

$('#saveAuto').onclick = async () => {
  try {
    const rotOn = switchVal($('#rotSwitch'));
    const rotSec = +$('#rotSec').value || 60;
    const sleepHours = +$('#sleepHours').value || 0;
    await api('cfg', { rotOn, rotSec, sleepHours });
    CFG = { ...CFG, rotOn, rotSec, sleepHours };
    const autoCount = Array.isArray(CFG.autoCards) ? CFG.autoCards.length : 0;
    toast(rotOn && autoCount < 2
      ? 'Automation disimpan — tambah minimal 2 template automation agar rotasi berjalan'
      : 'Automation settings saved');
    refresh();
  } catch (e) { toast(e.message); }
};

$('#addPreset').onclick = async () => {
  try {
    await saveCfg();
    await api('cards', { action: 'add' });
    const search = $('#presetSearch');
    if (search) search.value = '';
    toast('Preset saved');
    await refresh();
  } catch (e) { toast(e.message); }
};

let presetRequestSeq = 0;
let presetSearchTimer;

const DOWNLOAD_ICON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M12 3v11m0 0l-4-4m4 4l4-4M5 19h14"/></svg>';
const TRASH_ICON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4 7h16M9 7V4h6v3m-8 0l1 13h8l1-13M10 11v6M14 11v6"/></svg>';

function presetPreviewMarkup(c) {
  c = c || {};
  const game = c.game && c.game.name ? c.game : null;
  const title = game ? normalizeGameName(game.name) : (c.name || 'Untitled presence');
  const details = c.details ? String(c.details) : '';
  const state = c.state ? String(c.state) : '';
  const detailsLine = details || (!state ? 'Your activity is ready' : '');
  const typeName = TYPE_NAMES[Number(c.activity || 0)] || 'Custom activity';
  const art = cardArt(c);
  const smallArt = isImageSrc(c.small) ? String(c.small).trim() : '';
  const buttons = [[c.b1l, c.b1u], [c.b2l, c.b2u]]
    .filter(x => x[0] && String(x[0]).trim() && /^https?:\/\//i.test(x[1] || ''));
  const timing = previewTiming(c);
  const listening = Number(c.activity || 0) === 2;
  const timerLine = !listening && timing.visible
    ? '<span class="previewtimer" aria-label="' + esc(timing.label || timing.text) + '">' + TIMER_ICON_SVG + '<span>' + esc(timing.text) + '</span></span>'
    : '';
  return '<div class="preview preset-preview">'
    + '<div class="previewtop"><div class="previewtag">' + previewTagMarkup(typeName, { activity: c.activity, device: c.device, game, title }) + '</div></div>'
    + '<div class="previewbody"><div class="art">'
    + (art ? '<img class="gameart" src="' + esc(art) + '" alt="' + esc(title) + '" loading="lazy">' : '')
    + (smallArt ? '<img class="smallart" src="' + esc(smallArt) + '" alt="" loading="lazy">' : '')
    + '</div>'
    + '<div class="txt"><strong>' + esc(title) + '</strong>'
    + (detailsLine ? '<p>' + esc(detailsLine) + '</p>' : '')
    + (state ? '<p>' + esc(state) + '</p>' : '')
    + timerLine
    + '</div></div>'
    + (listening && timing.visible
      ? '<div class="previewtime"><div class="previewtimerow"><span>' + esc(timing.label || timing.text) + '</span></div>'
        + (timing.showBar ? '<div class="previewbar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Math.round(timing.percent) + '"><i style="width:' + timing.percent.toFixed(1) + '%"></i></div>' : '')
        + '</div>'
      : '')
    + (buttons.length ? '<div class="previewbuttons">' + buttons.map(x => '<span>' + esc(String(x[0]).trim()) + '</span>').join('') + '</div>' : '')
    + '</div>';
}

function presetActionsMarkup(item, idx) {
  return '<div class="preset-actions">'
    + '<button class="preset-use-btn" type="button" data-preset-use="' + idx + '" aria-label="Pakai preset">' + DOWNLOAD_ICON_SVG + '<span>Pakai</span></button>'
    + (item.mine
      ? '<button class="preset-trash-btn" type="button" data-preset-del="' + idx + '" aria-label="Hapus preset" title="Hapus preset">' + TRASH_ICON_SVG + '</button>'
      : '')
    + '</div>';
}

function presetCardMarkup(item, idx) {
  const c = item.card || {};
  const creatorName = item.creator?.name || 'Discord User';
  const avatar = item.creator?.avatar && /^https?:\/\//i.test(item.creator.avatar)
    ? '<img class="preset-avatar" src="' + esc(item.creator.avatar) + '" alt="" loading="lazy">'
    : '<span class="preset-avatar preset-avatar-fallback" aria-hidden="true">' + esc(creatorName.slice(0, 1).toUpperCase() || '?') + '</span>';
  return '<article class="preset-card">'
    + '<div class="preset-meta">' + avatar
    + '<div class="preset-who"><b>' + esc(creatorName) + '</b><span>Kreator preset</span></div>'
    + presetActionsMarkup(item, idx)
    + '</div>'
    + presetPreviewMarkup(c)
    + '</article>';
}

function autoCardMarkup(card, idx) {
  const c = card || {};
  const game = c.game && c.game.name ? c.game : null;
  const title = game ? normalizeGameName(game.name) : (c.name || 'Untitled presence');
  return '<article class="preset-card auto-card">'
    + '<div class="preset-meta">'
    + '<span class="preset-avatar preset-avatar-fallback auto-mark" aria-hidden="true">' + (idx + 1) + '</span>'
    + '<div class="preset-who"><b>' + esc(title) + '</b><span>Template automation</span></div>'
    + '<div class="preset-actions">'
    + '<button class="preset-use-btn" type="button" data-auto-use="' + idx + '" aria-label="Pakai template">' + DOWNLOAD_ICON_SVG + '<span>Pakai</span></button>'
    + '<button class="preset-trash-btn" type="button" data-auto-del="' + idx + '" aria-label="Hapus template" title="Hapus template">' + TRASH_ICON_SVG + '</button>'
    + '</div></div>'
    + presetPreviewMarkup(c)
    + '</article>';
}

async function renderPresets() {
  const listEl = $('#presetList');
  if (!listEl) return;
  const q = ($('#presetSearch')?.value || '').trim();
  const seq = ++presetRequestSeq;
  let data;
  try {
    data = await api('presets' + (q ? '?q=' + encodeURIComponent(q) : ''));
  } catch (e) {
    if (seq === presetRequestSeq) listEl.innerHTML = '<div class="empty">Gagal memuat preset: ' + esc(e.message || 'Unknown error') + '</div>';
    return;
  }
  if (seq !== presetRequestSeq) return;
  const list = Array.isArray(data) ? data : (data.presets || []);
  const count = $('#presetCount');
  if (count) count.textContent = (data.total ?? list.length) + ' preset';
  if (!list.length) {
    listEl.innerHTML = '<div class="empty">' + (q
      ? 'Tidak ada preset yang cocok dengan pencarian.'
      : 'Belum ada preset. Bangun aktivitas di Studio lalu tekan Simpan & bagikan.') + '</div>';
    return;
  }
  listEl.innerHTML = list.map(presetCardMarkup).join('');

  $$('[data-preset-use]').forEach(b => b.onclick = async () => {
    const item = list[+b.dataset.presetUse];
    if (!item || b.disabled) return;
    b.disabled = true;
    try {
      if (item.mine) await api('cards', { action: 'use', i: item.index });
      else await api('cards', { action: 'useGlobal', ownerId: item.ownerId, i: item.index });
      toast('Preset loaded');
      formInitialized = false;
      await refresh();
      page('studio');
    } catch (e) { toast(e.message); b.disabled = false; }
  });
  $$('[data-preset-del]').forEach(b => b.onclick = async () => {
    const item = list[+b.dataset.presetDel];
    if (!item || b.disabled) return;
    if (!confirm('Hapus preset ini dari daftarmu?')) return;
    b.disabled = true;
    try {
      await api('cards', { action: 'del', i: item.index });
      toast('Preset removed');
      await refresh();
    } catch (e) { toast(e.message); b.disabled = false; }
  });
}

function renderAutoTemplates() {
  const listEl = $('#autoList');
  if (!listEl) return;
  const cards = Array.isArray(CFG?.autoCards) ? CFG.autoCards : [];
  if (!cards.length) {
    listEl.innerHTML = '<div class="empty">Belum ada template automation. Atur aktivitas di Studio, lalu tekan Tambah setelan ini.</div>';
    return;
  }
  listEl.innerHTML = cards.map(autoCardMarkup).join('');
  $$('[data-auto-use]').forEach(b => b.onclick = async () => {
    const i = +b.dataset.autoUse;
    if (!Number.isInteger(i) || b.disabled) return;
    b.disabled = true;
    try {
      await api('auto', { action: 'use', i });
      toast('Template automation dimuat');
      formInitialized = false;
      await refresh();
      page('studio');
    } catch (e) { toast(e.message); b.disabled = false; }
  });
  $$('[data-auto-del]').forEach(b => b.onclick = async () => {
    const i = +b.dataset.autoDel;
    if (!Number.isInteger(i) || b.disabled) return;
    if (!confirm('Hapus template automation ini?')) return;
    b.disabled = true;
    try {
      await api('auto', { action: 'del', i });
      toast('Template automation dihapus');
      await refresh();
    } catch (e) { toast(e.message); b.disabled = false; }
  });
}

const addAutoTemplateBtn = $('#addAutoTemplate');
if (addAutoTemplateBtn) addAutoTemplateBtn.onclick = async () => {
  try {
    await saveCfg();
    await api('auto', { action: 'add' });
    toast('Template automation ditambahkan');
    await refresh();
  } catch (e) { toast(e.message); }
};

const presetSearchInput = $('#presetSearch');
if (presetSearchInput) presetSearchInput.addEventListener('input', () => {
  clearTimeout(presetSearchTimer);
  presetSearchTimer = setTimeout(renderPresets, 220);
});

const MEDIA_DATAURL_LIMIT = 840000;

function readFileDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('Gagal membaca file gambar'));
    r.readAsDataURL(file);
  });
}

function resizeImageFile(file, maxDim, quality) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const sw = img.naturalWidth || img.width || 1;
        const sh = img.naturalHeight || img.height || 1;
        const scale = Math.min(1, maxDim / Math.max(sw, sh));
        const w = Math.max(1, Math.round(sw * scale));
        const h = Math.max(1, Math.round(sh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas tidak tersedia');
        ctx.drawImage(img, 0, 0, w, h);
        let data = canvas.toDataURL('image/webp', quality);
        if (!/^data:image\/webp/i.test(data)) data = canvas.toDataURL('image/jpeg', quality);
        resolve(data);
      } catch { reject(new Error('Gagal memproses gambar')); }
      finally { URL.revokeObjectURL(url); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('File gambar tidak valid')); };
    img.src = url;
  });
}

async function imageFileToDataUrl(file) {
  const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  if (!file || !allowed.includes(file.type)) throw new Error('Format gambar harus PNG, JPG, WEBP, atau GIF');
  if (file.size > 15 * 1024 * 1024) throw new Error('Ukuran gambar terlalu besar (maks. 15 MB)');
  if (file.size <= 450 * 1024) return readFileDataUrl(file);
  let last = '';
  for (const [maxDim, quality] of [[1200, 0.86], [900, 0.8], [700, 0.72], [520, 0.65]]) {
    last = await resizeImageFile(file, maxDim, quality);
    if (last.length <= MEDIA_DATAURL_LIMIT) return last;
  }
  throw new Error(last ? 'Gambar terlalu besar setelah dikompres' : 'Gagal memproses gambar');
}

async function uploadMediaKind(kind, file, btn) {
  const input = $('#' + kind);
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Mengunggah…';
  try {
    const dataUrl = await imageFileToDataUrl(file);
    if (dataUrl.length > MEDIA_DATAURL_LIMIT) throw new Error('Gambar terlalu besar setelah dikompres');
    const j = await api('media', { dataUrl });
    if (!j || !j.url) throw new Error('Upload gagal: URL gambar tidak diterima');
    if (input) input.value = j.url;
    updatePreview();
    toast(kind === 'large' ? 'Gambar besar berhasil diupload' : 'Gambar kecil berhasil diupload');
  } catch (e) {
    toast(e.message || 'Upload gagal');
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

function setupMediaUpload(kind) {
  const btn = $('#' + kind + 'UploadBtn');
  const file = $('#' + kind + 'File');
  if (!btn || !file) return;
  btn.onclick = () => file.click();
  file.onchange = async () => {
    const picked = file.files && file.files[0];
    if (!picked) return;
    await uploadMediaKind(kind, picked, btn);
    file.value = '';
  };
}
setupMediaUpload('large');
setupMediaUpload('small');

$('#stopAll').onclick = async () => {
  try {
    const j = await api('account', { action: 'stopall' });
    pendingActivation = false;
    toast(j.confirmed === false ? 'Discord belum mengonfirmasi penghentian total. Coba refresh sebentar lagi.' : 'Status online dan RPC activity dihentikan');
    refresh();
  } catch (e) { toast(e.message); }
};

$('#wipeData').onclick = async () => {
  if (!confirm('Delete your dashboard data and stop your presence? This cannot be undone.')) return;
  try { await api('account', { action: 'wipe' }); location.href = '/'; } catch (e) { toast(e.message); }
};

$('#userMenuToggle').onclick = () => {
  const m = $('#accountMenu');
  const open = !m.classList.contains('open');
  m.classList.toggle('open', open);
  $('#userMenuToggle').setAttribute('aria-expanded', open ? 'true' : 'false');
};
document.addEventListener('click', e => {
  if (!e.target.closest('.account-wrap')) {
    $('#accountMenu')?.classList.remove('open');
    $('#userMenuToggle')?.setAttribute('aria-expanded', 'false');
  }
});
$('#menuRefresh').onclick = () => { $('#accountMenu').classList.remove('open'); refresh(); };
$('#menuStudio').onclick = () => { $('#accountMenu').classList.remove('open'); page('studio'); };
$('#menuAutomation').onclick = () => { $('#accountMenu').classList.remove('open'); page('automate'); };
$('#refresh').onclick = () => refresh();

const verifyCheckBtn = $('#verifyCheck');
if (verifyCheckBtn) verifyCheckBtn.onclick = async () => {
  if (verifyCheckBtn.disabled) return;
  const oldText = verifyCheckBtn.textContent;
  verifyCheckBtn.disabled = true;
  verifyCheckBtn.textContent = 'Memeriksa…';
  try {
    const j = await api('verify', {});
    if (ME) {
      ME.verification = j.verification;
      ME.verified = !!j.verified;
      applyVerificationUi();
    }
    if (j.verified) {
      toast('Akun terverifikasi — akses dibuka');
      await refresh();
    } else if (j.verification?.needsAuth) {
      toast('Hubungkan ulang Discord untuk memberi izin verifikasi.');
    } else if (j.verification?.inGuild && !j.verification?.hasRole) {
      toast('Role terverifikasi belum terdeteksi. Selesaikan verifikasi di channel terlebih dahulu.');
      await refresh();
    } else {
      toast('Kamu belum terverifikasi. Join server dan verifikasi di channel terlebih dahulu.');
      await refresh();
    }
  } catch (e) {
    toast(e.message || 'Gagal memeriksa verifikasi');
  } finally {
    verifyCheckBtn.disabled = false;
    verifyCheckBtn.textContent = oldText;
  }
};

$('#exportCfg').onclick = async () => {
  try {
    const j = await api('export');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(j, null, 2)], { type: 'application/json' }));
    a.download = 'nevercry-studio-settings.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('Settings exported');
  } catch (e) { toast(e.message); }
};

$('#importCfg').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    await api('import', { cfg: j.cfg || j });
    formInitialized = false;
    toast('Settings imported');
    await refresh();
  } catch (err) { toast(err.message || 'That file is not valid'); }
  e.target.value = '';
};

$('#refreshArt').onclick = async () => {
  if (!GAME?.id) { toast('Game artwork refresh needs a selected game. Custom RPC does not.'); return; }
  try {
    const info = await api('gameinfo?id=' + encodeURIComponent(GAME.id) + '&name=' + encodeURIComponent(GAME.name) + '&refresh=1');
    GAME.info = info;
    if (info && typeof info.name === 'string' && info.name.trim()) GAME.name = info.name.trim();
    GAME.icon = gameArtUrl(GAME, info) || GAME.icon || '';
    GAME.art = GAME.icon;
    $('#selectedGame').textContent = 'Selected: ' + GAME.name;
    $('#gameSearch').value = GAME.name;
    updatePreview();
    toast('Game image refreshed. Press Save & Push RPC to apply');
  } catch (e) { toast(e.message); }
};

// Footer links + year on the homepage
(() => {
  const links = window.NEVERCRY_LINKS || {};
  const el = document.getElementById('devspace-social-links');
  if (el) {
    el.innerHTML = [['Discord', links.discord], ['YouTube', links.youtube], ['GitHub', links.github]]
      .filter(x => x[1])
      .map(x => '<a href="' + esc(x[1]) + '" target="_blank" rel="noopener">' + x[0] + '</a>')
      .join('') || '<a href="/login">Sign in with Discord</a>';
  }
  const y = document.getElementById('ds-year');
  if (y) y.textContent = new Date().getFullYear();
})();

// Show OAuth redirect errors and clean the URL
(() => {
  const err = new URLSearchParams(location.search).get('error');
  if (!err) return;
  const messages = {
    invalid_scope: 'Discord menolak scope yang diminta (invalid_scope). Aktifkan Discord Social SDK untuk aplikasi kamu di Developer Portal (sidebar "Discord Social SDK" → Getting Started → Submit), dan pastikan DISCORD_SCOPES (jika diisi) menyertakan guilds.members.read, lalu coba login lagi.',
    not_configured: 'DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET belum diisi dengan benar di .env.',
    invalid_state: 'Sesi login kedaluwarsa. Silakan klik Login with Discord lagi.',
    login_failed: 'Login gagal saat menukar kode OAuth. Cek log server untuk detailnya.',
    access_denied: 'Kamu membatalkan izin aplikasi.'
  };
  toast(messages[err] || ('Login error: ' + err));
  history.replaceState(null, '', '/');
})();

refresh();
setInterval(refresh, 15000);
