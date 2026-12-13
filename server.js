// Folio — a quiet local reader for the books in this folder.
// Run: node server.js   then open http://localhost:4747
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const JSZip = require('jszip');

const ROOT = __dirname;
const BOOKS_DIR = process.env.BOOKS_DIR || ROOT;
const DATA_DIR = path.join(ROOT, '.reader');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const COVER_DIR = path.join(DATA_DIR, 'covers');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const PORT = Number(process.env.PORT) || 4747;

const SUPPORTED = { '.epub': 'epub', '.pdf': 'pdf', '.azw3': 'azw3', '.mobi': 'mobi', '.azw': 'azw' };
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.epub': 'application/epub+zip', '.pdf': 'application/pdf', '.map': 'application/json',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.bcmap': 'application/octet-stream',
};

for (const d of [DATA_DIR, CACHE_DIR, COVER_DIR]) fs.mkdirSync(d, { recursive: true });

// ---------- persistent state (progress, bookmarks, completed) ----------
let state = { books: {} };
try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch {}
state.books ||= {};
let saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, STATE_FILE);
  }, 150);
}
function bookState(id) {
  return (state.books[id] ||= { status: 'unread', progress: 0, location: null, bookmarks: [], highlights: [], lastOpened: null, completedAt: null });
}

// ---------- library scan ----------
const idFor = (file) => crypto.createHash('sha1').update(file).digest('hex').slice(0, 12);
let library = new Map(); // id -> book

// Make a readable title/author out of library-style filenames.
function parseFilename(file) {
  let base = path.basename(file, path.extname(file))
    .replace(/\s*-?\s*(libgen\.li|Anna[’']s Arc.*|z-lib.*)$/i, '')
    .replace(/^Downloaden\s+/i, '')
    .trim();
  let title = base, author = '';
  let m = base.match(/^(.*?)\{([^}]+)\}/); // Title{Author}(...)
  if (m) { title = m[1]; author = m[2]; }
  else if ((m = base.match(/^(.+?) -- (.+?) -- /))) { title = m[1]; author = m[2]; } // Title -- Author -- ...
  else if ((m = base.match(/^([^-]{3,40}?) - (.+)$/))) { author = m[1]; title = m[2]; } // Author - Title
  title = title.replace(/\s*\([^)]*\d{4}[^)]*\)\s*/g, ' ').replace(/_/g, ':').replace(/\s*:\s*/g, ': ')
    .replace(/:\s*$/, '').replace(/\s+/g, ' ').replace(/\s*-\s*$/, '').trim();
  author = flipName(author);
  author = author.replace(/;/g, ',').trim();
  return { title, author };
}

// "Rumelt, Richard" -> "Richard Rumelt", "Summary Guy, The" -> "The Summary Guy"
function flipName(n) {
  const m = n.match(/^([^,]+),\s*([^,\s]+\.?)$/);
  return m ? `${m[2]} ${m[1]}` : n;
}
const words = (s) => new Set((s.toLowerCase().match(/[a-z]{4,}/g) || []));
const overlaps = (a, b) => { const w = words(b); return [...words(a)].some((x) => w.has(x)); };

function splitTitle(t) {
  const paren = t.match(/^(.{3,}?)\s*\(([^)]{8,})\)$/);
  if (paren) return { title: paren[1].trim(), subtitle: paren[2].trim() };
  const i = t.indexOf(': ');
  return i > 0 ? { title: t.slice(0, i).trim(), subtitle: t.slice(i + 2).trim() } : { title: t, subtitle: '' };
}

const decode = (s) => (s || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).trim();

async function readEpubMeta(epubPath, id) {
  const zip = await JSZip.loadAsync(await fsp.readFile(epubPath));
  const container = await zip.file('META-INF/container.xml')?.async('string');
  const opfPath = container?.match(/full-path="([^"]+)"/)?.[1];
  if (!opfPath) return {};
  const opf = await zip.file(opfPath).async('string');
  const tag = (t) => decode(opf.match(new RegExp(`<dc:${t}[^>]*>([\\s\\S]*?)</dc:${t}>`, 'i'))?.[1]);
  const creators = [...opf.matchAll(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/gi)].map((x) => flipName(decode(x[1])));
  const meta = { title: tag('title'), author: [...new Set(creators)].join(', '), publisher: tag('publisher'), date: (tag('date') || '').slice(0, 4) };

  // cover: EPUB3 properties="cover-image", EPUB2 <meta name="cover">, or a likely-named image
  const items = [...opf.matchAll(/<item\b[^>]*>/gi)].map((x) => {
    const a = {}; for (const [, k, v] of x[0].matchAll(/([\w-]+)="([^"]*)"/g)) a[k] = v; return a;
  });
  const coverId = opf.match(/<meta[^>]*name="cover"[^>]*content="([^"]+)"/i)?.[1] || opf.match(/<meta[^>]*content="([^"]+)"[^>]*name="cover"/i)?.[1];
  const img = (a) => /^image\//.test(a['media-type'] || '');
  const cover = items.find((a) => /cover-image/.test(a.properties || '')) || items.find((a) => a.id === coverId && img(a))
    || items.find((a) => img(a) && /cover/i.test(a.href + a.id)) || items.find(img);
  if (cover) {
    const href = path.posix.join(path.posix.dirname(opfPath), decodeURIComponent(cover.href));
    const f = zip.file(href);
    if (f) {
      const ext = path.extname(href).toLowerCase() || '.jpg';
      const out = path.join(COVER_DIR, id + ext);
      await fsp.writeFile(out, await f.async('nodebuffer'));
      meta.cover = `/covers/${id}${ext}`;
    }
  }
  return meta;
}

// AZW3/MOBI -> EPUB via the python "mobi" package (KindleUnpack). Done once, cached.
function convertKindle(src, id) {
  const out = path.join(CACHE_DIR, id + '.epub');
  if (fs.existsSync(out)) return out;
  const py = `
import sys, shutil, mobi
tmp, p = mobi.extract(sys.argv[1])
if not p.lower().endswith('.epub'): raise SystemExit('not KF8: ' + p)
shutil.copy(p, sys.argv[2]); shutil.rmtree(tmp, ignore_errors=True)`;
  for (const exe of ['python', 'py', 'python3']) {
    const r = spawnSync(exe, ['-c', py, src, out], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, encoding: 'utf8' });
    if (r.status === 0 && fs.existsSync(out)) return out;
    if (r.error?.code === 'ENOENT') continue;
    console.warn(`  could not convert ${path.basename(src)}: ${(r.stderr || '').trim().split('\n').pop()}`);
    return null;
  }
  console.warn('  Python not found; install Python and run "pip install mobi" to read AZW3/MOBI files.');
  return null;
}

async function scan() {
  const files = (await fsp.readdir(BOOKS_DIR)).filter((f) => SUPPORTED[path.extname(f).toLowerCase()]);
  const next = new Map();
  for (const file of files) {
    const id = idFor(file);
    const prev = library.get(id);
    const full = path.join(BOOKS_DIR, file);
    const stat = await fsp.stat(full);
    if (prev && prev.mtime === stat.mtimeMs) { next.set(id, prev); continue; }
    const format = SUPPORTED[path.extname(file).toLowerCase()];
    const fromName = parseFilename(file);
    const book = { id, file, format, size: stat.size, mtime: stat.mtimeMs, addedAt: stat.birthtimeMs || stat.mtimeMs, ...fromName };
    try {
      if (format === 'pdf') {
        book.kind = 'pdf'; book.src = `/book/${id}`;
        const c = fs.readdirSync(COVER_DIR).find((f) => f.startsWith(id + '.'));
        if (c) book.cover = `/covers/${c}`;
      } else {
        const epub = format === 'epub' ? full : convertKindle(full, id);
        if (!epub) { book.kind = 'unsupported'; }
        else {
          book.kind = 'epub'; book.src = `/book/${id}`; book.epubPath = epub;
          const meta = await readEpubMeta(epub, id);
          // trust embedded metadata unless it looks like junk
          if (meta.title && meta.title.length > 1 && !/^(unknown|untitled)$/i.test(meta.title) && overlaps(meta.title, fromName.title)) book.title = meta.title;
          if (meta.author && !/^unknown/i.test(meta.author)) book.author = meta.author;
          Object.assign(book, { publisher: meta.publisher, year: meta.date, cover: meta.cover });
        }
      }
    } catch (e) { console.warn(`  ${file}: ${e.message}`); book.kind ||= 'unsupported'; }
    Object.assign(book, splitTitle(book.title));
    next.set(id, book);
    console.log(`  ${format.toUpperCase().padEnd(5)} ${book.title}${book.author ? ' — ' + book.author : ''}`);
  }
  library = next;
}

// ---------- http ----------
function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
async function readBody(req, limit = 8e6) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw new Error('too large'); chunks.push(c); }
  return Buffer.concat(chunks);
}
function serveFile(req, res, file, extra = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, { error: 'not found' });
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
    if (range) {
      const start = range[1] ? +range[1] : st.size - +range[2];
      const end = range[1] && range[2] ? Math.min(+range[2], st.size - 1) : st.size - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, ...extra });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', ...extra });
    fs.createReadStream(file).pipe(res);
  });
}
const publicBook = (b) => {
  const { epubPath, mtime, ...rest } = b;
  return { ...rest, state: bookState(b.id) };
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    let m;

    if (p === '/api/library' && req.method === 'GET') {
      if (url.searchParams.has('rescan')) await scan();
      return send(res, 200, [...library.values()].map(publicBook));
    }
    if ((m = p.match(/^\/api\/books\/(\w+)$/)) && req.method === 'PATCH') {
      const b = library.get(m[1]); if (!b) return send(res, 404, { error: 'no book' });
      const patch = JSON.parse((await readBody(req)).toString() || '{}');
      const s = bookState(b.id);
      for (const k of ['location', 'progress', 'status', 'bookmarks', 'highlights', 'lastOpened', 'pageCount']) if (k in patch) s[k] = patch[k];
      if (patch.status === 'completed' && !s.completedAt) { s.completedAt = Date.now(); s.progress = Math.max(s.progress || 0, 1); }
      if (patch.status && patch.status !== 'completed') s.completedAt = null;
      if (s.status === 'unread' && (s.progress > 0 || s.lastOpened)) s.status = 'reading';
      saveState();
      return send(res, 200, publicBook(b));
    }
    if ((m = p.match(/^\/api\/books\/(\w+)\/cover$/)) && req.method === 'POST') {
      const b = library.get(m[1]); if (!b) return send(res, 404, { error: 'no book' });
      const buf = await readBody(req);
      await fsp.writeFile(path.join(COVER_DIR, b.id + '.jpg'), buf);
      b.cover = `/covers/${b.id}.jpg`;
      return send(res, 200, { cover: b.cover });
    }
    if ((m = p.match(/^\/book\/(\w+)$/))) {
      const b = library.get(m[1]); if (!b || b.kind === 'unsupported') return send(res, 404, { error: 'no book' });
      return serveFile(req, res, b.kind === 'epub' ? b.epubPath : path.join(BOOKS_DIR, b.file));
    }
    if ((m = p.match(/^\/covers\/([\w.]+)$/))) return serveFile(req, res, path.join(COVER_DIR, m[1]), { 'Cache-Control': 'max-age=86400' });
    if ((m = p.match(/^\/fonts\/(literata|fraunces|inter)\/((?:files\/)?[\w.-]+\.(?:css|woff2?))$/))) {
      return serveFile(req, res, path.join(ROOT, 'node_modules/@fontsource-variable', m[1], m[2]), { 'Cache-Control': 'max-age=604800' });
    }
    if (p.startsWith('/vendor/')) {
      const map = { 'epub.js': 'epubjs/dist/epub.min.js', 'jszip.js': 'jszip/dist/jszip.min.js', 'pdf.mjs': 'pdfjs-dist/build/pdf.min.mjs', 'pdf.worker.mjs': 'pdfjs-dist/build/pdf.worker.min.mjs' };
      const rel = map[p.slice(8)];
      if (rel) return serveFile(req, res, path.join(ROOT, 'node_modules', rel), { 'Cache-Control': 'max-age=86400' });
      const rest = p.slice(8); // pdf.js cmaps / standard fonts
      if (/^(cmaps|standard_fonts)\/[\w.-]+$/.test(rest)) return serveFile(req, res, path.join(ROOT, 'node_modules/pdfjs-dist', rest));
      return send(res, 404, { error: 'not found' });
    }
    const file = path.join(ROOT, 'public', p === '/' ? 'index.html' : p);
    if (!file.startsWith(path.join(ROOT, 'public'))) return send(res, 403, { error: 'forbidden' });
    return serveFile(req, res, file, { 'Cache-Control': 'no-cache' }); // always pick up app updates
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message });
  }
});

(async () => {
  console.log(`Scanning ${BOOKS_DIR} …`);
  await scan();
  server.listen(PORT, '127.0.0.1', () => console.log(`\nFolio is open at http://localhost:${PORT}\n`));
})();
