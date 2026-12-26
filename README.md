# 📸 TeleFotos — Google Fotos con almacenamiento infinito en Telegram

Réplica funcional de Google Fotos (PWA: web + Android + iPhone) donde cada foto/video
se guarda en **Telegram** usando un bot propio. Multiusuario: cada persona conecta
*su* bot desde su dispositivo, sin tocar código.

## ✨ Funciones (como Google Fotos)

- 🏠 **Inicio / timeline** agrupado por fecha (usa la fecha EXIF original de la foto)
- ⬆️ **Subida** de fotos y videos (botón, arrastrar y soltar, múltiples archivos)
- 🗂️ **Álbumes** (crear, agregar fotos, portada automática)
- ⭐ **Favoritos**
- 📍 **Lugares** (agrupa por GPS extraído del EXIF)
- 🔍 **Búsqueda** por nombre o fecha
- 🗑️ **Papelera** (restaurar o eliminar para siempre)
- 🔗 **Compartir** con enlace público
- ⬇️ **Descargar** originales
- 📱 **PWA instalable** en Android e iPhone (agregar a pantalla de inicio)
- 👥 **Multiusuario** con registro/login propio

## 🔐 Login

Dos formas de entrar:

1. **✈️ Continuar con Telegram (recomendado, sin contraseña):** usa el [Login Widget de Telegram](https://core.telegram.org/widgets/login). Requiere un bot de login:
   - Crealo con `@BotFather` → `/newbot`
   - Registrá el dominio con `/setdomain`
   - Poné el usuario del bot en `CONFIG.telegramLoginBot` (`public/app.js`) y el token en la variable de entorno `TELEGRAM_LOGIN_BOT_TOKEN` del servidor
   - El servidor verifica la firma HMAC de Telegram antes de crear la sesión
2. **📧 Email + contraseña:** siempre disponible como respaldo.

> El bot de login es distinto del bot de almacenamiento de cada usuario (ese se conecta desde Configuración dentro de la app).

## 🚀 Cómo correrlo

```bash
cd telefotos
npm install
npm start
# Abrir http://localhost:3000
```

## 🔌 Conectar Telegram (2 minutos, gratis)

1. En Telegram, escribile a **@BotFather** → `/newbot` → elegí nombre y usuario (termina en `bot`)
2. Copiá el **token** que te da BotFather
3. En TeleFotos: **Configuración → Conectar mi bot de Telegram** → pegá el token
4. Abrí tu bot en Telegram y mandale `/start`
5. Tocá **"Detectar mi Chat ID"** → ¡listo! Todo lo que subas se guarda en Telegram

> 💡 **Modo demo:** sin bot, las fotos se guardan localmente en `data/uploads/` para poder probar la app al instante.

## ⚠️ Limitaciones reales de Telegram (importante)

- La **API de bots limita cada archivo a 20 MB**. Fotos de celular y videos cortos pasan sin problema; videos muy largos no.
  - *Mejora futura:* migrar a la API de usuario (MTProto, ej. Telethon/GramJS) para subir hasta 2 GB por archivo.
- Telegram **no cobra por almacenamiento total** (por eso se habla de "infinito"), pero puede aplicar límites de velocidad si se abusa.
- iOS no permite copia automática en segundo plano para PWAs (limitación de Apple): en iPhone se sube manualmente o con la app de Telegram.

## 🛠️ Stack

- **Backend:** Node.js + Express + SQLite (`better-sqlite3`) + Telegram Bot API
- **Frontend:** HTML/CSS/JS vanilla + PWA (manifest + service worker)
- **EXIF:** `exifr` (fecha original + GPS)

## 📁 Estructura

```
telefotos/
├── server.js          # API + servidor
├── package.json
├── public/            # Frontend PWA
│   ├── index.html
│   ├── app.js
│   ├── manifest.webmanifest
│   ├── sw.js
│   └── icon.svg
└── data/              # Base SQLite + subidas locales (se crea solo)
```

## 🔐 Producción

- Cambiá `JWT_SECRET` en `server.js` (o usá variable de entorno)
- Servilo con HTTPS (necesario para PWA en producción) — ej. `npx serve`, Caddy, o un VPS con Nginx
- Los tokens de bot se guardan en la base local; para mayor seguridad, cifralos con una clave de servidor

## ☁️ Publicar gratis (Render + Turso)

Variables de entorno que hay que cargar en Render (Environment):

| Variable | Qué es |
|---|---|
| `TURSO_DATABASE_URL` | La Database URL de Turso (empieza con `libsql://`) |
| `TURSO_AUTH_TOKEN` | El token que creaste en Turso (secreto) |
| `JWT_SECRET` | Una clave larga inventada por vos (secreta) |
| `TELEGRAM_LOGIN_BOT_TOKEN` | Token del bot de login (secreto, opcional) |

Si `TURSO_DATABASE_URL` no está, la app usa un archivo local en `data/`.
