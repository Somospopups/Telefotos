// Chequeos antes de entregar (equivale a `npm test`).
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const fail = (m) => { console.error('✖ ' + m); process.exit(1); };
const ok = (m) => console.log('✔ ' + m);

// 1) Sintaxis
for (const f of ['server.js', 'public/app.js', 'public/sw.js']) {
  try { execSync(`node --check "${path.join(root, f)}"`, { stdio: 'pipe' }); ok('sintaxis ' + f); }
  catch (e) { fail('error de sintaxis en ' + f + '\n' + e.stderr); }
}

// 2) Versión igual en index.html y app.js
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const vHtml = (html.match(/name="tf-build" content="(v\d+)"/) || [])[1];
const vJs = (js.match(/const VERSION = '(v\d+)/) || [])[1];
if (!vHtml || vHtml !== vJs) fail(`versión distinta: index.html=${vHtml} app.js=${vJs}`);
ok('versión coherente ' + vHtml);

// 3) No hay tokens ni secretos escritos en el código
const patrones = [/\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/, /BEGIN (RSA |EC )?PRIVATE KEY/];
const archivos = ['server.js', 'public/app.js', 'public/index.html', 'README.md'];
for (const f of archivos) {
  const txt = fs.readFileSync(path.join(root, f), 'utf8');
  for (const re of patrones) if (re.test(txt)) fail('posible token/secreto en ' + f);
}
ok('sin tokens escritos en el código');

// 4) data/ y .env no pueden entrar al repo
const gi = fs.existsSync(path.join(root, '.gitignore')) ? fs.readFileSync(path.join(root, '.gitignore'), 'utf8') : '';
for (const x of ['node_modules', 'data', '.env']) if (!gi.split('\n').some(l => l.trim().replace(/\/$/, '') === x)) fail(`.gitignore debe incluir ${x}`);
ok('datos locales y .env excluidos');

console.log('\nTodo OK.');
