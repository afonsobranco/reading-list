import * as C from './core.js';
import * as DB from './db.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const K = { books: 'reading-list-books', settings: 'reading-list-settings', theme: 'reading-list-theme', ui: 'reading-list-ui' };
const dfmt = new Intl.DateTimeFormat('pt-PT', { day: '2-digit', month: '2-digit', year: 'numeric' });
const fdate = s => { const d = C.parseYmd(s); return d ? dfmt.format(d) : ''; };
const num = (n, d = 0) => (+n).toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: 0 });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const sync = () => window.TunaSync;

/* ---------- State ---------- */
function readJson(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch (e) { return d; } }
let books = (readJson(K.books, []) || []).map(C.normalizeBook);
let settings = C.normalizeSettings(readJson(K.settings, null));
const ui = Object.assign({ tab: 'library', shelf: 'all', sort: 'recent', filter: '', q: '' }, readJson(K.ui, {}));
ui.q = '';
const coverUrls = new Map();
const byId = id => books.find(b => b.id === id);

function writeBooks() {
  try { localStorage.setItem(K.books, JSON.stringify(books)); $('#storage-banner').hidden = true; return true; }
  catch (e) { $('#storage-banner-text').textContent = "Couldn't save: this browser's storage is full or blocked. Export a backup from Settings."; $('#storage-banner').hidden = false; return false; }
}
/** Every save path ends here (or in saveSettings): store, tell Tuna Sync, repaint. */
function save() { writeBooks(); sync()?.changed(); render(); }
function saveSettings() { try { localStorage.setItem(K.settings, JSON.stringify(settings)); } catch (e) {} sync()?.changed(); render(); }
function saveUi() { try { localStorage.setItem(K.ui, JSON.stringify({ tab: ui.tab, shelf: ui.shelf, sort: ui.sort, filter: ui.filter })); } catch (e) {} }
const touch = b => { b.updated = new Date().toISOString(); };

/* ---------- Covers ---------- */
async function loadCoverUrls() {
  for (const u of coverUrls.values()) URL.revokeObjectURL(u);
  coverUrls.clear();
  try { for (const c of await DB.allCovers()) if (c.blob) coverUrls.set(c.id, URL.createObjectURL(c.blob)); } catch (e) {}
}
async function setCover(id, blob) {
  if (coverUrls.has(id)) { URL.revokeObjectURL(coverUrls.get(id)); coverUrls.delete(id); }
  if (blob) { await DB.putCover(id, blob); coverUrls.set(id, URL.createObjectURL(blob)); }
  else await DB.delCover(id);
}
function coverHtml(b, cls = '') {
  const u = coverUrls.get(b.id);
  return `<span class="cover ${cls}" aria-hidden="true">${u ? `<img src="${u}" alt="" loading="lazy">` : `<span class="ph">${esc(b.title.slice(0, 60))}</span>`}</span>`;
}
/** Resize to at most 360×540, JPEG. Keeps covers small for IndexedDB and Drive. */
async function shrink(blob) {
  const bmp = await createImageBitmap(blob);
  const s = Math.min(1, 360 / bmp.width, 540 / bmp.height);
  if (bmp.width < 20 || bmp.height < 20) throw new Error('too small');
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close?.();
  return new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('encode'))), 'image/jpeg', 0.85));
}
async function fetchCover(url) {
  if (!url) return null;
  try {
    const r = await fetch(url, { mode: 'cors', credentials: 'omit' });
    if (!r.ok) return null;
    const b = await r.blob();
    if (!b.type.startsWith('image/') || b.size < 800) return null;
    return await shrink(b);
  } catch (e) { return null; }
}

/* ---------- Dialogs (each one is a history entry, so Back closes it) ---------- */
const stack = []; const waiters = [];
function openDialog(d) { if (d.open) return; d.showModal(); stack.push(d); history.pushState({ rl: stack.length }, ''); }
function closeTop() { const d = stack.pop(); if (d) { d.close(); onClosed(d); } }
window.addEventListener('popstate', () => { closeTop(); const w = waiters.shift(); if (w) w(); });
function closeDialog() {
  return new Promise(r => {
    if (!stack.length) return r();
    let done = false; const fin = () => { if (!done) { done = true; r(); } };
    waiters.push(fin); history.back();
    setTimeout(() => { if (!done) { const i = waiters.indexOf(fin); if (i >= 0) waiters.splice(i, 1); closeTop(); fin(); } }, 800);
  });
}
async function closeAll() { while (stack.length) await closeDialog(); }
$$('dialog').forEach(d => d.addEventListener('cancel', e => { e.preventDefault(); if (stack[stack.length - 1] === d) closeDialog(); }));
document.addEventListener('click', e => { if (e.target.closest('[data-close]')) closeDialog(); });
function onClosed(d) {
  if (d.id === 'scan-dlg') stopCamera();
  if (d.id === 'book-dlg') { flushReview(); curId = null; }
  if (d.id === 'add-dlg') abortLookup();
}

/* ---------- Toast ---------- */
let toastTimer;
function toast(text, action, fn) {
  const t = $('#toast'), b = $('#toast-btn');
  $('#toast-text').textContent = text;
  b.hidden = !action; b.textContent = action || ''; b.onclick = () => { t.hidden = true; fn?.(); };
  const host = stack[stack.length - 1] || document.body; if (t.parentElement !== host) host.appendChild(t);
  t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, action ? 7000 : 3200);
}

/* ---------- Render: library ---------- */
const shelfOrder = ['all', 'reading', 'want', 'read', 'abandoned'];
function progressText(b) {
  const t = C.progressTotal(b);
  if (b.mode === 'percent') return `${num(b.progress)}%`;
  if (b.mode === 'minutes') return t ? `${num(b.progress)} of ${num(t)} min` : `${num(b.progress)} min`;
  return t ? `p. ${num(b.progress)} of ${num(t)}` : `p. ${num(b.progress)}`;
}
const quickSteps = b => (b.mode === 'percent' ? [5, 10] : b.mode === 'minutes' ? [15, 30] : [10, 25]);
const stepLabel = (b, n) => (b.mode === 'percent' ? `+${n}%` : b.mode === 'minutes' ? `+${n} min` : `+${n} pages`);
function render() {
  const has = books.length > 0;
  $('#empty').hidden = has; $('#library').hidden = !has;
  for (const t of ['library', 'quotes', 'stats']) { $('#view-' + t).hidden = ui.tab !== t; $('#tab-' + t).setAttribute('aria-selected', String(ui.tab === t)); }
  if (ui.tab === 'library') renderLibrary();
  if (ui.tab === 'quotes') renderQuotes();
  if (ui.tab === 'stats') renderStats();
  if (curId && $('#book-dlg').open) renderBook();
  $('#tag-list').innerHTML = allTags().map(t => `<option value="${esc(t)}">`).join('');
}
const allTags = () => [...new Set(books.flatMap(b => b.tags))].sort((a, b) => a.localeCompare(b, 'pt'));
function renderLibrary() {
  if (!books.length) return;
  const reading = C.sortBooks(books.filter(b => b.shelf === 'reading'), 'recent');
  $('#now-wrap').hidden = !reading.length;
  const st = C.streaks(books);
  $('#streak-mini').textContent = st.current ? `${st.current}-day streak${st.readToday ? '' : ' · read today to keep it'}` : '';
  $('#now').innerHTML = reading.map(b => {
    const f = C.fraction(b);
    return `<div class="card">${coverHtml(b)}<div class="meta">
      <button type="button" class="t" data-open="${b.id}">${esc(b.title)}</button>
      <div class="bar" role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(f * 100)}"><i style="width:${f * 100}%"></i></div>
      <div class="p">${progressText(b)}${C.progressTotal(b) && b.mode !== 'percent' ? ` · ${Math.round(f * 100)}%` : ''}</div>
      <div class="quick"><button type="button" class="btn small" data-quick="${b.id}" data-n="${quickSteps(b)[0]}" aria-label="${stepLabel(b, quickSteps(b)[0])} for ${esc(b.title)}">${stepLabel(b, quickSteps(b)[0])}</button><button type="button" class="btn small ghost" data-open="${b.id}">Update</button></div>
    </div></div>`;
  }).join('');
  const counts = Object.fromEntries(shelfOrder.map(s => [s, s === 'all' ? books.length : books.filter(b => b.shelf === s).length]));
  $('#shelves').innerHTML = shelfOrder.map(s => `<button type="button" class="chip" data-shelf="${s}" aria-pressed="${ui.shelf === s}">${s === 'all' ? 'All' : C.SHELVES[s]}<span class="n">${counts[s]}</span></button>`).join('');
  $('#sort').innerHTML = Object.entries(C.SORTS).map(([k, v]) => `<option value="${k}"${ui.sort === k ? ' selected' : ''}>${v}</option>`).join('');
  const tags = allTags();
  if (ui.filter.startsWith('t:') && !tags.includes(ui.filter.slice(2))) ui.filter = '';
  $('#tag').innerHTML = `<option value="">All tags &amp; formats</option><optgroup label="Format">${Object.entries(C.FORMATS).map(([k, v]) => `<option value="f:${k}">${v}</option>`).join('')}</optgroup>${tags.length ? `<optgroup label="Tags">${tags.map(t => `<option value="t:${esc(t)}">#${esc(t)}</option>`).join('')}</optgroup>` : ''}`;
  $('#tag').value = ui.filter;
  const list = C.sortBooks(C.filterBooks(books, { q: ui.q, shelf: ui.shelf, tag: ui.filter.startsWith('t:') ? ui.filter.slice(2) : '', format: ui.filter.startsWith('f:') ? ui.filter.slice(2) : '' }), ui.sort);
  $('#count').textContent = list.length === books.length ? `${books.length} book${books.length === 1 ? '' : 's'}` : `${list.length} of ${books.length}`;
  $('#list').innerHTML = list.map(rowHtml).join('');
  $('#list-none').hidden = list.length > 0;
}
function rowHtml(b) {
  const bits = [];
  if (ui.shelf === 'all' || ui.shelf !== b.shelf) bits.push(`<span class="badge ${b.shelf}">${C.SHELVES[b.shelf]}</span>`);
  if (b.rating) bits.push(`<span class="stars" style="--v:${b.rating}" role="img" aria-label="${num(b.rating, 1)} of 5 stars"></span>`);
  if (b.shelf === 'reading') bits.push(`<span>${Math.round(C.fraction(b) * 100)}%</span>`);
  if (b.shelf === 'read' && b.finished) bits.push(`<span>${fdate(b.finished)}</span>`);
  if (b.format !== 'paper') bits.push(`<span>${C.FORMATS[b.format]}</span>`);
  if (b.own === 'borrowed') bits.push(`<span>Borrowed${b.borrowedFrom ? ' from ' + esc(b.borrowedFrom) : ''}</span>`);
  if (b.own === 'library') bits.push('<span>Library</span>');
  if (b.quotes.length) bits.push(`<span>${b.quotes.length} quote${b.quotes.length === 1 ? '' : 's'}</span>`);
  return `<button type="button" class="brow" data-open="${b.id}">${coverHtml(b)}<span class="meta"><span class="t">${esc(b.title)}</span><span class="a">${esc(b.author || 'Unknown author')}</span><span class="s">${bits.join('')}</span></span></button>`;
}

/* ---------- Render: quotes ---------- */
function quoteHtml(x, book, withBook) {
  const src = withBook ? `<span><b>${esc(book.title)}</b>${book.author ? ' · ' + esc(book.author) : ''}${x.page ? ` · p. ${x.page}` : ''}</span>` : `<span>${x.kind === 'note' ? 'Note' : 'Quote'}${x.page ? ` · p. ${x.page}` : ''}</span>`;
  return `<div class="quote ${x.kind}"><blockquote>${esc(x.text)}</blockquote><div class="src">${src}
    ${withBook ? `<button type="button" class="icon-btn" data-open="${book.id}" aria-label="Open ${esc(book.title)}" title="Open book"><svg class="i" aria-hidden="true"><use href="#i-book"/></svg></button>` : `<button type="button" class="icon-btn" data-qedit="${x.id}" aria-label="Edit" title="Edit"><svg class="i" aria-hidden="true"><use href="#i-edit"/></svg></button><button type="button" class="icon-btn" data-qdel="${x.id}" aria-label="Delete" title="Delete"><svg class="i" aria-hidden="true"><use href="#i-trash"/></svg></button>`}
    <button type="button" class="icon-btn" data-qshare="${book.id}|${x.id}" aria-label="Share" title="Share"><svg class="i" aria-hidden="true"><use href="#i-share"/></svg></button></div></div>`;
}
function renderQuotes() {
  const q = $('#qq').value;
  const list = C.allQuotes(books, q);
  $('#quotes').innerHTML = list.map(x => quoteHtml(x, byId(x.bookId), true)).join('');
  const none = $('#quotes-none'); none.hidden = list.length > 0;
  none.textContent = q ? 'No quotes or notes match.' : 'No quotes yet. Open a book and add a passage you liked; they all collect here.';
}
async function shareQuote(key) {
  const [bid, qid] = key.split('|'); const b = byId(bid); const x = b?.quotes.find(q => q.id === qid); if (!x) return;
  const text = C.quoteShareText(x, b);
  if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text); toast('Quote copied'); } catch (e) { toast("Couldn't copy the quote"); }
}

/* ---------- Render: stats ---------- */
const thisYear = () => new Date().getFullYear();
let statsYear = thisYear();
function renderStats() {
  const years = [...new Set([thisYear(), ...books.filter(b => b.finished).map(b => +b.finished.slice(0, 4)), ...Object.keys(settings.goals).map(Number)])].sort((a, b) => b - a);
  $('#year').innerHTML = years.map(y => `<option${y === statsYear ? ' selected' : ''}>${y}</option>`).join('');
  $('#stats-title').textContent = statsYear === thisYear() ? 'This year' : `${statsYear}`;
  const sum = C.yearSummary(books, statsYear);
  const g = settings.goals[statsYear] || { books: 0, pages: 0 };
  const row = (done, goal, unit) => {
    const p = C.goalProgress(done, goal, statsYear);
    if (!p) return '';
    const diff = Math.round(p.diff);
    const pace = statsYear < thisYear() ? (done >= goal ? 'Goal reached' : `Finished ${num(goal - done)} short`) : done >= goal ? 'Goal reached — well done!' : diff > 0 ? `${num(diff)} ahead of schedule` : diff < 0 ? `${num(-diff)} behind schedule` : 'On track';
    return `<div class="goal-row"><div class="top"><span><span class="big">${num(done)}</span> / ${num(goal)} ${unit}</span><span class="muted">${Math.round(p.pct * 100)}%</span></div>
      <div class="bar" role="progressbar" aria-label="${unit} goal" aria-valuemin="0" aria-valuemax="${goal}" aria-valuenow="${done}"><i style="width:${p.pct * 100}%"></i>${statsYear === thisYear() ? `<span class="exp" style="left:${Math.min(100, p.expected / goal * 100)}%" title="Where you'd be at an even pace"></span>` : ''}</div>
      <div class="sub">${pace}${done < goal && statsYear >= thisYear() ? ` · ${num(p.left)} to go` : ''}</div></div>`;
  };
  const rows = row(sum.books, g.books, 'books') + row(sum.pages, g.pages, 'pages');
  $('#goal-card').innerHTML = `<h2>Goal for ${statsYear}</h2>${rows || `<p class="muted small-t" style="margin:0">Set a reading goal for the year: a number of books, pages, or both.</p>`}
    <div class="goal-set"><div><label class="label" for="goal-books">Books goal</label><input class="field" id="goal-books" type="number" inputmode="numeric" min="0" step="1" value="${g.books || ''}" placeholder="e.g. 24"></div>
    <div><label class="label" for="goal-pages">Pages goal</label><input class="field" id="goal-pages" type="number" inputmode="numeric" min="0" step="100" value="${g.pages || ''}" placeholder="optional"></div></div>`;
  const st = C.streaks(books);
  $('#streak-card').innerHTML = `<h2>Reading streak</h2><div class="kpis"><div class="kpi"><b>${st.current}</b><span>day${st.current === 1 ? '' : 's'} now</span></div><div class="kpi"><b>${st.longest}</b><span>longest</span></div><div class="kpi"><b>${st.days}</b><span>reading days</span></div></div>
    <p class="muted small-t" style="margin:10px 0 0">${st.readToday ? 'You logged reading today.' : st.current ? 'Log a few pages today to keep your streak going.' : 'Update a book’s progress on any day to start a streak.'}</p>`;
  const months = C.perMonth(books, statsYear);
  const key = settings.chart;
  $('#chart-card').innerHTML = `<h2><span>${key === 'pages' ? 'Pages' : 'Books'} per month</span><span class="seg" role="group" aria-label="Chart shows"><button type="button" data-chart="books" aria-pressed="${key === 'books'}">Books</button><button type="button" data-chart="pages" aria-pressed="${key === 'pages'}">Pages</button></span></h2>${chartSvg(months.map(m => m[key]), key)}`;
  const s = sum;
  $('#review-card').innerHTML = `<h2>Year in review</h2>${s.books ? `<p class="small-t muted" style="margin:0">${num(s.books)} book${s.books === 1 ? '' : 's'} · ${num(s.pages)} pages${s.avgRating ? ` · average ${num(s.avgRating, 1)} ★` : ''}${s.longest ? ` · longest: ${esc(s.longest.title)} (${num(s.longest.pages)} p.)` : ''}</p>
    <ol class="review-list">${s.list.map(b => `<li><button type="button" data-open="${b.id}">${coverHtml(b)}<span class="meta"><b>${esc(b.title)}</b><span class="muted">${fdate(b.finished)}${b.author ? ' · ' + esc(b.author) : ''}</span></span>${b.rating ? `<span class="stars" style="--v:${b.rating}" role="img" aria-label="${num(b.rating, 1)} of 5 stars"></span>` : ''}</button></li>`).join('')}</ol>`
    : `<p class="muted small-t" style="margin:0">No books finished in ${statsYear} yet. Books you mark as read show up here.</p>`}`;
}
function chartSvg(vals, key) {
  const W = 340, H = 172, top = 20, base = 146, slot = (W - 8) / 12, bw = Math.min(18, slot - 6);
  const max = Math.max(1, ...vals);
  const short = v => (v >= 10000 ? num(v / 1000, 0) + 'k' : v >= 1000 ? num(v / 1000, 1) + 'k' : num(v));
  const cur = statsYear === thisYear() ? new Date().getMonth() : -1;
  const bars = vals.map((v, i) => {
    const h = v ? Math.max(2, (base - top) * v / max) : 0; const x = 4 + i * slot + (slot - bw) / 2;
    return `${h ? `<rect class="bar-r${i === cur ? ' now' : ''}" x="${x.toFixed(1)}" y="${(base - h).toFixed(1)}" width="${bw}" height="${h.toFixed(1)}" rx="3"/>` : ''}${v ? `<text class="val" x="${(x + bw / 2).toFixed(1)}" y="${(base - h - 5).toFixed(1)}" text-anchor="middle">${short(v)}</text>` : ''}<text class="lbl" x="${(x + bw / 2).toFixed(1)}" y="${base + 16}" text-anchor="middle">${MONTHS[i][0]}</text>`;
  }).join('');
  const label = `${key === 'pages' ? 'Pages' : 'Books'} per month in ${statsYear}: ` + vals.map((v, i) => `${MONTHS[i]} ${v}`).join(', ');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}"><line class="base" x1="4" x2="${W - 4}" y1="${base + .5}" y2="${base + .5}"/>${bars}</svg>`;
}

/* ---------- Book dialog ---------- */
let curId = null, qEditId = null, qKind = 'quote';
function openBook(id) { curId = id; qEditId = null; $('#qt-form').reset(); setQKind('quote'); renderBook(); openDialog($('#book-dlg')); $('#book-dlg .dlg-body').scrollTop = 0; }
function renderBook() {
  const b = byId(curId); if (!b) { if ($('#book-dlg').open) closeDialog(); return; }
  $('#bk-title').textContent = C.SHELVES[b.shelf];
  $('#bk-cover').outerHTML = coverHtml(b, 'lg').replace('class="cover lg"', 'class="cover lg" id="bk-cover"');
  $('#bk-name').textContent = b.title;
  $('#bk-author').textContent = b.author || 'Unknown author';
  $('#bk-detail').textContent = [b.pages && `${num(b.pages)} pages`, b.format === 'audio' && b.minutes && `${Math.floor(b.minutes / 60)} h ${b.minutes % 60} min`, b.year, C.FORMATS[b.format]].filter(Boolean).join(' · ');
  $('#bk-shelf').innerHTML = Object.entries(C.SHELVES).map(([k, v]) => `<button type="button" data-setshelf="${k}" aria-pressed="${b.shelf === k}">${k === 'want' ? 'Want' : v}</button>`).join('');
  const f = C.fraction(b);
  $('#bk-bar').style.width = f * 100 + '%';
  const prog = $('#bk-prog'); if (document.activeElement !== prog) prog.value = b.progress || '';
  const t = C.progressTotal(b);
  prog.max = t || '';
  $('#bk-prog-label').textContent = b.mode === 'percent' ? 'Percent read' : b.mode === 'minutes' ? 'Minutes listened' : 'Current page';
  $('#bk-of').textContent = b.mode === 'percent' ? '%' : t ? `of ${num(t)} ${b.mode === 'minutes' ? 'min' : ''}` : b.mode === 'minutes' ? 'min' : 'pages';
  $('#bk-mode').value = b.mode;
  $('#bk-quick').innerHTML = quickSteps(b).map(n => `<button type="button" class="btn small" data-step="${n}">${stepLabel(b, n)}</button>`).join('') + (b.shelf !== 'read' ? '<button type="button" class="btn small ghost" data-finish>Finished it</button>' : '');
  const p = C.pace(b);
  const unit = b.mode === 'percent' ? '% a day' : b.mode === 'minutes' ? 'min a day' : 'pages a day';
  $('#bk-pace').innerHTML = b.shelf === 'read' ? (b.started && b.finished ? `Read in ${num(C.daysBetween(b.started, b.finished) + 1)} day${C.daysBetween(b.started, b.finished) ? 's' : ''}${b.pages && C.daysBetween(b.started, b.finished) >= 0 ? ` · ${num(b.pages / (C.daysBetween(b.started, b.finished) + 1), 1)} pages a day` : ''}.` : 'Read.')
    : p.perDay ? `${num(p.perDay, 1)} ${unit} since you started${p.finish ? ` · at this pace you'll finish around <b>${fdate(p.finish)}</b> (${p.daysLeft ? `in ${num(p.daysLeft)} day${p.daysLeft === 1 ? '' : 's'}` : 'today'})` : t ? '' : b.mode === 'minutes' ? '. Add the length in minutes to estimate a finish date.' : '. Add the page count to estimate a finish date.'}.`
    : b.shelf === 'want' ? 'Log your first page to start tracking.' : '';
  $('#bk-started').value = b.started; $('#bk-finished').value = b.finished;
  $('#bk-started').max = C.ymd(); $('#bk-finished').max = C.ymd();
  if (document.activeElement !== $('#bk-rating')) $('#bk-rating').value = b.rating;
  showRating(b.rating);
  if (document.activeElement !== $('#bk-review')) $('#bk-review').value = b.review;
  $('#bk-quotes').innerHTML = [...b.quotes].sort((a, c) => (a.page ?? 1e9) - (c.page ?? 1e9) || a.created.localeCompare(c.created)).map(x => quoteHtml(x, b, false)).join('') || '<p class="muted small-t" style="margin:0">No quotes or notes yet.</p>';
  const own = { owned: 'Owned', borrowed: 'Borrowed' + (b.borrowedFrom ? ' from ' + b.borrowedFrom : ''), library: 'From the library' }[b.own];
  const kv = [['ISBN', b.isbn && C.formatIsbn13(b.isbn)], ['Publisher', b.publisher], ['Year', b.year], ['Pages', b.pages && num(b.pages)], ['Length', b.minutes && `${num(b.minutes)} min`], ['Format', C.FORMATS[b.format]], ['Copy', own], ['Tags', b.tags.map(t => '#' + t).join(' ')], ['Added', fdate(b.created.slice(0, 10))],
    ['Source', b.olKey ? `<a href="https://openlibrary.org${esc(b.olKey)}" target="_blank" rel="noopener">Open Library</a>` : { google: 'Google Books', goodreads: 'Goodreads import', manual: 'Entered by hand', openlibrary: 'Open Library' }[b.source]]];
  $('#bk-kv').innerHTML = kv.filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${k === 'Source' ? v : esc(v)}</dd>`).join('');
}
function showRating(v) { $('#bk-stars').style.setProperty('--v', v); $('#bk-rating-t').textContent = +v ? `${num(v, 1)} / 5` : 'Not rated'; $('#bk-rating').setAttribute('aria-valuetext', +v ? `${num(v, 1)} of 5 stars` : 'Not rated'); }
const cur = () => byId(curId);
function progress(value) {
  const b = cur(); const was = b.shelf;
  C.setProgress(b, value); touch(b); save();
  const t = C.progressTotal(b);
  if (t && b.progress >= t && b.shelf !== 'read') toast('Reached the end.', 'Mark as read', () => { C.markRead(b); touch(b); save(); });
  else if (was === 'want') toast('Moved to Reading');
}
$('#bk-prog').addEventListener('change', e => progress(e.target.value));
$('#bk-quick').addEventListener('click', e => {
  const s = e.target.closest('[data-step]'); if (s) return progress((cur().progress || 0) + +s.dataset.step);
  if (e.target.closest('[data-finish]')) { const b = cur(); C.markRead(b); touch(b); save(); toast('Marked as read'); }
});
$('#bk-mode').addEventListener('change', e => {
  const b = cur(); const f = C.progressTotal(b) ? C.fraction(b) : null; b.mode = e.target.value;
  const t = C.progressTotal(b); b.progress = f != null && t ? Math.round(f * t) : 0;
  if (b.mode === 'minutes' && b.format === 'paper') b.format = 'audio';
  b.log = b.log.length ? [{ d: C.ymd(), v: b.progress }] : []; touch(b); save();
  if (b.mode === 'minutes' && !b.minutes) toast('Add the length in minutes under Edit details.');
});
$('#bk-shelf').addEventListener('click', e => {
  const k = e.target.closest('[data-setshelf]')?.dataset.setshelf; const b = cur(); if (!k || k === b.shelf) return;
  if (k === 'read') C.markRead(b);
  else { b.shelf = k; if (k === 'reading' && !b.started) b.started = C.ymd(); if (k !== 'read' && b.finished && k !== 'abandoned') b.finished = ''; }
  touch(b); save();
});
for (const id of ['bk-started', 'bk-finished']) $('#' + id).addEventListener('change', e => {
  const b = cur(); const v = C.parseYmd(e.target.value) ? e.target.value : '';
  if (id === 'bk-started') b.started = v; else { b.finished = v; if (v && b.shelf !== 'read' && b.shelf !== 'abandoned') C.markRead(b); }
  if (b.started && b.finished && b.finished < b.started) { toast('The finish date is before the start date.'); }
  touch(b); save();
});
$('#bk-rating').addEventListener('input', e => showRating(e.target.value));
$('#bk-rating').addEventListener('change', e => { const b = cur(); b.rating = +e.target.value; touch(b); save(); });
let reviewTimer = null;
$('#bk-review').addEventListener('input', () => { clearTimeout(reviewTimer); reviewTimer = setTimeout(flushReview, 900); });
function flushReview() { clearTimeout(reviewTimer); reviewTimer = null; const b = cur(); if (b && $('#bk-review').value !== b.review) { b.review = $('#bk-review').value; touch(b); save(); } }
function setQKind(k) { qKind = k; $$('#qt-kind button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.kind === k))); }
$('#qt-kind').addEventListener('click', e => { const k = e.target.closest('[data-kind]')?.dataset.kind; if (k) setQKind(k); });
$('#qt-form').addEventListener('submit', e => {
  e.preventDefault();
  const b = cur(); const text = $('#qt-text').value.trim(); if (!text) { $('#qt-text').focus(); return; }
  const page = +$('#qt-page').value || null;
  if (qEditId) Object.assign(b.quotes.find(q => q.id === qEditId) || {}, { text, page, kind: qKind });
  else b.quotes.push({ id: C.uid(), kind: qKind, text, page, created: new Date().toISOString() });
  toast(qEditId ? 'Saved' : qKind === 'note' ? 'Note added' : 'Quote added');
  qEditId = null; $('#qt-form').reset(); $('#qt-save').textContent = 'Add'; $('#qt-cancel').hidden = true;
  touch(b); save();
});
$('#qt-cancel').onclick = () => { qEditId = null; $('#qt-form').reset(); $('#qt-save').textContent = 'Add'; $('#qt-cancel').hidden = true; };
$('#bk-quotes').addEventListener('click', e => {
  const b = cur(); const ed = e.target.closest('[data-qedit]'), del = e.target.closest('[data-qdel]');
  if (ed) { const q = b.quotes.find(x => x.id === ed.dataset.qedit); qEditId = q.id; $('#qt-text').value = q.text; $('#qt-page').value = q.page || ''; setQKind(q.kind); $('#qt-save').textContent = 'Save'; $('#qt-cancel').hidden = false; $('#qt-text').focus(); }
  if (del) {
    const i = b.quotes.findIndex(x => x.id === del.dataset.qdel); const [q] = b.quotes.splice(i, 1); touch(b); save();
    toast(q.kind === 'note' ? 'Note deleted' : 'Quote deleted', 'Undo', () => { const bb = byId(b.id); if (bb) { bb.quotes.splice(i, 0, q); touch(bb); save(); } });
  }
});
$('#bk-edit').onclick = () => openEdit(cur());

/* ---------- Add / edit ---------- */
let draft = null; // { book (existing or null), fields, cover: undefined (unchanged) | Blob | null (remove), coverUrl }
const shelfOpts = () => Object.entries(C.SHELVES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
$('#ed-shelf').innerHTML = shelfOpts();
$('#ed-format').innerHTML = Object.entries(C.FORMATS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
function openEdit(book, prefill = {}) {
  const f = book ? { ...book } : { shelf: 'want', format: 'paper', ...prefill };
  draft = { book, cover: undefined, token: {} };
  $('#edit-title').textContent = book ? 'Edit details' : 'New book';
  $('#ed-title').value = f.title || ''; $('#ed-author').value = f.author || '';
  $('#ed-shelf').value = f.shelf || 'want'; $('#ed-format').value = f.format || 'paper';
  $('#ed-pages').value = f.pages || ''; $('#ed-minutes').value = f.minutes || '';
  $('#ed-isbn').value = f.isbn ? C.formatIsbn13(f.isbn) : ''; $('#ed-year').value = f.year || '';
  $('#ed-publisher').value = f.publisher || ''; $('#ed-own').value = f.own || ''; $('#ed-from').value = f.borrowedFrom || '';
  $('#ed-tags').value = (f.tags || []).join(', ');
  $('#ed-source').textContent = !book && f.source === 'openlibrary' ? 'Details from Open Library. Check them against your copy.' : !book && f.source === 'google' ? 'Details from Google Books. Check them against your copy.' : '';
  $('#ed-delete').hidden = !book; $('#ed-isbn-msg').innerHTML = ''; $('#ed-cover-msg').innerHTML = ''; $('#ed-title').removeAttribute('aria-invalid');
  draft.meta = { source: f.source || 'manual', olKey: f.olKey || null };
  edUpdate(); edCoverPreview(book && coverUrls.get(book.id));
  openDialog($('#edit-dlg'));
  if (!book && f.coverUrl) loadDraftCover(f.coverUrl, f.isbn);
  else if (!book && f.isbn && !f.coverUrl) loadDraftCover(C.olCoverByIsbn(f.isbn), null);
}
function edUpdate() {
  const audio = $('#ed-format').value === 'audio';
  $('#ed-minutes-wrap').hidden = !audio;
  $('#ed-from-wrap').hidden = $('#ed-own').value !== 'borrowed';
}
$('#ed-format').addEventListener('change', edUpdate); $('#ed-own').addEventListener('change', edUpdate);
function edCoverPreview(url) {
  const t = $('#ed-title').value || 'Cover';
  $('#ed-cover').innerHTML = url ? `<img src="${url}" alt="Cover preview">` : `<span class="ph">${esc(t.slice(0, 60))}</span>`;
  $('#ed-cover-rm').hidden = !url;
}
let draftUrl = null;
function setDraftCover(blob) {
  if (draftUrl) URL.revokeObjectURL(draftUrl);
  draftUrl = blob ? URL.createObjectURL(blob) : null;
  draft.cover = blob; edCoverPreview(draftUrl);
}
async function loadDraftCover(url, isbn) {
  const tok = draft.token; $('#ed-cover-msg').innerHTML = '<p class="fhint">Fetching the cover…</p>';
  let blob = await fetchCover(url);
  if (!blob && isbn) blob = await fetchCover(C.olCoverByIsbn(isbn));
  if (tok !== draft?.token) return;
  $('#ed-cover-msg').innerHTML = blob ? '' : '<p class="fhint">No cover found online. You can take a photo of your copy.</p>';
  if (blob) setDraftCover(blob);
}
$('#ed-cover-file').addEventListener('change', async e => {
  const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
  try { setDraftCover(await shrink(file)); $('#ed-cover-msg').innerHTML = ''; } catch (err) { $('#ed-cover-msg').innerHTML = '<div class="msg err">That image couldn’t be read. Try another photo.</div>'; }
});
$('#ed-cover-rm').onclick = () => setDraftCover(null);
$('#ed-cover-fetch').onclick = async () => {
  const isbn = C.toIsbn13($('#ed-isbn').value);
  if (isbn) return loadDraftCover(C.olCoverByIsbn(isbn), null);
  const q = [$('#ed-title').value, $('#ed-author').value].join(' ').trim(); if (q.length < 3) { $('#ed-cover-msg').innerHTML = '<p class="fhint">Type the title first.</p>'; return; }
  $('#ed-cover-msg').innerHTML = '<p class="fhint">Searching Open Library…</p>';
  try { const r = await C.searchBooks(q); const hit = r.results.find(x => x.coverUrl); if (hit) return loadDraftCover(hit.coverUrl, null); } catch (e) {}
  $('#ed-cover-msg').innerHTML = '<p class="fhint">No cover found online. You can take a photo of your copy.</p>';
};
$('#ed-isbn').addEventListener('change', e => {
  const v = e.target.value.trim(); const ok = !v || C.toIsbn13(v);
  e.target.setAttribute('aria-invalid', String(!ok));
  $('#ed-isbn-msg').innerHTML = ok ? '' : '<div class="msg warn">This ISBN doesn’t check out (a digit may be wrong). It will be saved as typed.</div>';
  if (ok && v) e.target.value = C.formatIsbn13(C.toIsbn13(v));
});
$('#edit-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!draft || !$('#edit-dlg').open) return;
  const title = $('#ed-title').value.trim();
  if (!title) { $('#ed-title').setAttribute('aria-invalid', 'true'); $('#ed-title').focus(); return; }
  const fields = { title, author: $('#ed-author').value, shelf: $('#ed-shelf').value, format: $('#ed-format').value, pages: $('#ed-pages').value, minutes: $('#ed-minutes').value,
    isbn: $('#ed-isbn').value, year: $('#ed-year').value, publisher: $('#ed-publisher').value, own: $('#ed-own').value, borrowedFrom: $('#ed-own').value === 'borrowed' ? $('#ed-from').value : '', tags: $('#ed-tags').value };
  let b = draft.book && byId(draft.book.id);
  const isNew = !b;
  if (isNew) {
    b = C.newBook({ ...fields, ...draft.meta });
    if (b.format === 'audio') b.mode = 'minutes';
    if (b.shelf === 'reading') b.started = C.ymd();
    if (b.shelf === 'read') C.markRead(b);
    books.push(b);
  } else {
    const wasShelf = b.shelf;
    Object.assign(b, C.normalizeBook({ ...b, ...fields }));
    if (b.shelf !== wasShelf) { if (b.shelf === 'read') C.markRead(b); if (b.shelf === 'reading' && !b.started) b.started = C.ymd(); }
    if (b.format === 'audio' && b.mode === 'page' && !b.progress) b.mode = 'minutes';
  }
  if (draft.cover !== undefined) { try { await setCover(b.id, draft.cover); b.hasCover = !!draft.cover; } catch (err) { toast("Couldn't save the cover image"); } }
  touch(b); draft = null; save();
  if (isNew) { await closeAll(); toast(`Added “${b.title}”`); openBook(b.id); }
  else { await closeDialog(); toast('Saved'); }
});
$('#ed-delete').onclick = async () => { const b = draft?.book; if (!b) return; draft = null; await closeAll(); deleteBook(b.id); };
async function deleteBook(id) {
  const i = books.findIndex(b => b.id === id); if (i < 0) return;
  const [b] = books.splice(i, 1); let blob = null;
  try { blob = await DB.getCover(id); if (blob) await setCover(id, null); } catch (e) {}
  save();
  toast(`Deleted “${b.title}”`, 'Undo', async () => { books.splice(Math.min(i, books.length), 0, b); if (blob) await setCover(b.id, blob); save(); });
}

/* ---------- Lookups ---------- */
let ctrl = null, lookTimer = null; const memo = new Map();
function abortLookup() { clearTimeout(lookTimer); ctrl?.abort(); ctrl = null; }
function status(html, cls = 'note') { const s = $('#add-status'); s.hidden = !html; s.className = 'msg ' + cls; s.innerHTML = html || ''; }
function openAdd() { $('#add-q').value = ''; $('#results').innerHTML = ''; status(''); openDialog($('#add-dlg')); setTimeout(() => $('#add-q').focus(), 60); }
$('#add-q').addEventListener('input', () => { clearTimeout(lookTimer); lookTimer = setTimeout(runLookup, 650); });
$('#add-form').addEventListener('submit', e => { e.preventDefault(); clearTimeout(lookTimer); runLookup(true); });
async function runLookup(force) {
  const v = $('#add-q').value.trim();
  const digits = C.cleanIsbn(v);
  const isbn = C.toIsbn13(v);
  if (!v) { $('#results').innerHTML = ''; status(''); return; }
  if (!isbn && /^[\d\s-]+X?$/i.test(v) && (digits.length === 10 || digits.length === 13)) { status('That ISBN doesn’t check out: a digit may be wrong. Check the number on the back of the book.', 'warn'); $('#results').innerHTML = ''; return; }
  if (!isbn && /^[\d\s-]+$/.test(v) && digits.length < 13 && !force) return; // still typing an ISBN
  if (!isbn && v.length < 3) { if (force) status('Type at least 3 letters.'); return; }
  const key = (isbn ? 'i:' + isbn : 'q:' + C.fold(v));
  abortLookup(); ctrl = new AbortController(); const my = ctrl;
  if (!navigator.onLine) { status('You’re offline. You can still enter the book yourself.', 'warn'); return; }
  status(isbn ? 'Looking up the ISBN…' : 'Searching…');
  try {
    let res = memo.get(key);
    if (!res) {
      res = isbn ? { results: [await C.lookupIsbn(isbn, fetch, my.signal)].filter(Boolean), isbn } : await C.searchBooks(v, fetch, my.signal);
      memo.set(key, res);
    }
    if (my !== ctrl) return;
    if (isbn && !res.results.length) {
      status(`No details found for ISBN ${esc(C.formatIsbn13(isbn))} in Open Library or Google Books. <button type="button" class="link-btn" data-manual-isbn="${isbn}">Enter it yourself</button>`, 'warn');
      $('#results').innerHTML = ''; return;
    }
    status(res.results.length ? (isbn ? '' : `${res.results.length} result${res.results.length === 1 ? '' : 's'} from ${res.source === 'google' ? 'Google Books' : 'Open Library'}`) : 'Nothing found. Try fewer words, or the author’s surname.');
    lastResults = res.results;
    $('#results').innerHTML = res.results.map((r, i) => {
      const have = r.isbn && books.find(b => b.isbn === r.isbn);
      const img = r.thumbUrl || (r.coverUrl && r.coverUrl.replace('-L.jpg', '-M.jpg'));
      return `<button type="button" class="result" data-result="${i}"><span class="cover" aria-hidden="true">${img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="ph">${esc(r.title.slice(0, 40))}</span>`}</span>
        <span class="meta"><b>${esc(r.title)}</b><span>${esc(r.author || 'Unknown author')}${r.year ? ' · ' + r.year : ''}${r.pages ? ` · ${r.pages} p.` : ''}</span>${have ? '<br><span class="badge reading">Already in your list</span>' : ''}</span></button>`;
    }).join('');
    if (isbn && res.results.length === 1 && !force) $('#results .result')?.focus();
  } catch (e) {
    if (e.name === 'AbortError' || my !== ctrl) return;
    status(`The book search isn’t answering right now${e.status ? ` (${e.status})` : ''}. <button type="button" class="link-btn" data-manual-isbn="${isbn || ''}">Enter the book yourself</button>`, 'warn');
  }
}
let lastResults = [];
$('#results').addEventListener('click', e => {
  const r = lastResults[+e.target.closest('[data-result]')?.dataset.result]; if (!r) return;
  const have = r.isbn && books.find(b => b.isbn === r.isbn);
  if (have) { closeAll().then(() => openBook(have.id)); return; }
  openEdit(null, r);
});
$('#add-status').addEventListener('click', e => { const m = e.target.closest('[data-manual-isbn]'); if (m) openEdit(null, { isbn: m.dataset.manualIsbn, title: C.toIsbn13($('#add-q').value) ? '' : $('#add-q').value.trim() }); });
$('#manual-btn').onclick = () => { const v = $('#add-q').value.trim(); const i = C.toIsbn13(v); openEdit(null, i ? { isbn: i } : { title: v }); };

/* ---------- Scanning (BarcodeDetector; the button is hidden where unsupported, e.g. iPhone) ---------- */
let detector = null, stream = null, scanTimer = null;
async function initScanning() {
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) return;
  try { const f = await BarcodeDetector.getSupportedFormats(); if (!f.includes('ean_13')) return; detector = new BarcodeDetector({ formats: ['ean_13'] }); } catch (e) { return; }
  $('#scan-btn').hidden = false;
  $('#add-hint').textContent = 'Scan the barcode on the back, type an ISBN, or a few words of the title or author.';
}
$('#scan-btn').onclick = async () => {
  if (!detector) return;
  const msg = $('#scan-msg'), video = $('#scan-video');
  msg.textContent = 'Starting the camera…'; openDialog($('#scan-dlg'));
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    if (!$('#scan-dlg').open) { stopCamera(); return; }
    video.srcObject = stream; await video.play();
    msg.textContent = 'Point the camera at the barcode on the back cover.';
    let warned = '';
    const tick = async () => {
      if (!stream) return;
      let codes = [];
      try { if (video.readyState >= 2) codes = await detector.detect(video); } catch (e) {}
      const book = codes.map(c => c.rawValue).find(C.isBookBarcode);
      if (book && stream) { navigator.vibrate?.(40); await closeDialog(); $('#add-q').value = C.formatIsbn13(book); runLookup(true); return; }
      const other = codes[0]?.rawValue;
      if (other && other !== warned) { warned = other; msg.textContent = `That barcode (${other}) isn’t an ISBN. Book barcodes start with 978 or 979; look for the one with “ISBN” above it.`; }
      scanTimer = setTimeout(tick, 180);
    };
    tick();
  } catch (e) {
    stopCamera();
    msg.textContent = e?.name === 'NotAllowedError' ? 'Camera access is blocked. Allow it in the browser settings, or close this and type the ISBN.' : 'The camera couldn’t start. Close this and type the ISBN instead.';
  }
};
function stopCamera() { clearTimeout(scanTimer); if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; const v = $('#scan-video'); if (v) v.srcObject = null; }

/* ---------- Library events ---------- */
document.addEventListener('click', e => {
  const o = e.target.closest('[data-open]'); if (o) { const go = () => openBook(o.dataset.open); if ($('#book-dlg').open) { closeDialog().then(go); } else if (stack.length) closeAll().then(go); else go(); return; }
  const q = e.target.closest('[data-quick]'); if (q) { const b = byId(q.dataset.quick); C.setProgress(b, (b.progress || 0) + +q.dataset.n); touch(b); save(); toast(`${b.title}: ${progressText(b)}`); return; }
  const sh = e.target.closest('[data-qshare]'); if (sh) { shareQuote(sh.dataset.qshare); return; }
  const a = e.target.closest('[data-action]')?.dataset.action;
  if (a === 'add') openAdd();
  if (a === 'settings') openSettings();
  if (a === 'export') exportBackup();
  if (a === 'wipe') confirmWipe();
  if (a === 'import-goodreads') { openSettings(); setTimeout(() => $('#goodreads-file').click(), 50); }
});
$('.tabs').addEventListener('click', e => { const t = e.target.closest('[data-tab]')?.dataset.tab; if (t) { ui.tab = t; saveUi(); render(); } });
$('.tabs').addEventListener('keydown', e => {
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  const tabs = $$('.tabs [role="tab"]'); const i = tabs.indexOf(document.activeElement); if (i < 0) return;
  const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]; n.focus(); n.click();
});
$('#shelves').addEventListener('click', e => { const s = e.target.closest('[data-shelf]')?.dataset.shelf; if (s) { ui.shelf = s; saveUi(); renderLibrary(); } });
$('#sort').addEventListener('change', e => { ui.sort = e.target.value; saveUi(); renderLibrary(); });
$('#tag').addEventListener('change', e => { ui.filter = e.target.value; saveUi(); renderLibrary(); });
$('#q').addEventListener('input', e => { ui.q = e.target.value; $('#q-clear').hidden = !ui.q; renderLibrary(); });
$('#q-clear').onclick = () => { $('#q').value = ''; ui.q = ''; $('#q-clear').hidden = true; renderLibrary(); $('#q').focus(); };
$('#reset-filters').onclick = () => { ui.q = ''; $('#q').value = ''; ui.shelf = 'all'; ui.filter = ''; $('#q-clear').hidden = true; saveUi(); renderLibrary(); };
$('#qq').addEventListener('input', renderQuotes);
$('#year').addEventListener('change', e => { statsYear = +e.target.value; renderStats(); });
$('#view-stats').addEventListener('change', e => {
  if (e.target.id === 'goal-books' || e.target.id === 'goal-pages') setGoal(statsYear, e.target.id === 'goal-books' ? 'books' : 'pages', e.target.value);
});
$('#view-stats').addEventListener('click', e => { const c = e.target.closest('[data-chart]')?.dataset.chart; if (c && c !== settings.chart) { settings.chart = c; saveSettings(); } });
function setGoal(year, k, v) {
  const g = settings.goals[year] || { books: 0, pages: 0 };
  g[k] = Math.max(0, Math.round(+v || 0));
  if (!g.books && !g.pages) delete settings.goals[year]; else settings.goals[year] = g;
  saveSettings();
}

/* ---------- Settings, backup, import ---------- */
function openSettings() {
  const y = thisYear(); const g = settings.goals[y] || {};
  $('#set-goal-h').textContent = `Goal for ${y}`;
  $('#set-goal-books').value = g.books || ''; $('#set-goal-pages').value = g.pages || '';
  updateFetchCovers();
  openDialog($('#settings-dlg'));
}
$('#set-goal-books').addEventListener('change', e => setGoal(thisYear(), 'books', e.target.value));
$('#set-goal-pages').addEventListener('change', e => setGoal(thisYear(), 'pages', e.target.value));
const blobToDataUrl = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
async function dataUrlToBlob(u) { try { return await (await fetch(u)).blob(); } catch (e) { return null; } }
async function exportBackup() {
  const covers = {};
  try { for (const c of await DB.allCovers()) if (c.blob && byId(c.id)) covers[c.id] = await blobToDataUrl(c.blob); } catch (e) {}
  const data = { app: C.BACKUP_APP, version: 1, exportedAt: new Date().toISOString(), books, settings, covers };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  a.download = `reading-list-backup-${C.ymd()}.json`; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`Backup saved: ${books.length} book${books.length === 1 ? '' : 's'}`);
}
let pending = null;
async function readImport(file, kind) {
  try {
    const text = await file.text();
    let incoming, covers = {}, newSettings = null;
    if (kind === 'goodreads' || /\.csv$/i.test(file.name)) { incoming = C.parseGoodreads(text); kind = 'goodreads'; }
    else { const v = C.validateBackup(JSON.parse(text)); incoming = v.books; covers = v.covers; newSettings = v.settings; }
    if (!incoming.length) throw new Error('No books found in this file.');
    const plan = C.planImport(books, incoming);
    pending = { incoming, covers, newSettings, kind };
    $('#imp-title').textContent = kind === 'goodreads' ? 'Import from Goodreads' : 'Import backup';
    $('#imp-sum').innerHTML = `<b>${incoming.length}</b> book${incoming.length === 1 ? '' : 's'} in the file: <b>${plan.add.length}</b> new, <b>${plan.update.length}</b> changed, <b>${plan.same.length}</b> already the same.${Object.keys(covers).length ? ` ${Object.keys(covers).length} covers.` : ''}`;
    $('#imp-list').innerHTML = [...plan.add.map(b => `<li>New: ${esc(b.title)}</li>`), ...plan.update.map(u => `<li>Update: ${esc(u.to.title)}</li>`)].slice(0, 40).join('') + (plan.add.length + plan.update.length > 40 ? '<li>…</li>' : '');
    document.querySelector('input[name="imp-mode"][value="merge"]').checked = true;
    openDialog($('#import-dlg'));
  } catch (e) { toast(e instanceof SyntaxError ? 'That file isn’t valid JSON.' : e.message); }
}
$('#import-file').addEventListener('change', e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) readImport(f, 'backup'); });
$('#goodreads-file').addEventListener('change', e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) readImport(f, 'goodreads'); });
async function snapshot() { let covers = []; try { covers = await DB.allCovers(); } catch (e) {} return { books: JSON.parse(JSON.stringify(books)), settings: JSON.parse(JSON.stringify(settings)), covers }; }
async function restore(s) { books = s.books.map(C.normalizeBook); settings = C.normalizeSettings(s.settings); try { await DB.replaceCovers(s.covers); } catch (e) {} await loadCoverUrls(); save(); try { localStorage.setItem(K.settings, JSON.stringify(settings)); } catch (e) {} }
$('#import-go').onclick = async () => {
  if (!pending) return;
  const mode = document.querySelector('input[name="imp-mode"]:checked').value;
  const snap = await snapshot(); const p = pending; pending = null;
  const coverBlobs = {};
  for (const [id, u] of Object.entries(p.covers || {})) { const b = typeof u === 'string' ? await dataUrlToBlob(u) : u; if (b) coverBlobs[id] = b; }
  let n;
  if (mode === 'replace') {
    books = p.incoming.map(b => ({ ...b, hasCover: !!coverBlobs[b.id] }));
    if (p.newSettings) settings = C.normalizeSettings(p.newSettings);
    try { await DB.replaceCovers(Object.entries(coverBlobs).map(([id, blob]) => ({ id, blob }))); } catch (e) {}
    n = books.length;
  } else {
    const { books: merged, plan } = C.mergeBooks(books, p.incoming);
    const mapId = new Map(plan.update.map(u => [u.to.id, u.from.id]));
    for (const [id, blob] of Object.entries(coverBlobs)) {
      const target = mapId.get(id) || id; const b = merged.find(x => x.id === target); if (!b) continue;
      if (b._coverFrom === 'current' && b.hasCover && mapId.has(id)) continue;
      try { await DB.putCover(target, blob); b.hasCover = true; } catch (e) {}
    }
    merged.forEach(b => delete b._coverFrom);
    books = merged.map(C.normalizeBook);
    n = plan.add.length + plan.update.length;
  }
  try { localStorage.setItem(K.settings, JSON.stringify(settings)); } catch (e) {}
  await loadCoverUrls(); await closeAll(); save();
  toast(`Imported ${n} book${n === 1 ? '' : 's'}`, 'Undo', () => restore(snap));
};
function confirmWipe() {
  $('#confirm-title').textContent = 'Delete all books?';
  $('#confirm-text').textContent = `This removes all ${books.length} books, their covers, progress and quotes from this device${sync()?.status?.('reading-list')?.state && !['off', 'unconfigured'].includes(sync().status('reading-list').state) ? ' and from your synced Google Drive copy' : ''}. You can undo right after.`;
  $('#confirm-go').onclick = async () => {
    const snap = await snapshot(); books = []; try { await DB.replaceCovers([]); } catch (e) {} await loadCoverUrls();
    await closeAll(); save(); toast('All books deleted', 'Undo', () => restore(snap));
  };
  openDialog($('#confirm-dlg'));
}
let coverRun = null;
function updateFetchCovers() {
  const missing = books.filter(b => b.isbn && !b.hasCover).length;
  const btn = $('#fetch-covers'); btn.hidden = !missing && !coverRun; btn.textContent = coverRun ? 'Stop' : `Find missing covers (${missing})`;
}
$('#fetch-covers').onclick = async () => {
  if (coverRun) { coverRun.stop = true; return; }
  const list = books.filter(b => b.isbn && !b.hasCover); const run = coverRun = { stop: false }; let found = 0;
  updateFetchCovers();
  for (let i = 0; i < list.length && !run.stop; i++) {
    $('#fetch-covers-msg').textContent = `Looking up ${i + 1} of ${list.length}… (${found} found)`;
    const blob = await fetchCover(C.olCoverByIsbn(list[i].isbn));
    const b = byId(list[i].id);
    if (blob && b) { await setCover(b.id, blob); b.hasCover = true; touch(b); found++; save(); }
    // Open Library limits cover lookups by ISBN to 100 per 5 minutes per IP: stay well under.
    if (i < list.length - 1) await new Promise(r => setTimeout(r, 3200));
  }
  coverRun = null; $('#fetch-covers-msg').textContent = `${found} cover${found === 1 ? '' : 's'} found.`; updateFetchCovers();
};

/* ---------- Theme ---------- */
const dark = () => document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
function paintTheme() { const d = dark(); const b = $('#theme-btn'); b.querySelector('use').setAttribute('href', d ? '#i-sun' : '#i-moon'); const l = d ? 'Switch to light mode' : 'Switch to dark mode'; b.setAttribute('aria-label', l); b.title = l; }
$('#theme-btn').onclick = () => { const t = dark() ? 'light' : 'dark'; document.documentElement.dataset.theme = t; try { localStorage.setItem(K.theme, t); } catch (e) {} paintTheme(); };
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', paintTheme);

/* ---------- Sync ---------- */
window.TunaSync?.register({
  app: 'reading-list', title: 'Reading List', schemaVersion: 1,
  exportData: async () => {
    const covers = {};
    try { for (const c of await DB.allCovers()) if (c.blob && byId(c.id)) covers[c.id] = c.blob; } catch (e) {}
    return { books, settings, covers };
  },
  importData: async (d) => {
    books = (d?.books || []).map(C.normalizeBook);
    settings = C.normalizeSettings(d?.settings);
    const entries = Object.entries(d?.covers || {}).filter(([, b]) => b instanceof Blob).map(([id, blob]) => ({ id, blob }));
    try { await DB.replaceCovers(entries); } catch (e) {}
    const have = new Set(entries.map(e => e.id)); books.forEach(b => { b.hasCover = have.has(b.id); });
    writeBooks(); try { localStorage.setItem(K.settings, JSON.stringify(settings)); } catch (e) {}
    await loadCoverUrls(); render();
  },
  isEmpty: (d) => !d?.books?.length,
  summarize: (d) => C.summarize(d?.books || []),
});

/* ---------- Start ---------- */
async function start() {
  paintTheme();
  await loadCoverUrls();
  // Books whose cover flag is out of step with the database (e.g. a failed write) are corrected quietly.
  books.forEach(b => { b.hasCover = coverUrls.has(b.id); });
  render();
  initScanning();
  const p = new URLSearchParams(location.search);
  if (p.has('add')) openAdd();
  if (p.has('quotes')) { ui.tab = 'quotes'; render(); }
  if (p.has('stats')) { ui.tab = 'stats'; render(); }
  if (navigator.storage?.persisted) {
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    let ok = await navigator.storage.persisted().catch(() => false);
    if (!ok && standalone && navigator.storage.persist) ok = await navigator.storage.persist().catch(() => false);
    $('#persist-note').textContent = ok ? 'Storage is marked as persistent, so the browser won’t clear it to free space.' : 'Install the app (Add to Home Screen) so the browser keeps your data safe from automatic clean-up.';
  }
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('./sw.js').catch(() => {});
}
start();
