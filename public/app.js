const VERSION = 'v006 · 26/12/2026';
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
    <p class="desc">Ya entrás sin contraseña. Último paso para el almacenamiento infinito: conectá <b>tu</b> Telegram con tu número (gratis, 1 minuto).</p>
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
      (tg.connected ? '☁️ Guardado en <b>Telegram</b>' : '💾 Modo demo local<br><span style="font-size:11px">Conectá tu Telegram en Ajustes</span>');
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
      <button class="btn btn-fill" id="tg-setup">${tg.connected ? 'Cambiar cuenta de Telegram' : '🔌 Conectar mi Telegram'}</button>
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
  tgPhoneFlow(() => { renderSettings(); updateStorageBox(); showModal(`<h3>🎉 ¡Listo!</h3><p class="desc">Tus fotos nuevas ya se guardan en tu Telegram.</p><div class="row"><button class="btn btn-fill" id="tg-ok">Genial</button></div>`); $('#tg-ok').onclick = closeModal; });
}

/* TeleFotos - Frontend (PWA) */
/* ============ CONEXIÓN CON TELEGRAM (número de teléfono) ============ */
// Flujo: número -> código que llega a la app de Telegram -> contraseña 2FA (si la tenés).
// Las fotos se guardan en "Mensajes guardados" de TU cuenta. No hace falta crear bots ni tokens.
function tgPhoneFlow(onDone) {
  showModal(`
    <h3>✈️ Conectar con Telegram</h3>
    <p class="desc">Escribí tu número de Telegram. Te va a llegar un código <b>dentro de la app de Telegram</b>.</p>
    <label class="field-label">Número con código de país</label>
    <input id="tg-phone" type="tel" placeholder="+5493511234567" autocomplete="tel" style="width:100%">
    <p class="desc" id="tg-status"></p>
    <div class="row">
      <button class="btn btn-outline" id="tg-cancel">Cancelar</button>
      <button class="btn btn-fill" id="tg-send">Enviar código</button>
    </div>`);
  $('#tg-cancel').onclick = closeModal;
  let phone = '', lastCode = '';
  const status = (html, cls) => { $('#tg-status').innerHTML = cls ? `<span class="${cls}">${html}</span>` : html; };

  const askCode = () => {
    showModal(`
      <h3>✈️ Escribí el código</h3>
      <p class="desc">Te llegó un código de 5 dígitos en la app de Telegram (chat "Telegram").</p>
      <input id="tg-code" inputmode="numeric" maxlength="6" placeholder="12345" style="width:100%;font-size:22px;letter-spacing:6px;text-align:center">
      <p class="desc" id="tg-status"></p>
      <div class="row">
        <button class="btn btn-outline" id="tg-cancel">Cancelar</button>
        <button class="btn btn-fill" id="tg-verify">Confirmar</button>
      </div>`);
    $('#tg-cancel').onclick = closeModal;
    $('#tg-verify').onclick = () => verify($('#tg-code').value.trim());
    setTimeout(() => $('#tg-code') && $('#tg-code').focus(), 50);
  };

  const askPassword = () => {
    showModal(`
      <h3>🔐 Contraseña de dos pasos</h3>
      <p class="desc">Tu cuenta tiene verificación en dos pasos. Escribí la contraseña de Telegram.</p>
      <input id="tg-pass" type="password" style="width:100%">
      <p class="desc" id="tg-status"></p>
      <div class="row">
        <button class="btn btn-outline" id="tg-cancel">Cancelar</button>
        <button class="btn btn-fill" id="tg-verify">Confirmar</button>
      </div>`);
    $('#tg-cancel').onclick = closeModal;
    $('#tg-verify').onclick = () => verify(lastCode, $('#tg-pass').value);
  };

  const verify = async (code, password) => {
    const btn = $('#tg-verify'); if (btn) btn.disabled = true;
    if (code) lastCode = code;
    status('Conectando…');
    try {
      const r = await api('/api/tg/verify', { method: 'POST', body: JSON.stringify({ phone, code, password }) });
      if (r.need_password) { askPassword(); return; }
      closeModal();
      onDone(r);
    } catch (e) {
      if (btn) btn.disabled = false;
      status(esc(e.message), 'status-err');
    }
  };

  $('#tg-send').onclick = async () => {
    phone = $('#tg-phone').value.trim();
    const btn = $('#tg-send'); btn.disabled = true;
    status('Enviando código…');
    try {
      await api('/api/tg/send-code', { method: 'POST', body: JSON.stringify({ phone }) });
      askCode();
      // Al confirmar el código, el flujo usa la misma variable "phone" y el código del input.
      const oldVerify = $('#tg-verify');
      oldVerify.onclick = () => verify($('#tg-code').value.trim());
    } catch (e) {
      btn.disabled = false;
      status(esc(e.message), 'status-err');
    }
  };
}

function finishTelegramLogin(r) {
  // Login completo: si es la primera vez, entra directo a la app.
  if (r.token) { token = r.token; localStorage.setItem('tf_token', token); enterApp(r.user, { welcome: r.is_new }); }
}

$('#tg-login-btn').onclick = () => tgPhoneFlow(r => {
  if (r.token) finishTelegramLogin(r);
});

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
