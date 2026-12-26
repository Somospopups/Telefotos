/**
 * Almacenamiento en el Telegram de cada persona (MTProto, cuenta de usuario).
 * Las fotos se guardan en "Mensajes guardados" de cada cuenta. La sesión de cada
 * persona se guarda cifrada (AES-256-GCM) con la clave ENCRYPTION_KEY.
 */
const crypto = require('crypto');
const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { CustomFile } = require('telegram/client/uploads');
const { computeCheck } = require('telegram/Password');

const API_ID = Number(process.env.TELEGRAM_API_ID || 0);
const API_HASH = process.env.TELEGRAM_API_HASH || '';
const ENC_KEY = crypto.createHash('sha256').update(process.env.ENCRYPTION_KEY || 'cambiar-esta-clave').digest();

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map(b => b.toString('base64')).join('.');
}
function decrypt(data) {
  const [iv, tag, enc] = data.split('.').map(s => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

const pending = new Map();   // phone -> { client, phoneCodeHash, expires }
const clients = new Map();   // userId -> { client, sessionEnc }

function newClient(session = '') {
  if (!API_ID || !API_HASH) throw new Error('Falta TELEGRAM_API_ID o TELEGRAM_API_HASH en el servidor');
  const client = new TelegramClient(new StringSession(session), API_ID, API_HASH, { connectionRetries: 3, baseLogger: undefined });
  return client;
}

// Paso 1: pedir el código al número de teléfono
async function sendCode(phone) {
  for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k);
  const client = newClient();
  await client.connect();
  const res = await client.sendCode({ apiId: API_ID, apiHash: API_HASH }, phone);
  pending.set(phone, { client, phoneCodeHash: res.phoneCodeHash, expires: Date.now() + 10 * 60 * 1000 });
  return { ok: true };
}

// Paso 2: confirmar con el código (y la contraseña si la cuenta tiene 2FA)
async function verifyCode(phone, code, password) {
  const p = pending.get(phone);
  if (!p) throw new Error('El código venció. Pedí uno nuevo.');
  const { client } = p;
  try {
    if (!p.needPwd) {
      await client.invoke(new Api.auth.SignIn({ phoneNumber: phone, phoneCodeHash: p.phoneCodeHash, phoneCode: String(code).trim() }));
    } else if (!password) {
      return { need_password: true };
    }
    if (p.needPwd) {
      const pwd = await client.invoke(new Api.account.GetPassword());
      const check = await computeCheck(pwd, password);
      await client.invoke(new Api.auth.CheckPassword({ password: check }));
    }
  } catch (e) {
    if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') {
      p.needPwd = true;
      if (!password) return { need_password: true };
      const pwd = await client.invoke(new Api.account.GetPassword());
      const check = await computeCheck(pwd, password);
      await client.invoke(new Api.auth.CheckPassword({ password: check }));
    } else {
      throw new Error(traducir(e.errorMessage));
    }
  }
  pending.delete(phone);
  const me = await client.getMe();
  const session = client.session.save();
  return { session, me: { id: String(me.id), first_name: me.firstName || '', last_name: me.lastName || '', username: me.username || null } };
}

function traducir(msg) {
  const t = {
    PHONE_CODE_INVALID: 'El código no es correcto.',
    PHONE_CODE_EXPIRED: 'El código venció. Pedí uno nuevo.',
    PHONE_NUMBER_INVALID: 'El número no es válido. Usá el formato internacional, por ejemplo +5493511234567.',
    PASSWORD_HASH_INVALID: 'La contraseña de dos pasos no es correcta.',
    FLOOD_WAIT: 'Demasiados intentos. Esperá un rato y probá de nuevo.',
  };
  for (const k of Object.keys(t)) if ((msg || '').includes(k)) return t[k];
  return msg || 'Error de Telegram';
}

// Cliente conectado para una persona (se reutiliza mientras el servidor esté despierto)
async function getClient(userId, sessionEnc) {
  const cached = clients.get(userId);
  if (cached && cached.sessionEnc === sessionEnc && cached.client.connected) return cached.client;
  if (cached) { try { await cached.client.disconnect(); } catch { /* ignorar */ } }
  const client = newClient(decrypt(sessionEnc));
  await client.connect();
  clients.set(userId, { client, sessionEnc });
  return client;
}

// Guardar un archivo en "Mensajes guardados". Devuelve el id del mensaje.
async function upload(userId, sessionEnc, buffer, filename, mime) {
  const client = await getClient(userId, sessionEnc);
  const file = new CustomFile(filename, buffer.length, '', buffer);
  const msg = await client.sendFile('me', { file, forceDocument: !(mime || '').startsWith('image/'), workers: 1 });
  return String(msg.id);
}

async function download(userId, sessionEnc, msgId) {
  const client = await getClient(userId, sessionEnc);
  const [msg] = await client.getMessages('me', { ids: [Number(msgId)] });
  if (!msg || !msg.media) throw new Error('El archivo ya no está en tu Telegram');
  return await client.downloadMedia(msg, {});
}

async function remove(userId, sessionEnc, msgId) {
  const client = await getClient(userId, sessionEnc);
  await client.deleteMessages('me', [Number(msgId)], { revoke: true });
}

module.exports = { encrypt, decrypt, sendCode, verifyCode, upload, download, remove, configured: () => !!(API_ID && API_HASH) };
