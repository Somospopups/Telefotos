const VERSION = 'v004 · 26/12/2026';
/* TeleFotos - Frontend (PWA) */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
let token = localStorage.getItem('tf_token') || null;
let currentUser = null;
let currentView = 'home';
let currentPhotos = [];
let viewerIndex = 0;
let currentAlbumId = null;
let authMode = 'login';

const API = '';
/* ===== Configuración =====
   Usuario del bot de LOGIN (sin @). Se crea con @BotFather y se registra el
   dominio con /setdomain. El token va en la variable de entorno
   TELEGRAM_LOGIN_BOT_TOKEN del servidor. Vacío = mostrar guía de activación. */
const CONFIG = { telegramLoginBot: 'TeleFotosLoginBot' };
async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  if (!(opts.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const r = await fetch(API + path, { ...opts, headers });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Error de red');
  return data;
}
function fileUrl(photo) { return `/api/photos/${photo.id}/file`; }
function fmtDate(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
function fmtSize(b) {
  if (!b) return '0 B';
  const u = ['B','KB','MB','GB']; let i = 0;
  while (b >= 1024 && i < 3) { b /= 1024; i++; }
  return b.toFixed(1) + ' ' + u[i];
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

/* ============ AUTH ============ */
$('#auth-toggle').onclick = () => {
  authMode = authMode === 'login' ? 'register' : 'login';
  $('#auth-title').textContent = authMode === 'login' ? 'Iniciá sesión' : 'Creá tu cuenta';
  $('#auth-submit').textContent = authMode === 'login' ? 'Entrar' : 'Crear cuenta';
  $('#auth-toggle').textContent = authMode === 'login' ? '¿No tenés cuenta? Creá una' : '¿Ya tenés cuenta? Entrá';
  $('#name-field').classList.toggle('hidden', authMode === 'login');
};
$('#auth-submit').onclick = doAuth;
$('#auth-pass').addEventListener('keydown', e => { if (e.key === 'Enter') doAuth(); });
async function doAuth() {
  $('#auth-error').textContent = '';
  const email = $('#auth-email').value.trim(), password = $('#auth-pass').value, name = $('#auth-name').value.trim();
  try {
    const data = await api(authMode === 'login' ? '/api/auth/login' : '/api/auth/register', {
      method: 'POST', body: JSON.stringify({ email, password, name })
    });
    token = data.token; localStorage.setItem('tf_token', token);
    enterApp(data.user, { welcome: authMode === 'register' });
  } catch (e) { $('#auth-error').textContent = e.message; }
}
function enterApp(user, opts = {}) {
  currentUser = user;
  $('#auth-screen').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#avatar').textContent = (user.name || user.email || '?')[0].toUpperCase();
  loadView('home');
  updateStorageBox();
  if (opts.welcome) {
    api('/api/telegram/status').then(tg => { if (!tg.connected) showWelcomeModal(); }).catch(() => {});
  }
}
function showWelcomeModal() {
  showModal(`
    <h3>🎉 ¡Bienvenido a TeleFotos!</h3>
    <p class="desc">Ya entrás sin contraseña. Último paso para el almacenamiento infinito: conectá <b>tu</b> bot de Telegram (gratis, 2 minutos).</p>
    <div class="row"><button class="btn btn-outline" id="w-later">Después</button><button class="btn btn-fill" id="w-connect">🔌 Conectar mi bot</button></div>
  `);
  $('#w-later').onclick = closeModal;
  $('#w-connect').onclick = () => { closeModal(); openTelegramWizard(); };
}
$('#logout-btn').onclick = () => { localStorage.removeItem('tf_token'); location.reload(); };
$('#avatar').onclick = () => loadView('settings');

async function updateStorageBox() {
  try {
    const [stats, tg] = await Promise.all([api('/api/stats'), api('/api/telegram/status')]);
    $('#storage-box').innerHTML = `<b>${stats.total_photos} fotos</b> · ${fmtSize(stats.total_bytes)}<br>` +
      (tg.connected ? '☁️ Guardado en <b>Telegram</b>' : '💾 Modo demo local<br><span style="font-size:11px">Conectá tu bot en Ajustes</span>');
  } catch { /* noop */ }
}

/* ============ NAVEGACIÓN ============ */
$$('.nav-item[data-view], #mobile-nav button').forEach(b => b.onclick = () => loadView(b.dataset.view));
function loadView(view) {
  currentView = view;
  $$('.nav-item[data-view], #mobile-nav button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'home') renderTimeline({});
  else if (view === 'favorites') renderTimeline({ favorite: '1' }, '⭐ Favoritos', 'Todavía no marcaste favoritos. Tocá ☆ en una foto para agregarla acá.');
  else if (view === 'trash') renderTimeline({ trashed: '1' }, '🗑️ Papelera', 'La papelera está vacía. Las fotos eliminadas se guardan acá antes de borrarse para siempre.');
  else if (view === 'albums') renderAlbums();
  else if (view === 'places') renderPlaces();
  else if (view === 'settings') renderSettings();
}
$('#search-input').addEventListener('input', e => {
  const q = e.target.value.trim();
  if (currentView === 'home') renderTimeline(q ? { search: q } : {});
});

/* ============ TIMELINE ============ */
async function renderTimeline(params, title, emptyMsg) {
  const c = $('#content');
  c.innerHTML = '<div class="empty"><div class="big">⏳</div>Cargando…</div>';
  try {
    const qs = new URLSearchParams(params).toString();
    const { photos } = await api('/api/photos' + (qs ? '?' + qs : ''));
    currentPhotos = photos;
    if (!photos.length) {
      c.innerHTML = `<div class="empty"><div class="big">🖼️</div><h3>${title || 'Sin fotos todavía'}</h3><p>${emptyMsg || 'Subí tu primera foto con el botón "Subir" o arrastrándola a la ventana.'}</p></div>`;
      return;
    }
    const groups = {};
    for (const p of photos) {
      const day = (p.taken_at || p.uploaded_at).slice(0, 10);
      (groups[day] = groups[day] || []).push(p);
    }
    c.innerHTML = Object.entries(groups).sort((a, b) => b[0].localeCompare(a[0])).map(([day, list]) => `
      <div class="day-group">
        <div class="day-title">${esc(fmtDate(day + 'T12:00:00'))} <span>${list.length} ${list.length === 1 ? 'elemento' : 'elementos'}</span></div>
        <div class="grid">${list.map(p => `
          <div class="thumb" data-id="${p.id}">
            ${p.file_type === 'video'
              ? `<video src="${fileUrl(p)}#t=0.1" muted preload="metadata"></video><div class="video-badge">▶ Video</div>`
              : `<img src="${fileUrl(p)}" loading="lazy" alt="${esc(p.filename)}">`}
            ${p.is_favorite ? '<div class="fav-badge">★</div>' : ''}
          </div>`).join('')}
        </div>
      </div>`).join('');
    $$('.thumb').forEach(t => t.onclick = () => openViewer(Number(t.dataset.id)));
  } catch (e) { c.innerHTML = `<div class="empty"><div class="big">⚠️</div>${esc(e.message)}</div>`; }
}

/* ============ ÁLBUMES ============ */
async function renderAlbums() {
  const c = $('#content');
  c.innerHTML = '<div class="empty"><div class="big">⏳</div>Cargando…</div>';
  const { albums } = await api('/api/albums');
  c.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px">
      <h2 style="font-weight:500">Álbumes</h2>
      <button class="btn btn-fill" style="flex:none" id="new-album">+ Nuevo álbum</button></div>
    <div class="albums-grid">${albums.map(a => `
      <div class="album-card" data-id="${a.id}">
        <div class="album-cover">${a.cover_id ? `<img src="/api/photos/${a.cover_id}/file" loading="lazy">` : '🗂️'}</div>
        <h4>${esc(a.name)}</h4><p>${a.photo_count} fotos</p>
      </div>`).join('') || '<p style="color:var(--text2)">Todavía no tenés álbumes.</p>'}</div>`;
  $('#new-album').onclick = async () => {
    const name = prompt('Nombre del álbum:');
    if (!name) return;
    await api('/api/albums', { method: 'POST', body: JSON.stringify({ name }) });
    renderAlbums();
  };
  $$('.album-card').forEach(el => el.onclick = () => renderTimeline({ album: el.dataset.id }, 'Álbum'));
}

/* ============ LUGARES ============ */
async function renderPlaces() {
  const c = $('#content');
  const { photos } = await api('/api/photos');
  const withGps = photos.filter(p => p.latitude != null);
  if (!withGps.length) {
    c.innerHTML = `<div class="empty"><div class="big">📍</div><h3>Sin lugares todavía</h3><p>Cuando subas fotos con GPS (la mayoría de los celulares lo activan), van a aparecer acá agrupadas por ubicación.</p></div>`;
    return;
  }
  const groups = {};
  for (const p of withGps) {
    const key = `${p.latitude.toFixed(1)}, ${p.longitude.toFixed(1)}`;
    (groups[key] = groups[key] || []).push(p);
  }
  c.innerHTML = `<h2 style="font-weight:500;margin-bottom:20px">📍 Lugares (${Object.keys(groups).length})</h2>` +
    Object.entries(groups).map(([key, list]) => `
      <div class="day-group"><div class="day-title">📍 ${esc(key)} <span>${list.length} fotos</span></div>
      <div class="grid">${list.map(p => `<div class="thumb" data-id="${p.id}"><img src="${fileUrl(p)}" loading="lazy"></div>`).join('')}</div></div>`).join('');
  currentPhotos = photos;
  $$('.thumb').forEach(t => t.onclick = () => openViewer(Number(t.dataset.id)));
}

/* ============ VISOR ============ */
function openViewer(id) {
  viewerIndex = Math.max(0, currentPhotos.findIndex(p => p.id === id));
  showViewer();
  $('#viewer').classList.remove('hidden');
}
function showViewer() {
  const p = currentPhotos[viewerIndex];
  if (!p) return;
  $('#viewer-title').textContent = p.filename;
  $('#viewer-media').innerHTML = p.file_type === 'video'
    ? `<video src="${fileUrl(p)}" controls autoplay></video>`
    : `<img src="${fileUrl(p)}" alt="${esc(p.filename)}">`;
  $('#viewer-fav').textContent = p.is_favorite ? '★' : '☆';
  $('#viewer-info').innerHTML = `
    <span>📅 ${esc(fmtDate(p.taken_at || p.uploaded_at))}</span>
    <span>💾 ${fmtSize(p.size)}</span>
    ${p.latitude != null ? `<span>📍 ${p.latitude.toFixed(4)}, ${p.longitude.toFixed(4)}</span>` : ''}
    ${p.albums?.length ? `<span>🗂️ ${p.albums.map(a => esc(a.name)).join(', ')}</span>` : ''}
    <span>${p.telegram_file_id ? '☁️ Telegram' : '💾 Local'}</span>`;
}
$('#viewer-close').onclick = () => $('#viewer').classList.add('hidden');
$('#nav-prev').onclick = () => { viewerIndex = (viewerIndex - 1 + currentPhotos.length) % currentPhotos.length; showViewer(); };
$('#nav-next').onclick = () => { viewerIndex = (viewerIndex + 1) % currentPhotos.length; showViewer(); };
document.addEventListener('keydown', e => {
  if ($('#viewer').classList.contains('hidden')) return;
  if (e.key === 'Escape') $('#viewer').classList.add('hidden');
  if (e.key === 'ArrowLeft') $('#nav-prev').click();
  if (e.key === 'ArrowRight') $('#nav-next').click();
});
$('#viewer-fav').onclick = async () => {
  const p = currentPhotos[viewerIndex];
  const r = await api(`/api/photos/${p.id}/favorite`, { method: 'PATCH' });
  p.is_favorite = r.is_favorite; showViewer();
};
$('#viewer-download').onclick = () => {
  const p = currentPhotos[viewerIndex];
  const a = document.createElement('a');
  a.href = fileUrl(p); a.download = p.filename; a.click();
};
$('#viewer-delete').onclick = async () => {
  const p = currentPhotos[viewerIndex];
  if (!confirm(p.is_trashed ? '¿Eliminar esta foto PARA SIEMPRE?' : '¿Mover a la papelera?')) return;
  await api(`/api/photos/${p.id}`, { method: 'DELETE' });
  $('#viewer').classList.add('hidden');
  loadView(currentView); updateStorageBox();
};
$('#viewer-share').onclick = async () => {
  const p = currentPhotos[viewerIndex];
  const r = await api(`/api/photos/${p.id}/share`, { method: 'POST' });
  prompt('Copiá este enlace para compartir la foto:', r.url);
};

/* ============ SUBIDA ============ */
$('#fab').onclick = () => $('#file-input').click();
$('#file-input').onchange = e => uploadFiles(e.target.files);
['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); $('#drop-overlay').classList.remove('hidden'); }));
['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); $('#drop-overlay').classList.add('hidden'); }));
document.addEventListener('drop', e => { if (e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files); });

async function uploadFiles(files) {
  const list = [...files].filter(f => f.type.startsWith('image/') || f.type.startsWith('video/'));
  if (!list.length) return;
  const box = $('#upload-progress');
  box.classList.remove('hidden');
  let ok = 0, fail = 0;
  for (let i = 0; i < list.length; i++) {
    box.textContent = `⬆️ Subiendo ${i + 1}/${list.length}: ${list[i].name}…`;
    const fd = new FormData();
    fd.append('file', list[i]);
    try { await api('/api/photos/upload', { method: 'POST', body: fd }); ok++; }
    catch (e) { fail++; console.error(e); }
  }
  box.textContent = `✅ ${ok} subidas · ${fail ? `❌ ${fail} fallos` : 'sin errores'}`;
  setTimeout(() => box.classList.add('hidden'), 3500);
  $('#file-input').value = '';
  loadView(currentView); updateStorageBox();
}

/* ============ CONFIGURACIÓN / TELEGRAM ============ */
async function renderSettings() {
  const c = $('#content');
  const tg = await api('/api/telegram/status');
  const stats = await api('/api/stats');
  c.innerHTML = `
  <h2 style="font-weight:500;margin-bottom:20px">⚙️ Configuración</h2>
  <div style="max-width:640px">
    <div style="border:1px solid var(--border);border-radius:16px;padding:24px;margin-bottom:20px">
      <h3 style="font-size:17px;margin-bottom:8px">☁️ Almacenamiento en Telegram</h3>
      <p style="font-size:14px;color:var(--text2);margin-bottom:14px;line-height:1.6">
        Estado actual: ${tg.connected ? '<span class="mode-badge mode-tg">Conectado a Telegram</span>' : '<span class="mode-badge mode-local">Modo demo local</span>'}
      </p>
      <p style="font-size:14px;color:var(--text2);margin-bottom:18px;line-height:1.6">
        ${tg.connected
          ? 'Tus fotos nuevas se guardan en tu Telegram. Las anteriores en modo local siguen disponibles.'
          : 'Estás probando sin bot: las fotos se guardan en el servidor. Conectá tu bot gratis (2 minutos) para tener almacenamiento infinito real.'}
      </p>
      <button class="btn btn-fill" id="tg-setup">${tg.connected ? 'Cambiar / Reconectar bot' : '🔌 Conectar mi bot de Telegram'}</button>
      ${tg.connected ? '<button class="btn btn-outline" id="tg-disconnect" style="margin-top:10px;width:100%">Desconectar</button>' : ''}
    </div>
    <div style="border:1px solid var(--border);border-radius:16px;padding:24px">
      <h3 style="font-size:17px;margin-bottom:12px">📊 Mi biblioteca</h3>
      <p style="font-size:14px;line-height:2;color:var(--text2)">
        Fotos: <b style="color:var(--text)">${stats.total_photos}</b> · Tamaño: <b style="color:var(--text)">${fmtSize(stats.total_bytes)}</b><br>
        Favoritos: <b style="color:var(--text)">${stats.favorites}</b> · Álbumes: <b style="color:var(--text)">${stats.albums}</b> · Lugares: <b style="color:var(--text)">${stats.places}</b>
      </p>
    </div>
  </div>`;
  $('#tg-setup').onclick = openTelegramWizard;
  const d = $('#tg-disconnect');
  if (d) d.onclick = async () => { if (confirm('¿Desconectar Telegram?')) { await api('/api/telegram/config', { method: 'DELETE' }); renderSettings(); updateStorageBox(); } };
}

function openTelegramWizard() {
  showModal(`
    <h3>🔌 Conectar tu bot de Telegram</h3>
    <p class="desc">Gratis y tarda 2 minutos. Tu bot es tu "disco duro" infinito: cada foto se guarda como mensaje en tu chat con el bot.</p>
    <div class="step"><span class="step-num">1</span><span>Abrí Telegram y escribile a <code>@BotFather</code></span></div>
    <div class="step"><span class="step-num">2</span><span>Enviá <code>/newbot</code>, elegí un nombre y un usuario que termine en <code>bot</code></span></div>
    <div class="step"><span class="step-num">3</span><span>BotFather te da un <b>token</b>. Pegalo acá abajo:</span></div>
    <div class="field"><label>Token del bot</label><input id="wiz-token" type="text" placeholder="123456:ABC-DEF..."></div>
    <div id="wiz-msg"></div>
    <div class="row"><button class="btn btn-outline" id="wiz-cancel">Cancelar</button><button class="btn btn-fill" id="wiz-validate">Validar token</button></div>
  `);
  $('#wiz-cancel').onclick = closeModal;
  $('#wiz-validate').onclick = async () => {
    const botToken = $('#wiz-token').value.trim();
    const msg = $('#wiz-msg');
    msg.innerHTML = '⏳ Validando…';
    try {
      const v = await api('/api/telegram/validate', { method: 'POST', body: JSON.stringify({ bot_token: botToken }) });
      msg.innerHTML = `<div class="status-ok">✅ Bot encontrado: @${esc(v.bot.username)}</div>
        <div class="step" style="margin-top:14px"><span class="step-num">4</span><span>Abrí tu bot en Telegram y mandale <code>/start</code></span></div>
        <div class="row"><button class="btn btn-fill" id="wiz-find">🔍 Detectar mi Chat ID</button></div>`;
      $('#wiz-find').onclick = async () => {
        msg.innerHTML += '<div style="margin-top:10px">⏳ Buscando…</div>';
        try {
          const f = await api('/api/telegram/find-chat', { method: 'POST', body: JSON.stringify({ bot_token: botToken }) });
          await api('/api/telegram/config', { method: 'PUT', body: JSON.stringify({ bot_token: botToken, chat_id: f.chat_id }) });
          msg.innerHTML = `<div class="status-ok">🎉 ¡Listo! Chat ID: ${esc(f.chat_id)}. Tus fotos ya se guardan en Telegram.</div>
            <div class="row"><button class="btn btn-fill" id="wiz-done">Empezar a usar TeleFotos</button></div>`;
          $('#wiz-done').onclick = () => { closeModal(); renderSettings(); updateStorageBox(); };
        } catch (e) { msg.innerHTML += `<div class="status-err">${esc(e.message)}</div>`; }
      };
    } catch (e) { msg.innerHTML = `<div class="status-err">${esc(e.message)}</div>`; }
  };
}

/* ============ LOGIN CON TELEGRAM ============ */
$('#tg-login-btn').onclick = () => CONFIG.telegramLoginBot ? openTelegramLoginModal() : openTelegramSetupModal();

let tgLoginTimer = null;
async function openTelegramLoginModal() {
  clearInterval(tgLoginTimer);
  showModal(`
    <h3>✈️ Entrar con Telegram</h3>
    <p class="desc">1. Tocá el botón de abajo.<br>2. En Telegram tocá <b>Iniciar</b>.<br>3. Volvé a TeleFotos: entrás solo.</p>
    <div id="tg-link-slot" style="display:flex;justify-content:center;padding:8px 0"></div>
    <p class="desc" id="tg-status">Preparando…</p>
    <div class="row"><button class="btn btn-outline" id="tg-cancel">Cancelar</button></div>
  `);
  $('#tg-cancel').onclick = () => { clearInterval(tgLoginTimer); closeModal(); };
  try {
    const s = await api('/api/auth/telegram/start', { method: 'POST' });
    $('#tg-link-slot').innerHTML = `<a href="${s.url}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 26px;border-radius:14px;background:#2AABEE;color:#fff;font-weight:600;text-decoration:none">✈️ Abrir Telegram</a>`;
    $('#tg-status').textContent = 'Esperando que toques Iniciar en Telegram…';
    const started = Date.now();
    tgLoginTimer = setInterval(async () => {
      if (Date.now() - started > 180000) {
        clearInterval(tgLoginTimer);
        $('#tg-status').textContent = 'Se venció el tiempo. Probá de nuevo.';
        return;
      }
      try {
        const r = await api('/api/auth/telegram/poll/' + s.nonce);
        if (r.status === 'ok') {
          clearInterval(tgLoginTimer);
          token = r.token; localStorage.setItem('tf_token', token);
          closeModal();
          enterApp(r.user, { welcome: r.is_new });
        }
      } catch (e) {
        clearInterval(tgLoginTimer);
        $('#tg-status').textContent = 'Error: ' + e.message;
      }
    }, 2000);
  } catch (e) {
    $('#tg-status').textContent = 'Error: ' + e.message;
  }
}

function openTelegramSetupModal() {
  showModal(`
    <h3>✈️ Activar "Continuar con Telegram"</h3>
    <p class="desc">Falta un paso único del administrador (2 minutos, una sola vez):</p>
    <div class="step"><span class="step-num">1</span><span>Creá un bot de login con <code>@BotFather</code> → <code>/newbot</code></span></div>
    <div class="step"><span class="step-num">2</span><span>En BotFather: <code>/setdomain</code> → elegí tu bot → escribí el dominio de la app</span></div>
    <div class="step"><span class="step-num">3</span><span>Poné el usuario del bot en <code>CONFIG.telegramLoginBot</code> (en <code>public/app.js</code>) y su token en la variable <code>TELEGRAM_LOGIN_BOT_TOKEN</code> del servidor</span></div>
    <p class="desc">Mientras tanto podés entrar con email y contraseña 👇</p>
    <div class="row"><button class="btn btn-fill" id="setup-ok">Entendido</button></div>
  `);
  $('#setup-ok').onclick = closeModal;
}

/* ============ MODAL ============ */
function showModal(html) { $('#modal-box').innerHTML = html; $('#modal-back').classList.remove('hidden'); }
function closeModal() { $('#modal-back').classList.add('hidden'); }
$('#modal-back').onclick = e => { if (e.target.id === 'modal-back') closeModal(); };

/* ============ INIT ============ */
(async () => {
  if (token) {
    try { const { user } = await api('/api/auth/me'); enterApp(user); return; }
    catch { token = null; localStorage.removeItem('tf_token'); }
  }
})();

/* ============ PWA ============ */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
