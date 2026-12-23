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
    GAME.icon = GAME.icon_url || GAME.icon || GAME.art || '';
    $('#selectedGame').textContent = 'Selected: ' + GAME.name;
    $('#gameSearch').value = GAME.name;
    $('#gameResults').innerHTML = '';
    updatePreview();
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
    toast(j.confirmed === false ? 'Discord has not confirmed the stop yet. Please refresh in a moment.' : 'RPC stopped');
    await refresh();
  } catch (e) { toast(e.message); }
};

$('#presenceToggle').onclick = async () => {
  if (ME?.active) {
    try {
      const j = await api('cfg', { presence: false });
      pendingActivation = false;
      await refresh();
      toast(j.confirmed === false ? 'Discord has not confirmed the stop yet. Please refresh in a moment.' : 'RPC is now off');
    } catch (e) { toast(e.message); }
  } else if (pendingActivation) {
    pendingActivation = false;
    setSwitch($('#presenceToggle'), false);
    toast('RPC setup cancelled');
  } else {
    pendingActivation = true;
    setSwitch($('#presenceToggle'), true);
    page('studio');
    toast('Set your activity, then press Save & Push RPC to turn it on');
  }
};

$('#goStudio').onclick = () => page('studio');
$('#rotSwitch').onclick = () => setSwitch($('#rotSwitch'), !switchVal($('#rotSwitch')));

$('#saveAuto').onclick = async () => {
  try {
    await api('cfg', { rotOn: switchVal($('#rotSwitch')), rotSec: +$('#rotSec').value || 60, sleepHours: +$('#sleepHours').value || 0 });
    CFG = { ...CFG, rotOn: switchVal($('#rotSwitch')), rotSec: +$('#rotSec').value, sleepHours: +$('#sleepHours').value };
    toast('Automation settings saved');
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

function presetCardMarkup(item, idx) {
  const c = item.card || {};
  const game = c.game && c.game.name ? c.game : null;
  const title = game ? game.name : (c.name || 'Untitled presence');
  const detail = [c.details, c.state].filter(Boolean).join(' · ') || 'Tanpa detail';
  const typeName = TYPE_NAMES[Number(c.activity || 0)] || 'Custom activity';
  const art = cardArt(c);
  const buttons = [[c.b1l, c.b1u], [c.b2l, c.b2u]]
    .filter(x => x[0] && String(x[0]).trim() && /^https?:\/\//i.test(x[1] || ''));
  const timing = previewTiming(c);
  const creatorName = item.creator?.name || 'Discord User';
  const avatar = item.creator?.avatar && /^https?:\/\//i.test(item.creator.avatar)
    ? '<img class="preset-avatar" src="' + esc(item.creator.avatar) + '" alt="" loading="lazy">'
    : '<span class="preset-avatar preset-avatar-fallback" aria-hidden="true">' + esc(creatorName.slice(0, 1).toUpperCase() || '?') + '</span>';
  return '<article class="preset-card">'
    + '<div class="preset-meta">' + avatar
    + '<div class="preset-who"><b>' + esc(creatorName) + '</b><span>' + (item.mine ? 'Preset milikmu' : 'Kreator preset') + '</span></div>'
    + (item.mine ? '<span class="pill preset-owner">Milikmu</span>' : '')
    + '</div>'
    + '<div class="preview preset-preview">'
    + '<div class="previewtop"><div class="previewtag">' + esc(typeName + (game ? ' · Game' : ' · Custom')) + '</div></div>'
    + '<div class="previewbody"><div class="art">' + (art ? '<img class="gameart" src="' + esc(art) + '" alt="' + esc(title) + '" loading="lazy">' : '') + '</div>'
    + '<div class="txt"><strong>' + esc(title) + '</strong><p>' + esc(detail) + '</p></div></div>'
    + (timing.visible
      ? '<div class="previewtime"><div class="previewtimerow"><span>' + esc(timing.text) + '</span></div>'
        + (timing.showBar ? '<div class="previewbar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Math.round(timing.percent) + '"><i style="width:' + timing.percent.toFixed(1) + '%"></i></div>' : '')
        + '</div>'
      : '')
    + (buttons.length ? '<div class="previewbuttons">' + buttons.map(x => '<span>' + esc(String(x[0]).trim()) + '</span>').join('') + '</div>' : '')
    + '</div>'
    + '<div class="preset-actions">'
    + '<button class="btn small primary" type="button" data-preset-use="' + idx + '">Pakai</button>'
    + (item.mine
      ? '<button class="btn small danger" type="button" data-preset-del="' + idx + '">Hapus</button>'
      : '<button class="btn small" type="button" data-preset-copy="' + idx + '">＋ Simpan</button>')
    + '</div></article>';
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
      : 'Belum ada preset. Bangun aktivitas di Studio lalu tekan Simpan saat ini.') + '</div>';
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
  $$('[data-preset-copy]').forEach(b => b.onclick = async () => {
    const item = list[+b.dataset.presetCopy];
    if (!item || b.disabled) return;
    b.disabled = true;
    try {
      await api('cards', { action: 'copy', ownerId: item.ownerId, i: item.index });
      toast('Preset disimpan ke daftarmu');
      await refresh();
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

const presetSearchInput = $('#presetSearch');
if (presetSearchInput) presetSearchInput.addEventListener('input', () => {
  clearTimeout(presetSearchTimer);
  presetSearchTimer = setTimeout(renderPresets, 220);
});

$('#stopAll').onclick = async () => {
  try {
    const j = await api('account', { action: 'stopall' });
    toast(j.confirmed === false ? 'Discord has not confirmed the stop yet. Please refresh in a moment.' : 'All activity stopped');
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
    GAME.icon = gameArtUrl(GAME, info) || GAME.icon;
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
    invalid_scope: 'Discord menolak scope yang diminta (invalid_scope). Aktifkan Discord Social SDK untuk aplikasi kamu di Developer Portal (sidebar "Discord Social SDK" → Getting Started → Submit), lalu coba login lagi.',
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
