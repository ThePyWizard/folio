import * as pdfjsLib from '/vendor/pdf.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.mjs';
const PDF_OPTS = { cMapUrl: '/vendor/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/standard_fonts/' };

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICON = {
  check: '<svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  bm: '<svg viewBox="0 0 24 24"><path d="M7 4h10v16l-5-3.5L7 20z"/></svg>',
  dots: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M4 5.5C6.5 4.5 9.5 4.5 12 6c2.5-1.5 5.5-1.5 8-.5V19c-2.5-1-5.5-1-8 .5-2.5-1.5-5.5-1.5-8-.5z"/><path d="M12 6v13.5"/></svg>',
  undo: '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>',
  restart: '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.3-5.7"/><path d="M4 4v5h5"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  arrow: '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
};

// ---------------------------------------------------------------- data
let books = [];
const ui = { filter: 'all', query: '', sort: localStorage.getItem('folio:sort') || 'recent' };

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (!r.ok) throw new Error(`${r.status} ${path}`);
  return r.json();
}
async function loadLibrary(rescan = false) {
  books = await api('/api/library' + (rescan ? '?rescan=1' : ''));
  renderLibrary();
  makeMissingPdfCovers();
}
async function patchBook(id, patch) {
  const updated = await api(`/api/books/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
  const i = books.findIndex((b) => b.id === id);
  if (i >= 0) books[i] = updated;
  return updated;
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2200);
}

// ---------------------------------------------------------------- library
const PALETTE = [['#7a3b2e', '#a8502b'], ['#2f4a3e', '#5e7357'], ['#2b3a55', '#4d6286'], ['#5b3a5e', '#87587f'], ['#6b5a2a', '#9a8240'], ['#3d3833', '#6a6159']];
function hashIdx(s, n) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % n; }

function coverHTML(b) {
  const badge = `<span class="badge">${b.format.toUpperCase()}</span>`;
  const done = b.state.status === 'completed' ? `<span class="ribbon" title="Completed">${ICON.check}</span>` : '';
  const bm = b.state.bookmarks?.length && b.state.status !== 'completed' ? `<span class="ribbon bm" title="${b.state.bookmarks.length} bookmark(s)"></span>` : '';
  if (b.cover) return `<div class="cover"><img src="${b.cover}" alt="" loading="lazy">${badge}${done}${bm}</div>`;
  const [a, c] = PALETTE[hashIdx(b.id, PALETTE.length)];
  return `<div class="cover generated" style="background:linear-gradient(160deg,${c},${a})">
    <span class="g-orn">❦</span><div><div class="g-title">${esc(b.title)}</div></div><div class="g-author">${esc(b.author)}</div>${badge}${done}${bm}</div>`;
}

function statusLine(b) {
  const s = b.state;
  if (b.kind === 'unsupported') return ['Can’t open this format', ''];
  if (s.status === 'completed') return ['Completed', s.completedAt ? new Date(s.completedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''];
  if (!s.progress && !s.lastOpened) return ['Not started', ''];
  return [`${Math.round((s.progress || 0) * 100)}% read`, s.bookmarks?.length ? `${s.bookmarks.length} ◆` : ''];
}

function filtered() {
  const q = ui.query.trim().toLowerCase();
  let list = books.filter((b) => {
    const s = b.state;
    if (ui.filter === 'reading' && !(s.status === 'reading')) return false;
    if (ui.filter === 'unread' && s.status !== 'unread') return false;
    if (ui.filter === 'completed' && s.status !== 'completed') return false;
    if (ui.filter === 'bookmarked' && !s.bookmarks?.length) return false;
    return !q || `${b.title} ${b.subtitle} ${b.author}`.toLowerCase().includes(q);
  });
  const by = {
    recent: (a, b) => (b.state.lastOpened || 0) - (a.state.lastOpened || 0) || a.title.localeCompare(b.title),
    title: (a, b) => a.title.localeCompare(b.title),
    author: (a, b) => (a.author || '~').localeCompare(b.author || '~'),
    progress: (a, b) => (b.state.progress || 0) - (a.state.progress || 0),
  }[ui.sort];
  return list.sort(by);
}

function renderLibrary() {
  const count = (f) => books.filter(f).length;
  const reading = count((b) => b.state.status === 'reading');
  const completed = count((b) => b.state.status === 'completed');
  const marks = books.reduce((n, b) => n + (b.state.bookmarks?.length || 0), 0);
  $('#stats').innerHTML = [[books.length, 'Books'], [reading, 'Reading'], [completed, 'Completed'], [marks, 'Bookmarks']]
    .map(([n, l]) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`).join('');

  const counts = { all: books.length, reading, unread: count((b) => b.state.status === 'unread'), bookmarked: count((b) => b.state.bookmarks?.length), completed };
  $$('#tabs button').forEach((t) => {
    t.classList.toggle('on', t.dataset.filter === ui.filter);
    t.innerHTML = `${t.textContent.replace(/\d+$/, '').trim()}<span class="n">${counts[t.dataset.filter]}</span>`;
  });
  $('#sort').value = ui.sort;

  // continue reading
  const cur = books.filter((b) => b.state.status === 'reading' && b.state.lastOpened).sort((a, b) => b.state.lastOpened - a.state.lastOpened)[0];
  const cont = $('#continue');
  cont.hidden = !cur;
  if (cur) {
    const pct = Math.round((cur.state.progress || 0) * 100);
    cont.innerHTML = `${coverHTML(cur)}
      <div><div class="eyebrow">Continue reading</div>
      <h2>${esc(cur.title)}</h2><p class="by">${esc(cur.author)}</p>
      <div class="row"><button class="btn" data-open="${cur.id}">Resume ${ICON.arrow}</button>
      <div class="bar"><i style="width:${pct}%"></i></div><span class="by" style="margin:0">${pct}%</span></div></div>`;
  }

  const list = filtered();
  $('#grid').innerHTML = list.map((b, i) => {
    const [l, r] = statusLine(b);
    return `<article class="book ${b.state.status} ${b.kind === 'unsupported' ? 'unsupported' : ''}" data-id="${b.id}" style="animation-delay:${Math.min(i, 20) * 25}ms" tabindex="0" aria-label="${esc(b.title)}">
      ${coverHTML(b)}
      <button class="more" data-menu="${b.id}" aria-label="Options">${ICON.dots}</button>
      <div class="meta"><h3 class="t" title="${esc(b.title + (b.subtitle ? ': ' + b.subtitle : ''))}">${esc(b.title)}</h3>
      <p class="a">${esc(b.author || '—')}</p>
      <div class="bar"><i style="width:${Math.round((b.state.progress || 0) * 100)}%"></i></div>
      <div class="sub"><span>${l}</span><span>${r}</span></div></div></article>`;
  }).join('');
  const empty = $('#empty');
  empty.hidden = list.length > 0;
  empty.textContent = books.length ? 'Nothing on this shelf yet.' : 'No books found. Drop EPUB, PDF or AZW3 files into this folder and press rescan.';
}

function openMenu(id, anchor) {
  closeMenu();
  const b = books.find((x) => x.id === id);
  const done = b.state.status === 'completed';
  const m = document.createElement('div');
  m.className = 'menu';
  m.innerHTML = `<button data-act="open">${ICON.open} ${b.state.progress ? 'Continue reading' : 'Start reading'}</button>
    <button data-act="${done ? 'uncomplete' : 'complete'}">${done ? ICON.undo + ' Mark as not completed' : ICON.check + ' Mark as completed'}</button>
    ${b.state.progress ? `<button data-act="restart">${ICON.restart} Start over</button>` : ''}`;
  m.addEventListener('click', async (e) => {
    const act = e.target.closest('button')?.dataset.act; if (!act) return;
    e.stopPropagation(); closeMenu();
    if (act === 'open') return go(`#/read/${id}`);
    if (act === 'complete') { await patchBook(id, { status: 'completed' }); toast(`“${b.title}” marked completed`); }
    if (act === 'uncomplete') await patchBook(id, { status: b.state.progress > 0 && b.state.progress < 1 ? 'reading' : (b.state.lastOpened ? 'reading' : 'unread') });
    if (act === 'restart') await patchBook(id, { location: null, progress: 0, status: 'reading' });
    renderLibrary();
  });
  anchor.closest('.book').appendChild(m);
}
function closeMenu() { $$('.menu').forEach((m) => m.remove()); }

$('#grid').addEventListener('click', (e) => {
  const menuBtn = e.target.closest('[data-menu]');
  if (menuBtn) { e.stopPropagation(); return openMenu(menuBtn.dataset.menu, menuBtn); }
  if (e.target.closest('.menu')) return;
  const card = e.target.closest('.book');
  if (card && !card.classList.contains('unsupported')) go(`#/read/${card.dataset.id}`);
});
$('#grid').addEventListener('keydown', (e) => {
  const card = e.target.closest('.book');
  if (card && e.key === 'Enter' && e.target === card) go(`#/read/${card.dataset.id}`);
});
$('#continue').addEventListener('click', (e) => { const b = e.target.closest('[data-open]'); if (b) go(`#/read/${b.dataset.open}`); });
document.addEventListener('click', closeMenu);
$('#tabs').addEventListener('click', (e) => { const t = e.target.closest('button'); if (t) { ui.filter = t.dataset.filter; renderLibrary(); } });
$('#search').addEventListener('input', (e) => { ui.query = e.target.value; renderLibrary(); });
$('#sort').addEventListener('change', (e) => { ui.sort = e.target.value; localStorage.setItem('folio:sort', ui.sort); renderLibrary(); });
$('#rescan').addEventListener('click', async (e) => {
  const btn = e.currentTarget; btn.classList.add('spin');
  try { const before = books.length; await loadLibrary(true); toast(books.length > before ? `${books.length - before} new book(s) found` : 'Library is up to date'); }
  finally { btn.classList.remove('spin'); }
});

// PDFs have no embedded cover image: render page 1 once, store it on the server.
async function makeMissingPdfCovers() {
  for (const b of books.filter((x) => x.kind === 'pdf' && !x.cover)) {
    try {
      const doc = await pdfjsLib.getDocument({ url: b.src, ...PDF_OPTS, disableAutoFetch: true }).promise;
      const page = await doc.getPage(1);
      const vp = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 420 / vp.width });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width; canvas.height = viewport.height;
      await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.86));
      const { cover } = await (await fetch(`/api/books/${b.id}/cover`, { method: 'POST', body: blob })).json();
      b.cover = cover + '?v=' + Date.now();
      doc.destroy();
      if (!$('#library').hidden) renderLibrary();
    } catch (e) { console.warn('cover failed', b.title, e); }
  }
}

// ---------------------------------------------------------------- reader settings
const prefs = Object.assign({ theme: 'paper', font: 'serif', size: 100, lh: '1.65', flow: 'paginated', fit: 'page', zoom: 1 },
  JSON.parse(localStorage.getItem('folio:prefs') || '{}'));
const savePrefs = () => localStorage.setItem('folio:prefs', JSON.stringify(prefs));
const THEME_COLORS = { paper: ['#2a241d', '#a8502b'], sepia: ['#4a3720', '#9a4a1e'], sage: ['#26301f', '#3f6a3a'], night: ['#d9d2c5', '#e0956d'] };
const FONTS = { serif: '"Literata", Georgia, serif', sans: '"Inter", system-ui, sans-serif' };

function syncSettingsUI() {
  const R = $('#reader');
  R.dataset.theme = prefs.theme;
  $$('#themes button').forEach((b) => b.classList.toggle('on', b.dataset.theme === prefs.theme));
  $$('#fonts button').forEach((b) => b.classList.toggle('on', b.dataset.font === prefs.font));
  $$('#spacing button').forEach((b) => b.classList.toggle('on', b.dataset.lh === prefs.lh));
  $$('#layout button').forEach((b) => b.classList.toggle('on', b.dataset.flow === prefs.flow));
  $$('#pdf-fit button').forEach((b) => b.classList.toggle('on', b.dataset.fit === prefs.fit));
  $('#fs-val').textContent = prefs.size + '%';
  $('#z-val').textContent = prefs.zoom === 1 ? 'Fit' : Math.round(prefs.zoom * 100) + '%';
}

// ---------------------------------------------------------------- reader core
let R = null; // current reader session

function go(hash) { location.hash = hash; }
window.addEventListener('hashchange', route);
async function route() {
  const m = location.hash.match(/^#\/read\/(\w+)/);
  if (m) await openReader(m[1]);
  else { await closeReader(); $('#library').hidden = false; $('#reader').hidden = true; renderLibrary(); }
}

async function openReader(id) {
  if (R?.id === id) return;
  await closeReader();
  const b = books.find((x) => x.id === id);
  if (!b || b.kind === 'unsupported') return go('#/');
  $('#library').hidden = true;
  const el = $('#reader');
  el.hidden = false; el.dataset.kind = b.kind;
  $('#r-title').textContent = b.title; $('#r-chapter').textContent = b.author || '';
  document.title = `${b.title} · Folio`;
  $('#r-loading').hidden = false;
  $('#finish-toast').hidden = true;
  syncSettingsUI();
  R = { id, book: b, bookmarks: [...(b.state.bookmarks || [])], progress: b.state.progress || 0, finishedPrompted: false };
  updateCompleteBtn();
  patchBook(id, { lastOpened: Date.now() });
  try {
    if (b.kind === 'epub') await openEpub(b);
    else await openPdf(b);
  } catch (e) {
    console.error(e);
    $('#r-loading').innerHTML = `Couldn’t open this book (${esc(e.message)}).`;
  }
}

async function closeReader() {
  if (!R) return;
  const s = R; R = null;
  clearTimeout(s.saveT);
  if (s.pending) await patchBook(s.id, s.pending).catch(() => {});
  try { s.rendition?.destroy(); s.epub?.destroy(); s.pdf?.destroy(); } catch {}
  $('#epub-view').innerHTML = '';
  $('#pdf-view').hidden = true; $('#epub-view').hidden = false;
  closePanels();
  document.title = 'Folio';
}

function saveSoon(patch) {
  if (!R) return;
  R.pending = { ...(R.pending || {}), ...patch };
  clearTimeout(R.saveT);
  const s = R;
  R.saveT = setTimeout(() => { const p = s.pending; s.pending = null; patchBook(s.id, p); }, 700);
}

function setProgress(p, posText) {
  R.progress = p;
  const pct = Math.round(p * 1000) / 10;
  $('#r-pct').textContent = (pct >= 100 ? 100 : pct < 10 ? pct.toFixed(1) : Math.round(pct)) + '%';
  const sl = $('#r-slider');
  if (!sl.matches(':active')) sl.value = Math.round(p * 1000);
  sl.style.setProperty('--p', p * 100 + '%');
  $('#r-pos').textContent = posText || '';
}

function updateCompleteBtn() {
  const done = R && books.find((b) => b.id === R.id)?.state.status === 'completed';
  const btn = $('#r-complete');
  btn.classList.toggle('on', !!done);
  $('span', btn).textContent = done ? 'Completed' : 'Mark completed';
  btn.title = done ? 'Click to mark as not completed' : 'Mark this book as completed';
}

async function toggleComplete() {
  if (!R) return;
  const b = books.find((x) => x.id === R.id);
  const done = b.state.status === 'completed';
  await patchBook(R.id, { status: done ? 'reading' : 'completed' });
  updateCompleteBtn();
  $('#finish-toast').hidden = true;
  toast(done ? 'Marked as still reading' : `Finished “${b.title}” — nicely done.`);
}

function reachedEnd() {
  if (!R || R.finishedPrompted) return;
  if (books.find((b) => b.id === R.id)?.state.status === 'completed') return;
  R.finishedPrompted = true;
  $('#finish-toast').hidden = false;
}

// ---------------------------------------------------------------- EPUB
async function openEpub(b) {
  const view = $('#epub-view');
  view.hidden = false; $('#pdf-view').hidden = true;
  const epub = ePub(b.src, { openAs: 'epub' });
  R.epub = epub;
  const rendition = epub.renderTo(view, {
    width: '100%', height: '100%', flow: prefs.flow, manager: prefs.flow === 'scrolled' ? 'continuous' : 'default',
    spread: 'auto', minSpreadWidth: 1100, allowScriptedContent: false,
  });
  R.rendition = rendition;
  rendition.hooks.content.register((contents) => injectEpubStyle(contents.document));
  rendition.on('keyup', onKey);
  rendition.on('relocated', onRelocated);
  rendition.themes.fontSize(prefs.size + '%');

  await epub.ready;
  const session = R;
  // TOC
  const nav = await epub.loaded.navigation;
  R.toc = nav.toc;
  renderToc(nav.toc);

  await rendition.display(b.state.location || undefined).catch(() => rendition.display());
  $('#r-loading').hidden = true;

  // locations give us percentages; generate once and cache.
  const key = `folio:loc:${b.id}`;
  const cached = localStorage.getItem(key);
  if (cached) epub.locations.load(cached);
  else {
    await epub.locations.generate(1200);
    try { localStorage.setItem(key, epub.locations.save()); } catch {}
  }
  if (R !== session) return;
  R.locReady = true;
  const loc = rendition.currentLocation();
  if (loc?.start) onRelocated(loc);
}

function injectEpubStyle(doc) {
  let st = doc.getElementById('folio-style');
  if (!st) { st = doc.createElement('style'); st.id = 'folio-style'; doc.head.appendChild(st); }
  const [fg, accent] = THEME_COLORS[prefs.theme];
  const font = FONTS[prefs.font];
  st.textContent = `
    @import url("https://fonts.googleapis.com/css2?family=Literata:ital,opsz,wght@0,7..72,400;0,7..72,600;1,7..72,400&family=Inter:wght@400;600&display=swap");
    html, body { background: transparent !important; color: ${fg} !important; }
    body { -webkit-font-smoothing: antialiased; }
    p, li, dd, dt, blockquote, td, th, span, div, h1, h2, h3, h4, h5, h6, em, strong, i, b { color: ${fg} !important; }
    p, li, dd, blockquote, td { line-height: ${prefs.lh} !important; }
    ${font ? `body, p, li, dd, dt, blockquote, td, span, div, em, i, strong, b { font-family: ${font} !important; }
    h1, h2, h3, h4, h5, h6 { font-family: "Literata", Georgia, serif !important; }` : ''}
    a, a * { color: ${accent} !important; }
    img, svg { max-width: 100%; ${prefs.theme === 'night' ? 'filter: brightness(.85);' : ''} }
    ::selection { background: ${accent}33; }`;
}

function restyleEpub() {
  if (!R?.rendition) return;
  const loc = R.rendition.currentLocation()?.start?.cfi;
  R.rendition.getContents().forEach((c) => injectEpubStyle(c.document));
  R.rendition.themes.fontSize(prefs.size + '%');
  if (loc) setTimeout(() => R?.rendition?.display(loc), 60);
}

function chapterFor(href) {
  if (!R?.toc || !href) return '';
  const base = href.split('#')[0];
  let found = '';
  const walk = (items) => items.forEach((it) => {
    if (it.href && it.href.split('#')[0].endsWith(base.split('/').pop())) found ||= it.label.trim();
    if (it.subitems?.length) walk(it.subitems);
  });
  walk(R.toc);
  return found;
}

function onRelocated(loc) {
  if (!R || !loc?.start) return;
  R.loc = loc;
  const ch = chapterFor(loc.start.href);
  $('#r-chapter').textContent = ch || R.book.author || '';
  $$('#toc a').forEach((a) => a.classList.toggle('current', !!ch && a.textContent.trim() === ch));
  const epub = R.epub;
  let p = R.progress, pos = '';
  if (R.locReady && epub.locations.length()) {
    p = epub.locations.percentageFromCfi(loc.start.cfi) || 0;
    const cur = epub.locations.locationFromCfi(loc.start.cfi);
    pos = `Location ${cur + 1} of ${epub.locations.length()}`;
    if (loc.atEnd) p = 1;
  }
  setProgress(p, pos);
  saveSoon({ location: loc.start.cfi, progress: p });
  updateBmToggle();
  if (loc.atEnd) reachedEnd();
}

function renderToc(toc) {
  const build = (items) => `<ol>${items.map((it) => `<li><a href="#" data-href="${esc(it.href)}">${esc(it.label.trim())}</a>${it.subitems?.length ? build(it.subitems) : ''}</li>`).join('')}</ol>`;
  $('#toc').innerHTML = toc?.length ? build(toc).slice(4, -5) : '<li class="bm-empty">This book has no table of contents.</li>';
}

// ---------------------------------------------------------------- PDF
async function openPdf(b) {
  $('#epub-view').hidden = true; $('#pdf-view').hidden = false;
  const doc = await pdfjsLib.getDocument({ url: b.src, ...PDF_OPTS }).promise;
  R.pdf = doc;
  R.pages = doc.numPages;
  R.page = Math.min(Math.max(parseInt(b.state.location) || 1, 1), doc.numPages);
  if (b.state.pageCount !== doc.numPages) saveSoon({ pageCount: doc.numPages });
  await renderPdfPage();
  $('#r-loading').hidden = true;
  // outline -> TOC
  const outline = await doc.getOutline().catch(() => null);
  R.outline = [];
  if (outline?.length) {
    const resolve = async (items, depth) => {
      const out = [];
      for (const it of items) {
        let page = null;
        try {
          const dest = typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest;
          if (dest?.[0]) page = (await doc.getPageIndex(dest[0])) + 1;
        } catch {}
        out.push({ label: it.title, page, sub: it.items?.length && depth < 2 ? await resolve(it.items, depth + 1) : [] });
      }
      return out;
    };
    R.outline = await resolve(outline, 0);
  }
  const build = (items) => `<ol>${items.map((it) => `<li><a href="#" data-page="${it.page ?? ''}">${esc(it.label)}</a>${it.sub.length ? build(it.sub) : ''}</li>`).join('')}</ol>`;
  $('#toc').innerHTML = R.outline.length ? build(R.outline).slice(4, -5)
    : `<li class="bm-empty">No contents in this PDF.<br>Use the slider below to jump to a page.</li>`;
}

function pdfChapter(page) {
  let best = '';
  const walk = (items) => items.forEach((it) => { if (it.page && it.page <= page) best = it.label; walk(it.sub); });
  if (R.outline) walk(R.outline);
  return best;
}

async function renderPdfPage() {
  if (!R?.pdf) return;
  const session = R;
  const page = await R.pdf.getPage(R.page);
  if (R !== session) return;
  const wrap = $('#pdf-view');
  const base = page.getViewport({ scale: 1 });
  const availW = wrap.clientWidth - 24, availH = wrap.clientHeight - 36;
  let scale = prefs.fit === 'width' ? Math.min(availW, 980) / base.width : Math.min(availW / base.width, availH / base.height);
  scale *= prefs.zoom;
  const dpr = window.devicePixelRatio || 1;
  const viewport = page.getViewport({ scale: scale * dpr });
  const canvas = $('#pdf-canvas');
  R.renderTask?.cancel();
  const off = document.createElement('canvas'); // render offscreen to avoid flashes
  off.width = viewport.width; off.height = viewport.height;
  R.renderTask = page.render({ canvas: off, canvasContext: off.getContext('2d'), viewport });
  try { await R.renderTask.promise; } catch (e) { if (e?.name === 'RenderingCancelledException') return; throw e; }
  if (R !== session) return;
  canvas.width = off.width; canvas.height = off.height;
  canvas.getContext('2d').drawImage(off, 0, 0);
  canvas.style.width = viewport.width / dpr + 'px';
  canvas.style.height = viewport.height / dpr + 'px';
  wrap.scrollTop = 0;
  const p = R.pages > 1 ? (R.page - 1) / (R.pages - 1) : 1;
  setProgress(p, `Page ${R.page} of ${R.pages}`);
  $('#r-chapter').textContent = pdfChapter(R.page) || R.book.author || '';
  saveSoon({ location: String(R.page), progress: p });
  updateBmToggle();
  if (R.page === R.pages) reachedEnd();
}

function pdfGoto(n) {
  n = Math.min(Math.max(n, 1), R.pages);
  if (n === R.page) return;
  R.page = n; renderPdfPage();
}

// ---------------------------------------------------------------- navigation
function next() { if (!R) return; R.rendition ? R.rendition.next() : pdfGoto(R.page + 1); }
function prev() { if (!R) return; R.rendition ? R.rendition.prev() : pdfGoto(R.page - 1); }
function onKey(e) {
  if (!R || e.target.matches?.('input, select, textarea')) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) { e.preventDefault?.(); next(); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) { e.preventDefault?.(); prev(); }
  else if (e.key === 'Escape') { if (panelsOpen()) closePanels(); else go('#/'); }
  else if (e.key.toLowerCase() === 'b' && !e.ctrlKey && !e.metaKey) toggleBookmark();
}
document.addEventListener('keydown', (e) => { if (!$('#reader').hidden) onKey(e); });
$('#r-next').addEventListener('click', next);
$('#r-prev').addEventListener('click', prev);
$('#r-back').addEventListener('click', () => go('#/'));
$('#r-complete').addEventListener('click', toggleComplete);
$('#finish-yes').addEventListener('click', toggleComplete);
$('#finish-no').addEventListener('click', () => ($('#finish-toast').hidden = true));

const slider = $('#r-slider');
slider.addEventListener('input', () => {
  const p = slider.value / 1000;
  slider.style.setProperty('--p', p * 100 + '%');
  if (R?.pdf) $('#r-pos').textContent = `Page ${Math.round(p * (R.pages - 1)) + 1} of ${R.pages}`;
});
slider.addEventListener('change', () => {
  if (!R) return;
  const p = slider.value / 1000;
  if (R.pdf) pdfGoto(Math.round(p * (R.pages - 1)) + 1);
  else if (R.locReady) R.rendition.display(R.epub.locations.cfiFromPercentage(p));
  else toast('Still measuring the book — try again in a moment');
});

$('#toc').addEventListener('click', (e) => {
  const a = e.target.closest('a'); if (!a) return;
  e.preventDefault();
  if (R?.rendition && a.dataset.href) R.rendition.display(a.dataset.href);
  else if (R?.pdf && a.dataset.page) pdfGoto(+a.dataset.page);
  closePanels();
});

let resizeT;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => R?.pdf && renderPdfPage(), 150); });

// ---------------------------------------------------------------- bookmarks
function currentBookmarkMatches() {
  if (!R) return [];
  if (R.pdf) return R.bookmarks.filter((b) => b.page === R.page);
  const loc = R.loc; if (!loc?.start) return [];
  const C = new ePub.CFI();
  return R.bookmarks.filter((b) => {
    try { return C.compare(b.cfi, loc.start.cfi) >= 0 && C.compare(b.cfi, loc.end.cfi) <= 0; } catch { return b.cfi === loc.start.cfi; }
  });
}
function updateBmToggle() {
  const on = currentBookmarkMatches().length > 0;
  const t = $('#r-bm-toggle');
  t.classList.toggle('on', on);
  t.title = on ? 'Remove bookmark (B)' : 'Bookmark this page (B)';
}

async function snippetEpub(cfi) {
  try {
    const range = await R.epub.getRange(cfi);
    const node = range.startContainer;
    const block = (node.nodeType === 3 ? node.parentElement : node).closest('p, li, blockquote, h1, h2, h3, div') || node.parentElement;
    let text = node.nodeType === 3 ? node.textContent.slice(range.startOffset) : '';
    if (text.trim().length < 60) text = block?.textContent || text;
    return text.replace(/\s+/g, ' ').trim().slice(0, 180);
  } catch { return ''; }
}
async function snippetPdf(n) {
  try {
    const tc = await (await R.pdf.getPage(n)).getTextContent();
    return tc.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim().slice(0, 180);
  } catch { return ''; }
}

async function toggleBookmark() {
  if (!R) return;
  const hits = currentBookmarkMatches();
  if (hits.length) {
    R.bookmarks = R.bookmarks.filter((b) => !hits.includes(b));
    toast('Bookmark removed');
  } else {
    const bm = { id: Math.random().toString(36).slice(2, 10), created: Date.now(), progress: R.progress };
    if (R.pdf) Object.assign(bm, { page: R.page, chapter: pdfChapter(R.page), text: await snippetPdf(R.page) });
    else {
      if (!R.loc?.start) return;
      Object.assign(bm, { cfi: R.loc.start.cfi, chapter: chapterFor(R.loc.start.href), text: await snippetEpub(R.loc.start.cfi) });
    }
    R.bookmarks.push(bm);
    R.bookmarks.sort((a, b) => (a.progress || 0) - (b.progress || 0));
    toast('Page bookmarked');
  }
  await patchBook(R.id, { bookmarks: R.bookmarks });
  updateBmToggle(); renderBookmarks();
}

function renderBookmarks() {
  const list = $('#bm-list');
  if (!R?.bookmarks.length) {
    list.innerHTML = `<li class="bm-empty">No bookmarks yet.<br>Press the ribbon icon or <b>B</b> to keep your place.</li>`;
    return;
  }
  list.innerHTML = R.bookmarks.map((b) => {
    const where = b.page ? `Page ${b.page}` : `${Math.round((b.progress || 0) * 100)}%`;
    const date = new Date(b.created).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return `<li data-bm="${b.id}"><div class="bm-ch"><span>${esc(b.chapter || where)}</span><em>${b.chapter ? where + ' · ' : ''}${date}</em></div>
      <p class="bm-txt">${esc(b.text || 'Bookmarked page')}</p>
      <button class="icon-btn bm-del" data-del="${b.id}" aria-label="Delete bookmark">${ICON.x}</button></li>`;
  }).join('');
}
$('#bm-list').addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    e.stopPropagation();
    R.bookmarks = R.bookmarks.filter((b) => b.id !== del.dataset.del);
    await patchBook(R.id, { bookmarks: R.bookmarks });
    renderBookmarks(); updateBmToggle();
    return;
  }
  const li = e.target.closest('[data-bm]'); if (!li) return;
  const bm = R.bookmarks.find((b) => b.id === li.dataset.bm);
  if (bm.page) pdfGoto(bm.page); else R.rendition.display(bm.cfi);
  closePanels();
});
$('#r-bm-toggle').addEventListener('click', toggleBookmark);

// ---------------------------------------------------------------- panels
function panelsOpen() { return $$('.drawer.open').length || !$('#settings').hidden; }
function closePanels() {
  $$('.drawer').forEach((d) => d.classList.remove('open'));
  $('#settings').hidden = true; $('#scrim').hidden = true;
}
function openDrawer(id) { closePanels(); $(id).classList.add('open'); $('#scrim').hidden = false; }
$('#r-toc-btn').addEventListener('click', () => openDrawer('#toc-drawer'));
$('#r-bm-list').addEventListener('click', () => { renderBookmarks(); openDrawer('#bm-drawer'); });
$('#r-settings-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  const open = $('#settings').hidden;
  closePanels();
  $('#settings').hidden = !open;
});
$('#settings').addEventListener('click', (e) => e.stopPropagation());
document.addEventListener('click', () => { if (!$('#settings').hidden) $('#settings').hidden = true; });
$('#scrim').addEventListener('click', closePanels);
$$('[data-close]').forEach((b) => b.addEventListener('click', closePanels));

$('#themes').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; prefs.theme = b.dataset.theme; savePrefs(); syncSettingsUI(); restyleEpub(); });
$('#fonts').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; prefs.font = b.dataset.font; savePrefs(); syncSettingsUI(); restyleEpub(); });
$('#spacing').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; prefs.lh = b.dataset.lh; savePrefs(); syncSettingsUI(); restyleEpub(); });
$('#fs-down').addEventListener('click', () => { prefs.size = Math.max(70, prefs.size - 10); savePrefs(); syncSettingsUI(); restyleEpub(); });
$('#fs-up').addEventListener('click', () => { prefs.size = Math.min(200, prefs.size + 10); savePrefs(); syncSettingsUI(); restyleEpub(); });
$('#layout').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b || b.dataset.flow === prefs.flow) return;
  prefs.flow = b.dataset.flow; savePrefs(); syncSettingsUI();
  if (R?.rendition) { const id = R.id; await closeReader(); await openReader(id); }
});
$('#pdf-fit').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; prefs.fit = b.dataset.fit; prefs.zoom = 1; savePrefs(); syncSettingsUI(); renderPdfPage(); });
$('#z-down').addEventListener('click', () => { prefs.zoom = Math.max(0.5, +(prefs.zoom - 0.1).toFixed(2)); savePrefs(); syncSettingsUI(); renderPdfPage(); });
$('#z-up').addEventListener('click', () => { prefs.zoom = Math.min(3, +(prefs.zoom + 0.1).toFixed(2)); savePrefs(); syncSettingsUI(); renderPdfPage(); });

// ---------------------------------------------------------------- boot
syncSettingsUI();
await loadLibrary();
route();
