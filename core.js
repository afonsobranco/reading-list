/* Reading List: pure logic, no DOM. Imported by app.js and by the Node tests. */

/* ---------- Dates (local calendar days as 'YYYY-MM-DD') ---------- */
export const pad = n => String(n).padStart(2, '0');
export const ymd = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseYmd = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
export const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
/** Whole calendar days from a to b (b - a), DST-safe. */
export const daysBetween = (a, b) => Math.round((Date.UTC(...ymdParts(b)) - Date.UTC(...ymdParts(a))) / 864e5);
const ymdParts = s => { const [y, m, d] = s.split('-').map(Number); return [y, m - 1, d]; };
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* ---------- ISBN ---------- */
export const cleanIsbn = s => String(s || '').toUpperCase().replace(/[^0-9X]/g, '');
export function isbn10Valid(s) {
  s = cleanIsbn(s);
  if (!/^\d{9}[\dX]$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (s[i] === 'X' ? 10 : +s[i]) * (10 - i);
  return sum % 11 === 0;
}
export function isbn13Check(first12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += +first12[i] * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}
export function isbn13Valid(s) {
  s = cleanIsbn(s);
  return /^97[89]\d{10}$/.test(s) && isbn13Check(s) === +s[12];
}
export function isbn10to13(s) {
  s = cleanIsbn(s);
  if (!isbn10Valid(s)) return null;
  const b = '978' + s.slice(0, 9);
  return b + isbn13Check(b);
}
export function isbn13to10(s) {
  s = cleanIsbn(s);
  if (!isbn13Valid(s) || !s.startsWith('978')) return null; // 979 has no ISBN-10
  const b = s.slice(3, 12);
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += +b[i] * (10 - i);
  const c = (11 - (sum % 11)) % 11;
  return b + (c === 10 ? 'X' : c);
}
/** Any valid ISBN (10 or 13, with or without hyphens) → ISBN-13, else null. */
export function toIsbn13(s) {
  const c = cleanIsbn(s);
  if (c.length === 13) return isbn13Valid(c) ? c : null;
  if (c.length === 10) return isbn10to13(c);
  return null;
}
/** A scanned EAN-13 is a book only with the Bookland prefixes 978/979. */
export const isBookBarcode = s => /^97[89]\d{10}$/.test(s) && isbn13Valid(s);
export function formatIsbn13(s) {
  const c = cleanIsbn(s);
  return c.length === 13 ? `${c.slice(0, 3)}-${c.slice(3, 12)}-${c[12]}` : c;
}

/* ---------- Lookups (fetch is injected so tests can replay recorded responses) ---------- */
export const OL = 'https://openlibrary.org';
export const GB = 'https://www.googleapis.com/books/v1/volumes';
export const olCoverById = (id, size = 'L') => `https://covers.openlibrary.org/b/id/${id}-${size}.jpg`;
export const olCoverByIsbn = (isbn, size = 'L') => `https://covers.openlibrary.org/b/isbn/${isbn}-${size}.jpg?default=false`;
const yearOf = s => { const m = /(1[5-9]|20)\d{2}/.exec(String(s || '')); return m ? +m[0] : null; };
const nfc = s => (s == null ? '' : String(s).normalize('NFC').trim());

export function olBooksUrl(isbn) { return `${OL}/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`; }
/** Parse Open Library /api/books?jscmd=data. Returns null when it knows nothing. */
export function parseOlBooks(json, isbn) {
  const d = json && (json['ISBN:' + isbn] || Object.values(json)[0]);
  if (!d || !d.title) return null;
  const ids = d.identifiers || {};
  const cover = d.cover?.large || d.cover?.medium || null;
  return {
    title: nfc(d.subtitle ? `${d.title}: ${d.subtitle}` : d.title),
    author: (d.authors || []).map(a => nfc(a.name)).filter(Boolean).join(', '),
    pages: +d.number_of_pages || null,
    publisher: nfc(d.publishers?.[0]?.name),
    year: yearOf(d.publish_date),
    isbn: toIsbn13(ids.isbn_13?.[0]) || toIsbn13(ids.isbn_10?.[0]) || isbn,
    coverUrl: cover ? cover.replace(/^http:/, 'https:').replace('-M.jpg', '-L.jpg') : null,
    olKey: d.key || null,
    source: 'openlibrary',
  };
}

export function gbIsbnUrl(isbn) { return `${GB}?q=isbn:${isbn}&maxResults=1&printType=books`; }
export function gbSearchUrl(q) { return `${GB}?q=${encodeURIComponent(q)}&maxResults=20&printType=books`; }
function gbVolume(v) {
  const i = v.volumeInfo || {};
  const id = i.industryIdentifiers || [];
  const isbn = toIsbn13(id.find(x => x.type === 'ISBN_13')?.identifier) || toIsbn13(id.find(x => x.type === 'ISBN_10')?.identifier) || '';
  const thumb = i.imageLinks?.thumbnail || i.imageLinks?.smallThumbnail || null;
  return {
    title: nfc(i.subtitle ? `${i.title}: ${i.subtitle}` : i.title),
    author: (i.authors || []).map(nfc).join(', '),
    pages: +i.pageCount || null,
    publisher: nfc(i.publisher),
    year: yearOf(i.publishedDate),
    isbn,
    // Google's thumbnails have no CORS headers: shown in results only; the saved cover comes from Open Library by ISBN.
    thumbUrl: thumb ? thumb.replace(/^http:/, 'https:') : null,
    coverUrl: null,
    source: 'google',
  };
}
export function parseGbIsbn(json) { const v = json?.items?.[0]; return v ? gbVolume(v) : null; }
export function parseGbSearch(json) { return (json?.items || []).map(gbVolume).filter(b => b.title); }

export const OL_SEARCH_FIELDS = 'key,title,subtitle,author_name,first_publish_year,cover_i,number_of_pages_median,isbn,editions,editions.key,editions.title,editions.isbn,editions.language,editions.number_of_pages,editions.cover_i,editions.publisher,editions.publish_date';
export function olSearchUrl(q, lang = 'por') {
  const isb = toIsbn13(q);
  const query = isb ? `isbn:${isb}` : q.trim();
  return `${OL}/search.json?q=${encodeURIComponent(query)}&fields=${OL_SEARCH_FIELDS}&limit=20&lang=${lang}`;
}
/** Parse /search.json. Prefers the matched edition (by language) for ISBN, pages and cover. */
export function parseOlSearch(json) {
  return (json?.docs || []).map(d => {
    const e = d.editions?.docs?.[0] || {};
    const isbns = (e.isbn || d.isbn || []).map(toIsbn13).filter(Boolean);
    const cover = e.cover_i || d.cover_i;
    return {
      title: nfc(e.title || (d.subtitle ? `${d.title}: ${d.subtitle}` : d.title)),
      author: (d.author_name || []).map(nfc).join(', '),
      pages: +e.number_of_pages || +d.number_of_pages_median || null,
      publisher: nfc(e.publisher?.[0]),
      year: yearOf(e.publish_date?.[0]) || d.first_publish_year || null,
      isbn: isbns[0] || '',
      coverUrl: cover ? olCoverById(cover, 'L') : null,
      thumbUrl: cover ? olCoverById(cover, 'M') : null,
      olKey: e.key || d.key || null,
      source: 'openlibrary',
    };
  }).filter(b => b.title);
}

async function getJson(fetchFn, url, signal) {
  const r = await fetchFn(url, { signal, headers: { Accept: 'application/json' } });
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
  return r.json();
}
/** ISBN → book. Open Library first, Google Books when Open Library has nothing (or fails). */
export async function lookupIsbn(isbn, fetchFn = fetch, signal) {
  const i13 = toIsbn13(isbn);
  if (!i13) throw new Error('Not a valid ISBN');
  let ol = null, olErr = null;
  try { ol = parseOlBooks(await getJson(fetchFn, olBooksUrl(i13), signal), i13); } catch (e) { if (e.name === 'AbortError') throw e; olErr = e; }
  if (ol) return ol;
  let gb = null, gbErr = null;
  try { gb = parseGbIsbn(await getJson(fetchFn, gbIsbnUrl(i13), signal)); } catch (e) { if (e.name === 'AbortError') throw e; gbErr = e; }
  if (gb) return { ...gb, isbn: gb.isbn || i13, coverUrl: olCoverByIsbn(i13) };
  if (olErr && gbErr) throw olErr;
  return null;
}
/** Title/author search: Open Library, then Google Books when it finds nothing. */
export async function searchBooks(q, fetchFn = fetch, signal) {
  let res = [], olErr = null;
  try { res = parseOlSearch(await getJson(fetchFn, olSearchUrl(q), signal)); } catch (e) { if (e.name === 'AbortError') throw e; olErr = e; }
  if (res.length) return { results: res, source: 'openlibrary' };
  try { const g = parseGbSearch(await getJson(fetchFn, gbSearchUrl(q), signal)); if (g.length) return { results: g, source: 'google' }; }
  catch (e) { if (e.name === 'AbortError') throw e; if (olErr) throw olErr; }
  return { results: [], source: null };
}

/* ---------- Books ---------- */
export const SHELVES = { want: 'Want to read', reading: 'Reading', read: 'Read', abandoned: 'Abandoned' };
export const FORMATS = { paper: 'Paper', ebook: 'Ebook', audio: 'Audiobook' };
/** How progress is counted by default: minutes for audiobooks, % for ebooks (what e-readers show), pages for paper. */
export const defaultMode = format => (format === 'audio' ? 'minutes' : format === 'ebook' ? 'percent' : 'page');
export function newBook(fields = {}) {
  const now = new Date().toISOString();
  return normalizeBook({ id: uid(), created: now, updated: now, ...fields });
}
export function normalizeBook(b) {
  const num = v => (v === '' || v == null || !isFinite(+v) ? null : +v);
  const out = {
    id: String(b.id || uid()),
    title: nfc(b.title) || 'Untitled',
    author: nfc(b.author),
    isbn: toIsbn13(b.isbn) || cleanIsbn(b.isbn) || '',
    pages: num(b.pages) && num(b.pages) > 0 ? Math.round(num(b.pages)) : null,
    minutes: num(b.minutes) && num(b.minutes) > 0 ? Math.round(num(b.minutes)) : null,
    publisher: nfc(b.publisher),
    year: num(b.year),
    shelf: SHELVES[b.shelf] ? b.shelf : 'want',
    tags: [...new Set((Array.isArray(b.tags) ? b.tags : String(b.tags || '').split(',')).map(t => nfc(t).toLowerCase()).filter(Boolean))],
    format: FORMATS[b.format] ? b.format : 'paper',
    own: ['owned', 'borrowed', 'library'].includes(b.own) ? b.own : '',
    borrowedFrom: nfc(b.borrowedFrom),
    mode: ['page', 'percent', 'minutes'].includes(b.mode) ? b.mode : defaultMode(b.format),
    progress: Math.max(0, num(b.progress) || 0),
    started: parseYmd(b.started) ? b.started : '',
    finished: parseYmd(b.finished) ? b.finished : '',
    rating: Math.min(5, Math.max(0, Math.round((num(b.rating) || 0) * 2) / 2)),
    review: String(b.review || ''),
    quotes: (b.quotes || []).filter(q => q && nfc(q.text)).map(q => ({ id: String(q.id || uid()), kind: q.kind === 'note' ? 'note' : 'quote', text: String(q.text).trim(), page: num(q.page), created: q.created || new Date().toISOString() })),
    log: (b.log || []).filter(l => l && parseYmd(l.d) && isFinite(+l.v)).map(l => ({ d: l.d, v: +l.v })).sort((a, c) => a.d.localeCompare(c.d)),
    hasCover: !!b.hasCover,
    source: b.source || 'manual',
    olKey: b.olKey || null,
    created: b.created || new Date().toISOString(),
    updated: b.updated || b.created || new Date().toISOString(),
  };
  return out;
}

/* ---------- Progress ---------- */
/** The amount the progress is counted against: pages, 100 (%) or minutes. */
export function progressTotal(b) {
  if (b.mode === 'percent') return 100;
  if (b.mode === 'minutes') return b.minutes || null;
  return b.pages || null;
}
export function fraction(b) {
  if (b.shelf === 'read') return 1;
  const t = progressTotal(b);
  return t ? Math.min(1, Math.max(0, b.progress / t)) : 0;
}
export const unitLabel = (b, n = 2) => b.mode === 'percent' ? '%' : b.mode === 'minutes' ? (n === 1 ? 'minute' : 'minutes') : (n === 1 ? 'page' : 'pages');
/** Record progress: clamps, keeps one log entry per day (the last value), starts the book if needed. */
export function setProgress(b, value, today = ymd()) {
  const t = progressTotal(b);
  let v = Math.max(0, Math.round(+value || 0));
  if (t) v = Math.min(v, t);
  const prev = b.log.length ? b.log[b.log.length - 1].v : null;
  if (!b.log.length && b.progress > 0 && v !== b.progress) b.log.push({ d: b.started && b.started < today ? b.started : today, v: b.progress });
  b.progress = v;
  const last = b.log[b.log.length - 1];
  if (last && last.d === today) last.v = v; else if (v !== prev) b.log.push({ d: today, v });
  if (!b.started) b.started = today;
  if (b.shelf === 'want') b.shelf = 'reading';
  return b;
}
/** Reading pace in units per day since the start date (inclusive of today), and the estimated finish date. */
export function pace(b, today = ymd()) {
  const t = progressTotal(b);
  if (!b.started || !b.progress || b.shelf === 'read') return { perDay: null, finish: null, daysLeft: null };
  const first = b.log.length && b.log[0].d < b.started ? b.log[0].d : b.started;
  const days = Math.max(1, daysBetween(first, today) + 1);
  const perDay = b.progress / days;
  if (!t || perDay <= 0) return { perDay, finish: null, daysLeft: null };
  const remaining = Math.max(0, t - b.progress);
  const daysLeft = Math.ceil(remaining / perDay);
  return { perDay, finish: addDays(today, daysLeft), daysLeft };
}
export function markRead(b, today = ymd()) {
  b.shelf = 'read';
  if (!b.finished) b.finished = today;
  if (!b.started) b.started = b.finished;
  const t = progressTotal(b);
  if (t) setProgressRaw(b, t, today);
  return b;
}
function setProgressRaw(b, v, today) { const last = b.log[b.log.length - 1]; b.progress = v; if (last && last.d === today) last.v = v; else if (!last || last.v !== v) b.log.push({ d: today, v }); }

/* ---------- Stats ---------- */
const finishedIn = (books, year) => books.filter(b => b.shelf === 'read' && b.finished && +b.finished.slice(0, 4) === year);
/** Books and pages per month for one year (finished books, pages counted in the finish month). */
export function perMonth(books, year) {
  const m = Array.from({ length: 12 }, () => ({ books: 0, pages: 0 }));
  for (const b of finishedIn(books, year)) { const i = +b.finished.slice(5, 7) - 1; m[i].books++; m[i].pages += b.pages || 0; }
  return m;
}
export function yearSummary(books, year) {
  const list = finishedIn(books, year).sort((a, b) => a.finished.localeCompare(b.finished) || a.title.localeCompare(b.title));
  const pages = list.reduce((s, b) => s + (b.pages || 0), 0);
  const rated = list.filter(b => b.rating > 0);
  const withPages = list.filter(b => b.pages);
  return {
    year, list, books: list.length, pages,
    avgRating: rated.length ? rated.reduce((s, b) => s + b.rating, 0) / rated.length : null,
    longest: withPages.length ? withPages.reduce((a, b) => (b.pages > a.pages ? b : a)) : null,
    shortest: withPages.length ? withPages.reduce((a, b) => (b.pages < a.pages ? b : a)) : null,
    best: rated.length ? rated.reduce((a, b) => (b.rating > a.rating ? b : a)) : null,
  };
}
/** Goal progress, with where you'd expect to be by today (pro rata through the year). */
export function goalProgress(done, goal, year, today = ymd()) {
  if (!goal) return null;
  const y = +today.slice(0, 4);
  const daysInYear = daysBetween(`${year}-01-01`, `${year + 1}-01-01`);
  const elapsed = y > year ? daysInYear : y < year ? 0 : daysBetween(`${year}-01-01`, today) + 1;
  const expected = goal * elapsed / daysInYear;
  return { done, goal, pct: Math.min(1, done / goal), expected, diff: done - expected, left: Math.max(0, goal - done) };
}
/** Days with any logged progress (or a finish date): current streak (today or ending yesterday) and the longest. */
export function streaks(books, today = ymd()) {
  const days = new Set();
  for (const b of books) {
    let prev = null;
    for (const l of b.log) { if (prev === null || l.v !== prev) days.add(l.d); prev = l.v; }
    if (b.finished) days.add(b.finished);
  }
  const sorted = [...days].sort();
  let longest = 0, run = 0, last = null;
  for (const d of sorted) { run = last && daysBetween(last, d) === 1 ? run + 1 : 1; longest = Math.max(longest, run); last = d; }
  let current = 0;
  let d = days.has(today) ? today : addDays(today, -1);
  while (days.has(d)) { current++; d = addDays(d, -1); }
  return { current, longest, readToday: days.has(today), days: days.size };
}

/* ---------- Search, filter, sort ---------- */
export const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export function filterBooks(books, { q = '', shelf = 'all', tag = '', format = '' } = {}) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  return books.filter(b => (shelf === 'all' || b.shelf === shelf) && (!tag || b.tags.includes(tag)) && (!format || b.format === format) &&
    words.every(w => fold([b.title, b.author, b.isbn, b.publisher, b.tags.join(' '), b.borrowedFrom].join(' ')).includes(w)));
}
export const SORTS = { recent: 'Recently updated', title: 'Title', author: 'Author', rating: 'Rating', finished: 'Date finished', added: 'Date added', progress: 'Progress' };
export function sortBooks(list, by = 'recent') {
  const c = (a, b) => a.title.localeCompare(b.title, 'pt');
  const s = {
    recent: (a, b) => b.updated.localeCompare(a.updated),
    title: c,
    author: (a, b) => lastName(a.author).localeCompare(lastName(b.author), 'pt') || c(a, b),
    rating: (a, b) => b.rating - a.rating || c(a, b),
    finished: (a, b) => (b.finished || '').localeCompare(a.finished || '') || c(a, b),
    added: (a, b) => b.created.localeCompare(a.created),
    progress: (a, b) => fraction(b) - fraction(a) || c(a, b),
  }[by] || ((a, b) => 0);
  return [...list].sort(s);
}
const lastName = a => { const first = String(a || '').split(',')[0].trim(); return first.split(/\s+/).pop() || ''; };
export function allQuotes(books, q = '') {
  const words = fold(q).split(/\s+/).filter(Boolean);
  const out = [];
  for (const b of books) for (const x of b.quotes) if (words.every(w => fold(x.text + ' ' + b.title + ' ' + b.author).includes(w))) out.push({ ...x, bookId: b.id, title: b.title, author: b.author });
  return out.sort((a, b) => b.created.localeCompare(a.created));
}
export function quoteShareText(qt, book) {
  const by = [book.author, book.title].filter(Boolean).join(', ');
  return `“${qt.text}”\n— ${by}${qt.page ? `, p. ${qt.page}` : ''}`;
}

/* ---------- CSV (RFC 4180) and Goodreads import ---------- */
export function parseCsv(text) {
  text = String(text).replace(/^﻿/, '');
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += ch;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}
const gDate = s => { const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(String(s || '').trim()); return m ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : ''; };
const gIsbn = s => String(s || '').replace(/^="?|"$/g, '').trim();
export const GOODREADS_SHELVES = { 'read': 'read', 'currently-reading': 'reading', 'to-read': 'want', 'abandoned': 'abandoned', 'did-not-finish': 'abandoned', 'dnf': 'abandoned', 'gave-up': 'abandoned', 'dropped': 'abandoned' };
/** Goodreads library export (goodreads_library_export.csv) → normalized books. */
export function parseGoodreads(text) {
  const rows = parseCsv(text);
  if (!rows.length) throw new Error('The file is empty.');
  const head = rows[0].map(h => h.trim().toLowerCase());
  const col = name => head.indexOf(name.toLowerCase());
  if (col('title') < 0 || col('exclusive shelf') < 0) throw new Error("This doesn't look like a Goodreads export (no Title / Exclusive Shelf columns).");
  const get = (r, name) => { const i = col(name); return i < 0 ? '' : (r[i] || '').trim(); };
  return rows.slice(1).map(r => {
    const excl = get(r, 'Exclusive Shelf').toLowerCase();
    const shelf = GOODREADS_SHELVES[excl] || 'want';
    const binding = get(r, 'Binding').toLowerCase();
    const format = /audio|audible|mp3|cd/.test(binding) ? 'audio' : /kindle|ebook|e-book|nook|digital/.test(binding) ? 'ebook' : 'paper';
    const shelves = get(r, 'Bookshelves').split(',').map(s => s.trim().toLowerCase()).filter(s => s && s !== excl && !GOODREADS_SHELVES[s]);
    if (!GOODREADS_SHELVES[excl] && excl) shelves.unshift(excl);
    const authors = [get(r, 'Author'), ...get(r, 'Additional Authors').split(',')].map(s => s.trim()).filter(Boolean);
    const read = gDate(get(r, 'Date Read'));
    const added = gDate(get(r, 'Date Added'));
    const pages = +get(r, 'Number of Pages') || null;
    const b = normalizeBook({
      id: 'gr' + (get(r, 'Book Id') || uid()),
      title: get(r, 'Title'), author: [...new Set(authors)].join(', '),
      isbn: toIsbn13(gIsbn(get(r, 'ISBN13'))) || toIsbn13(gIsbn(get(r, 'ISBN'))) || '',
      pages, publisher: get(r, 'Publisher'),
      year: +get(r, 'Year Published') || +get(r, 'Original Publication Year') || null,
      shelf, format, tags: shelves,
      own: +get(r, 'Owned Copies') > 0 ? 'owned' : '',
      rating: +get(r, 'My Rating') || 0,
      review: get(r, 'My Review').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''),
      finished: shelf === 'read' ? read : '',
      started: shelf === 'read' ? read : '',
      progress: 0,
      source: 'goodreads',
      created: added ? new Date(added + 'T12:00:00').toISOString() : undefined,
    });
    const total = progressTotal(b);
    if (b.shelf === 'read' && total) { b.progress = total; if (b.finished) b.log = [{ d: b.finished, v: total }]; }
    const notes = get(r, 'Private Notes');
    if (notes) b.quotes.push({ id: uid(), kind: 'note', text: notes, page: null, created: b.created });
    return b;
  }).filter(b => b.title && b.title !== 'Untitled');
}

/* ---------- Backup + merge ---------- */
export const BACKUP_APP = 'reading-list';
/** Plan an import against the current books: which are new, which update an existing one (by id or ISBN), which are the same. */
export function planImport(current, incoming) {
  const byId = new Map(current.map(b => [b.id, b]));
  const byIsbn = new Map(current.filter(b => b.isbn).map(b => [b.isbn, b]));
  const byTitle = new Map(current.map(b => [fold(b.title) + '|' + fold(b.author), b]));
  const plan = { add: [], update: [], same: [] };
  for (const b of incoming) {
    const match = byId.get(b.id) || (b.isbn && byIsbn.get(b.isbn)) || byTitle.get(fold(b.title) + '|' + fold(b.author));
    if (!match) plan.add.push(b);
    else if (JSON.stringify(stripVolatile(match)) === JSON.stringify(stripVolatile({ ...b, id: match.id }))) plan.same.push(b);
    else plan.update.push({ from: match, to: b });
  }
  return plan;
}
const stripVolatile = b => { const { updated, created, hasCover, ...rest } = b; return rest; };
/** Merge: new books are added; for a match the newer `updated` wins, but quotes, tags and log entries from both are kept. */
export function mergeBooks(current, incoming) {
  const plan = planImport(current, incoming);
  const out = current.map(b => ({ ...b }));
  const idx = new Map(out.map((b, i) => [b.id, i]));
  for (const { from, to } of plan.update) {
    const i = idx.get(from.id);
    const newer = (to.updated || '') > (from.updated || '') ? to : from;
    const older = newer === to ? from : to;
    const quotes = [...newer.quotes];
    for (const q of older.quotes) if (!quotes.some(x => x.id === q.id || x.text === q.text)) quotes.push(q);
    const logMap = new Map(older.log.map(l => [l.d, l.v])); for (const l of newer.log) logMap.set(l.d, l.v);
    out[i] = normalizeBook({ ...newer, id: from.id, quotes, tags: [...new Set([...newer.tags, ...older.tags])], log: [...logMap].map(([d, v]) => ({ d, v })), hasCover: newer.hasCover || older.hasCover, created: from.created < to.created ? from.created : to.created });
    out[i]._coverFrom = newer === to && to.hasCover ? 'incoming' : 'current';
  }
  for (const b of plan.add) out.push({ ...b });
  return { books: out, plan };
}
export function validateBackup(data) {
  if (!data || typeof data !== 'object') throw new Error('Not a backup file.');
  if (data.app && data.app !== BACKUP_APP) throw new Error(`This backup is from another tool (${data.app}).`);
  if (!Array.isArray(data.books)) throw new Error('No books in this file.');
  return { books: data.books.map(normalizeBook), settings: data.settings && typeof data.settings === 'object' ? data.settings : null, covers: data.covers || {} };
}
export function defaultSettings() { return { goals: {}, chart: 'books' }; }
export function normalizeSettings(s) {
  const d = defaultSettings();
  if (!s || typeof s !== 'object') return d;
  const goals = {};
  for (const [y, g] of Object.entries(s.goals || {})) if (/^\d{4}$/.test(y) && g) goals[y] = { books: Math.max(0, Math.round(+g.books || 0)), pages: Math.max(0, Math.round(+g.pages || 0)) };
  return { ...d, goals, chart: s.chart === 'pages' ? 'pages' : 'books' };
}
export function summarize(books) {
  const n = k => books.filter(b => b.shelf === k).length;
  return `${books.length} book${books.length === 1 ? '' : 's'} · ${n('reading')} reading · ${n('read')} read`;
}
