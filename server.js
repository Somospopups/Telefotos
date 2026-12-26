/**
 * TeleFotos - Réplica de Google Fotos con almacenamiento en Telegram
 * Backend: Express + libSQL (Turso o archivo local) + Telegram Bot API
 */
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Readable } = require('stream');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const { createClient } = require('@libsql/client');
const tg = require('./tgstore');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'telefotos-secret-cambiar-en-produccion';
const DATA_DIR = path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- Base de datos ----------
// Si existe TURSO_DATABASE_URL se usa Turso (nube, gratis). Si no, un archivo local.
const client = createClient({
  url: process.env.TURSO_DATABASE_URL || ('file:' + path.join(DATA_DIR, 'telefotos.db')),
  authToken: process.env.TURSO_AUTH_TOKEN || undefined,
});

function prep(args) {
  return args.map(v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
}
function rowsOf(rs) {
  return rs.rows.map(r => Object.fromEntries(rs.columns.map((c, i) => [c, r[i]])));
}
const db = {
  all: async (sql, ...args) => rowsOf(await client.execute({ sql, args: prep(args) })),
  get: async (sql, ...args) => rowsOf(await client.execute({ sql, args: prep(args) }))[0],
  run: async (sql, ...args) => {
    const rs = await client.execute({ sql, args: prep(args) });
    return { lastInsertRowid: Number(rs.lastInsertRowid || 0) };
  },
  exec: (sql) => client.executeMultiple(sql),
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT DEFAULT '',
  telegram_bot_token TEXT,
  telegram_chat_id TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  telegram_file_id TEXT,
  telegram_file_unique_id TEXT,
  file_type TEXT DEFAULT 'photo',
  mime TEXT DEFAULT '',
  filename TEXT DEFAULT '',
  size INTEGER DEFAULT 0,
  taken_at TEXT,
  uploaded_at TEXT DEFAULT (datetime('now')),
  latitude REAL,
  longitude REAL,
  is_favorite INTEGER DEFAULT 0,
  is_trashed INTEGER DEFAULT 0,
  trashed_at TEXT,
  local_path TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS albums (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS photo_albums (
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  PRIMARY KEY (photo_id, album_id)
);
CREATE TABLE IF NOT EXISTS shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  token TEXT UNIQUE NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
`;

async function initDb() {
  await db.exec(SCHEMA);
  // Migración: columnas para login con Telegram
  const cols = (await db.all('PRAGMA table_info(users)')).map(c => c.name);
  if (!cols.includes('telegram_id')) await db.exec('ALTER TABLE users ADD COLUMN telegram_id TEXT');
  if (!cols.includes('telegram_username')) await db.exec('ALTER TABLE users ADD COLUMN telegram_username TEXT');
  if (!cols.includes('telegram_session')) await db.exec('ALTER TABLE users ADD COLUMN telegram_session TEXT');
  await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_telegram_id ON users(telegram_id)');
}

// ---------- App ----------
const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 * 1024 } // 2 GB (límite de Telegram)
});

// ---------- Helpers ----------
function signToken(user) {
  return jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, { expiresIn: '30d' });
}
function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : req.query.token;
  if (!token) return res.status(401).json({ error: 'No autenticado' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Sesión inválida' });
  }
}
function getUser(id) {
  return db.get('SELECT id, email, name, telegram_id, telegram_username, telegram_bot_token, telegram_chat_id, created_at FROM users WHERE id = ?', id);
}
// Envuelve handlers async para que los errores lleguen como 500 en vez de colgar la petición
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => {
  console.error(e);
  if (!res.headersSent) res.status(500).json({ error: 'Error interno: ' + e.message });
});

async function tgApi(token, method, body, isForm = false) {
  const url = `https://api.telegram.org/bot${token}/${method}`;
  const opts = { method: 'POST' };
  if (isForm) opts.body = body;
  else { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body || {}); }
  const r = await fetch(url, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok) throw new Error(data.description || `Error de Telegram (${r.status})`);
  return data.result;
}
async function tgUploadPhoto(token, chatId, buffer, filename, mime) {
  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('photo', new Blob([buffer], { type: mime || 'image/jpeg' }), filename);
  return tgApi(token, 'sendPhoto', form, true);
}
async function tgUploadVideo(token, chatId, buffer, filename, mime) {
  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('video', new Blob([buffer], { type: mime || 'video/mp4' }), filename);
  return tgApi(token, 'sendVideo', form, true);
}
async function tgUploadDocument(token, chatId, buffer, filename, mime) {
  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('document', new Blob([buffer], { type: mime || 'application/octet-stream' }), filename);
  return tgApi(token, 'sendDocument', form, true);
}
async function tgDownloadUrl(token, fileId) {
  const info = await tgApi(token, 'getFile', { file_id: fileId });
  return `https://api.telegram.org/file/bot${token}/${info.file_path}`;
}

// ---------- Auth ----------
app.post('/api/auth/register', wrap(async (req, res) => {
  const { email, password, name } = req.body || {};
  if (!email || !password || password.length < 6)
    return res.status(400).json({ error: 'Email y contraseña (mín. 6 caracteres) requeridos' });
  const exists = await db.get('SELECT id FROM users WHERE email = ?', email.toLowerCase());
  if (exists) return res.status(400).json({ error: 'Ese email ya está registrado' });
  const hash = await bcrypt.hash(password, 10);
  const info = await db.run('INSERT INTO users (email, password_hash, name) VALUES (?, ?, ?)', email.toLowerCase(), hash, name || '');
  const user = await getUser(info.lastInsertRowid);
  res.json({ token: signToken(user), user });
}));
app.post('/api/auth/login', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  const user = await db.get('SELECT * FROM users WHERE email = ?', (email || '').toLowerCase());
  if (!user || !(await bcrypt.compare(password || '', user.password_hash)))
    return res.status(401).json({ error: 'Email o contraseña incorrectos' });
  const safe = await getUser(user.id);
  res.json({ token: signToken(safe), user: safe });
}));

// ---------- Login con Telegram (Login Widget) ----------
// Verifica la firma HMAC que manda Telegram y crea/loguea el usuario sin contraseña.
app.post('/api/auth/telegram', wrap(async (req, res) => {
  const { id, first_name, last_name, username, photo_url, auth_date, hash } = req.body || {};
  const LOGIN_BOT_TOKEN = process.env.TELEGRAM_LOGIN_BOT_TOKEN || '';
  if (!id || !hash || !auth_date) return res.status(400).json({ error: 'Datos de Telegram incompletos' });
  if (Math.floor(Date.now() / 1000) - Number(auth_date) > 86400)
    return res.status(401).json({ error: 'La sesión de Telegram venció, probá de nuevo' });
  if (!LOGIN_BOT_TOKEN) return res.status(503).json({ error: 'Login con Telegram no configurado en el servidor (falta TELEGRAM_LOGIN_BOT_TOKEN)' });
  {
    const params = { auth_date, first_name, id, last_name, photo_url, username };
    const check = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`).join('\n');
    const secret = crypto.createHash('sha256').update(LOGIN_BOT_TOKEN).digest();
    const expected = crypto.createHmac('sha256', secret).update(check).digest('hex');
    if (expected !== hash) return res.status(401).json({ error: 'Firma de Telegram inválida' });
  }
  let user = await db.get('SELECT * FROM users WHERE telegram_id = ?', String(id));
  let isNew = false;
  if (!user) {
    const name = [first_name, last_name].filter(Boolean).join(' ') || 'Usuario de Telegram';
    const info = await db.run('INSERT INTO users (email, password_hash, name, telegram_id, telegram_username) VALUES (?, ?, ?, ?, ?)',
      `tg_${id}@telegram.local`, '', name, String(id), username || null);
    user = await db.get('SELECT * FROM users WHERE id = ?', info.lastInsertRowid);
    isNew = true;
  }
  const safe = await getUser(user.id);
  res.json({ token: signToken(safe), user: safe, is_new: isNew });
}));
app.get('/api/auth/me', auth, wrap(async (req, res) => {
  res.json({ user: await getUser(req.user.id) });
}));

// ---------- Configuración de Telegram (auto-configurable desde el dispositivo) ----------
app.get('/api/telegram/status', auth, wrap(async (req, res) => {
  const u = await getUser(req.user.id);
  const s = await db.get('SELECT telegram_session FROM users WHERE id = ?', req.user.id);
  const mt = !!(s && s.telegram_session);
  res.json({
    connected: mt || !!(u.telegram_bot_token && u.telegram_chat_id),
    hasToken: !!u.telegram_bot_token,
    chatId: u.telegram_chat_id || null,
    mode: mt ? 'telegram' : ((u.telegram_bot_token && u.telegram_chat_id) ? 'telegram' : 'local-demo')
  });
}));
app.post('/api/telegram/validate', auth, async (req, res) => {
  const { bot_token } = req.body || {};
  if (!bot_token) return res.status(400).json({ error: 'Falta el token del bot' });
  try {
    const me = await tgApi(bot_token.trim(), 'getMe');
    res.json({ ok: true, bot: me });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post('/api/telegram/find-chat', auth, wrap(async (req, res) => {
  const { bot_token } = req.body || {};
  const token = (bot_token || (await getUser(req.user.id)).telegram_bot_token || '').trim();
  if (!token) return res.status(400).json({ error: 'Primero guardá el token del bot' });
  try {
    const updates = await tgApi(token, 'getUpdates');
    let chatId = null;
    for (const u of updates) {
      const msg = u.message || u.edited_message;
      if (msg && msg.chat) chatId = String(msg.chat.id);
    }
    if (!chatId) return res.status(400).json({ error: 'No encontramos mensajes. Escribile /start a tu bot en Telegram y probá de nuevo.' });
    res.json({ ok: true, chat_id: chatId });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}));
app.put('/api/telegram/config', auth, wrap(async (req, res) => {
  const { bot_token, chat_id } = req.body || {};
  if (!bot_token || !chat_id) return res.status(400).json({ error: 'Token y Chat ID requeridos' });
  await db.run('UPDATE users SET telegram_bot_token = ?, telegram_chat_id = ? WHERE id = ?', bot_token.trim(), String(chat_id).trim(), req.user.id);
  res.json({ ok: true });
}));
app.delete('/api/telegram/config', auth, wrap(async (req, res) => {
  await db.run('UPDATE users SET telegram_bot_token = NULL, telegram_chat_id = NULL WHERE id = ?', req.user.id);
  res.json({ ok: true });
}));

// ---------- Fotos ----------
app.post('/api/photos/upload', auth, upload.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No se envió ningún archivo' });
  const user = await getUser(req.user.id);
  const isVideo = req.file.mimetype.startsWith('video/');
  const isPhoto = req.file.mimetype.startsWith('image/');
  let takenAt = new Date().toISOString();
  let lat = null, lon = null;
  // EXIF: fecha original y GPS (para "Lugares")
  if (isPhoto) {
    try {
      const exifr = require('exifr');
      const exif = await exifr.parse(req.file.buffer, { gps: true, pick: ['DateTimeOriginal', 'CreateDate', 'GPSLatitude', 'GPSLongitude'] });
      if (exif) {
        if (exif.DateTimeOriginal) takenAt = new Date(exif.DateTimeOriginal).toISOString();
        else if (exif.CreateDate) takenAt = new Date(exif.CreateDate).toISOString();
        if (typeof exif.GPSLatitude === 'number') lat = exif.GPSLatitude;
        if (typeof exif.GPSLongitude === 'number') lon = exif.GPSLongitude;
      }
    } catch { /* sin EXIF, se usa fecha de subida */ }
  }
  let telegramFileId = null, telegramUnique = null, localPath = null;
  const sessRow = await db.get('SELECT telegram_session FROM users WHERE id = ?', req.user.id);
  const useMt = !!(sessRow && sessRow.telegram_session);
  const useTelegram = user.telegram_bot_token && user.telegram_chat_id;
  if (useMt) {
    try {
      telegramFileId = 'mt:' + await tg.upload(req.user.id, sessRow.telegram_session, req.file.buffer, req.file.originalname, req.file.mimetype);
    } catch (e) {
      return res.status(502).json({ error: 'No se pudo guardar en tu Telegram: ' + e.message });
    }
  } else if (useTelegram) {
    try {
      let result;
      if (isPhoto) result = await tgUploadPhoto(user.telegram_bot_token, user.telegram_chat_id, req.file.buffer, req.file.originalname, req.file.mimetype);
      else if (isVideo) result = await tgUploadVideo(user.telegram_bot_token, user.telegram_chat_id, req.file.buffer, req.file.originalname, req.file.mimetype);
      else result = await tgUploadDocument(user.telegram_bot_token, user.telegram_chat_id, req.file.buffer, req.file.originalname, req.file.mimetype);
      const fileObj = result.photo ? result.photo[result.photo.length - 1] : (result.video || result.document);
      telegramFileId = fileObj.file_id;
      telegramUnique = fileObj.file_unique_id;
    } catch (e) {
      return res.status(502).json({ error: 'Telegram rechazó el archivo: ' + e.message + ' (nota: la API de bots limita a 20 MB por archivo)' });
    }
  } else {
    // Modo demo local: se guarda en el servidor para poder probar sin bot
    const safeName = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${path.basename(req.file.originalname)}`;
    localPath = path.join(UPLOAD_DIR, safeName);
    fs.writeFileSync(localPath, req.file.buffer);
  }
  const info = await db.run(`INSERT INTO photos (user_id, telegram_file_id, telegram_file_unique_id, file_type, mime, filename, size, taken_at, latitude, longitude, local_path)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    req.user.id, telegramFileId, telegramUnique, isVideo ? 'video' : 'photo',
    req.file.mimetype, req.file.originalname, req.file.size, takenAt, lat, lon, localPath
  );
  const photo = await db.get('SELECT * FROM photos WHERE id = ?', info.lastInsertRowid);
  res.json({ photo });
}));

app.get('/api/photos', auth, wrap(async (req, res) => {
  const { trashed, favorite, album, search } = req.query;
  let sql = 'SELECT * FROM photos WHERE user_id = ?';
  const params = [req.user.id];
  if (trashed === '1') sql += ' AND is_trashed = 1';
  else sql += ' AND is_trashed = 0';
  if (favorite === '1') sql += ' AND is_favorite = 1';
  if (album) {
    sql += ' AND id IN (SELECT photo_id FROM photo_albums WHERE album_id = ?)';
    params.push(Number(album));
  }
  if (search) {
    sql += ' AND (filename LIKE ? OR date(taken_at) = ?)';
    params.push(`%${search}%`, search);
  }
  sql += ' ORDER BY taken_at DESC, id DESC';
  const photos = await db.all(sql, ...params);
  // adjuntar álbumes de cada foto
  const albumRows = await db.all('SELECT pa.photo_id, a.id AS album_id, a.name FROM photo_albums pa JOIN albums a ON a.id = pa.album_id WHERE pa.photo_id IN (SELECT id FROM photos WHERE user_id = ?)', req.user.id);
  const byPhoto = {};
  for (const r of albumRows) { (byPhoto[r.photo_id] = byPhoto[r.photo_id] || []).push({ id: r.album_id, name: r.name }); }
  res.json({ photos: photos.map(p => ({ ...p, albums: byPhoto[p.id] || [] })) });
}));

app.get('/api/photos/:id/file', auth, wrap(async (req, res) => {
  const photo = await db.get('SELECT * FROM photos WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  if (!photo) return res.status(404).json({ error: 'Foto no encontrada' });
  const user = await getUser(req.user.id);
  try {
    if (photo.telegram_file_id && photo.telegram_file_id.startsWith('mt:')) {
      const sess = (await db.get('SELECT telegram_session FROM users WHERE id = ?', req.user.id)).telegram_session;
      const buf = await tg.download(req.user.id, sess, photo.telegram_file_id.slice(3));
      res.setHeader('Content-Type', photo.mime || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(photo.filename)}"`);
      return res.send(buf);
    }
    if (photo.telegram_file_id && user.telegram_bot_token) {
      const url = await tgDownloadUrl(user.telegram_bot_token, photo.telegram_file_id);
      const r = await fetch(url);
      if (!r.ok) throw new Error('No se pudo descargar de Telegram');
      res.setHeader('Content-Type', photo.mime || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(photo.filename)}"`);
      if (r.headers.get('content-length')) res.setHeader('Content-Length', r.headers.get('content-length'));
      return Readable.fromWeb(r.body).pipe(res);
    }
    if (photo.local_path && fs.existsSync(photo.local_path)) {
      res.setHeader('Content-Type', photo.mime || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(photo.filename)}"`);
      return fs.createReadStream(photo.local_path).pipe(res);
    }
    return res.status(404).json({ error: 'Archivo no disponible' });
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
}));

app.patch('/api/photos/:id/favorite', auth, wrap(async (req, res) => {
  const photo = await db.get('SELECT * FROM photos WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  if (!photo) return res.status(404).json({ error: 'No encontrada' });
  await db.run('UPDATE photos SET is_favorite = ? WHERE id = ?', photo.is_favorite ? 0 : 1, photo.id);
  res.json({ ok: true, is_favorite: photo.is_favorite ? 0 : 1 });
}));
app.delete('/api/photos/:id', auth, wrap(async (req, res) => {
  const photo = await db.get('SELECT * FROM photos WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  if (!photo) return res.status(404).json({ error: 'No encontrada' });
  if (!photo.is_trashed) {
    await db.run("UPDATE photos SET is_trashed = 1, trashed_at = datetime('now') WHERE id = ?", photo.id);
    return res.json({ ok: true, trashed: true });
  }
  // Eliminación permanente (también en el Telegram de la persona)
  if (photo.telegram_file_id && photo.telegram_file_id.startsWith('mt:')) {
    try {
      const sess = (await db.get('SELECT telegram_session FROM users WHERE id = ?', req.user.id)).telegram_session;
      await tg.remove(req.user.id, sess, photo.telegram_file_id.slice(3));
    } catch (e) { console.error('borrar en Telegram:', e.message); }
  }
  if (photo.local_path && fs.existsSync(photo.local_path)) fs.unlinkSync(photo.local_path);
  await db.run('DELETE FROM photos WHERE id = ?', photo.id);
  res.json({ ok: true, deleted: true });
}));
app.post('/api/photos/:id/restore', auth, wrap(async (req, res) => {
  await db.run('UPDATE photos SET is_trashed = 0, trashed_at = NULL WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  res.json({ ok: true });
}));
app.post('/api/photos/:id/share', auth, wrap(async (req, res) => {
  const photo = await db.get('SELECT * FROM photos WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  if (!photo) return res.status(404).json({ error: 'No encontrada' });
  const token = crypto.randomBytes(16).toString('hex');
  await db.run('INSERT INTO shares (photo_id, token) VALUES (?, ?)', photo.id, token);
  res.json({ ok: true, url: `${req.protocol}://${req.get('host')}/share/${token}` });
}));
app.get('/api/share/:token', wrap(async (req, res) => {
  const share = await db.get('SELECT s.*, p.* FROM shares s JOIN photos p ON p.id = s.photo_id WHERE s.token = ?', req.params.token);
  if (!share) return res.status(404).json({ error: 'Enlace no válido' });
  const owner = await getUser(share.user_id);
  let fileUrl = null;
  try {
    if (share.telegram_file_id && !share.telegram_file_id.startsWith('mt:') && owner.telegram_bot_token) fileUrl = await tgDownloadUrl(owner.telegram_bot_token, share.telegram_file_id);
  } catch { /* fallback local */ }
  res.json({
    filename: share.filename, mime: share.mime, taken_at: share.taken_at,
    fileUrl: fileUrl || `/api/photos/${share.id}/file?token=${signToken(owner)}`
  });
}));

// ---------- Álbumes ----------
app.get('/api/albums', auth, wrap(async (req, res) => {
  const albums = await db.all(`SELECT a.*, COUNT(pa.photo_id) AS photo_count,
    (SELECT p.telegram_file_id FROM photos p JOIN photo_albums x ON x.photo_id = p.id WHERE x.album_id = a.id LIMIT 1) AS cover_tg,
    (SELECT p.id FROM photos p JOIN photo_albums x ON x.photo_id = p.id WHERE x.album_id = a.id LIMIT 1) AS cover_id
    FROM albums a LEFT JOIN photo_albums pa ON pa.album_id = a.id WHERE a.user_id = ? GROUP BY a.id ORDER BY a.created_at DESC`, req.user.id);
  res.json({ albums });
}));
app.post('/api/albums', auth, wrap(async (req, res) => {
  const { name } = req.body || {};
  if (!name) return res.status(400).json({ error: 'Nombre requerido' });
  const info = await db.run('INSERT INTO albums (user_id, name) VALUES (?, ?)', req.user.id, name);
  res.json({ album: await db.get('SELECT * FROM albums WHERE id = ?', info.lastInsertRowid) });
}));
app.delete('/api/albums/:id', auth, wrap(async (req, res) => {
  await db.run('DELETE FROM albums WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  res.json({ ok: true });
}));
app.post('/api/albums/:id/photos', auth, wrap(async (req, res) => {
  const { photo_ids } = req.body || {};
  const album = await db.get('SELECT * FROM albums WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  if (!album) return res.status(404).json({ error: 'Álbum no encontrado' });
  for (const pid of photo_ids || []) {
    const p = await db.get('SELECT id FROM photos WHERE id = ? AND user_id = ?', pid, req.user.id);
    if (p) await db.run('INSERT OR IGNORE INTO photo_albums (photo_id, album_id) VALUES (?, ?)', p.id, album.id);
  }
  res.json({ ok: true });
}));

// ---------- Estadísticas ----------
app.get('/api/stats', auth, wrap(async (req, res) => {
  const total = await db.get('SELECT COUNT(*) AS c, COALESCE(SUM(size),0) AS s FROM photos WHERE user_id = ? AND is_trashed = 0', req.user.id);
  const favs = await db.get('SELECT COUNT(*) AS c FROM photos WHERE user_id = ? AND is_favorite = 1 AND is_trashed = 0', req.user.id);
  const trash = await db.get('SELECT COUNT(*) AS c FROM photos WHERE user_id = ? AND is_trashed = 1', req.user.id);
  const albums = await db.get('SELECT COUNT(*) AS c FROM albums WHERE user_id = ?', req.user.id);
  const places = await db.get("SELECT COUNT(DISTINCT ROUND(latitude,1) || ',' || ROUND(longitude,1)) AS c FROM photos WHERE user_id = ? AND latitude IS NOT NULL", req.user.id);
  res.json({ total_photos: total.c, total_bytes: total.s, favorites: favs.c, trash: trash.c, albums: albums.c, places: places.c });
}));

// ---------- Login con número de Telegram (cuenta de la persona) ----------
app.post('/api/tg/send-code', wrap(async (req, res) => {
  if (!tg.configured()) return res.status(503).json({ error: 'Falta configurar TELEGRAM_API_ID y TELEGRAM_API_HASH en el servidor' });
  const phone = String((req.body || {}).phone || '').replace(/[^\d+]/g, '');
  if (!/^\+\d{8,15}$/.test(phone)) return res.status(400).json({ error: 'Escribí tu número con código de país, por ejemplo +5493511234567' });
  try {
    await tg.sendCode(phone);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}));
app.post('/api/tg/verify', wrap(async (req, res) => {
  const { phone, code, password } = req.body || {};
  const p = String(phone || '').replace(/[^\d+]/g, '');
  try {
    const r = await tg.verifyCode(p, code, password);
    if (r.need_password) return res.json({ need_password: true });
    const sess = tg.encrypt(r.session);
    // Si ya hay sesión iniciada (Ajustes), vincular el Telegram a esa cuenta
    const h = req.headers.authorization || '';
    if (h.startsWith('Bearer ')) {
      try {
        const cur = jwt.verify(h.slice(7), JWT_SECRET);
        const clash = await db.get('SELECT id FROM users WHERE telegram_id = ? AND id != ?', r.me.id, cur.id);
        if (clash) return res.status(400).json({ error: 'Esa cuenta de Telegram ya está vinculada a otro usuario de TeleFotos' });
        await db.run('UPDATE users SET telegram_id = ?, telegram_session = ?, telegram_username = ? WHERE id = ?', r.me.id, sess, r.me.username, cur.id);
        return res.json({ linked: true, user: await getUser(cur.id) });
      } catch (err) { /* token inválido: seguir como login */ }
    }
    let user = await db.get('SELECT * FROM users WHERE telegram_id = ?', r.me.id);
    let isNew = false;
    if (!user) {
      const name = [r.me.first_name, r.me.last_name].filter(Boolean).join(' ') || 'Usuario de Telegram';
      const info = await db.run('INSERT INTO users (email, password_hash, name, telegram_id, telegram_username, telegram_session) VALUES (?, ?, ?, ?, ?, ?)',
        `tg_${r.me.id}@telegram.local`, '', name, r.me.id, r.me.username, sess);
      user = await db.get('SELECT * FROM users WHERE id = ?', info.lastInsertRowid);
      isNew = true;
    } else {
      await db.run('UPDATE users SET telegram_session = ?, telegram_username = ? WHERE id = ?', sess, r.me.username, user.id);
    }
    const safe = await getUser(user.id);
    res.json({ token: signToken(safe), user: safe, is_new: isNew });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}));

// SPA fallback
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

initDb()
  .then(() => app.listen(PORT, '0.0.0.0', () => console.log(`📸 TeleFotos corriendo en http://localhost:${PORT}`)))
  .catch(e => { console.error('No se pudo conectar a la base de datos:', e); process.exit(1); });
