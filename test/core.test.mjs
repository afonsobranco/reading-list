// Unit tests for core.js. Run: node test/core.test.mjs
// Lookups replay recorded API responses from test/fixtures (no network).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as C from '../core.js';

const fx = n => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');
let pass = 0, fail = 0; const queue = [];
const t = (name, fn) => queue.push([name, fn]);
/** A fake fetch that answers by URL prefix and records what was asked. */
function fakeFetch(routes) {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    for (const [prefix, r] of routes) if (url.startsWith(prefix)) {
      if (r instanceof Error) throw r;
      return { ok: r.status === 200, status: r.status, json: async () => JSON.parse(r.body) };
    }
    throw new Error('unexpected request ' + url);
  };
  f.calls = calls; return f;
}

/* ---------- ISBN ---------- */
t('ISBN-13 check digits and validation', () => {
  for (const i of ['9789722118316', '9780306406157', '9789720033123', '9791032305690', '978-972-21-1831-6']) assert.ok(C.isbn13Valid(i), i);
  assert.ok(!C.isbn13Valid('9789722118317'));
  assert.ok(!C.isbn13Valid('5601234567892'), 'an EAN-13 that is not 978/979 is not an ISBN');
  assert.equal(C.isbn13Check('978030640615'), 7);
});
t('ISBN-10 validation, including X', () => {
  for (const i of ['0306406152', '9722118315', '0-8044-2957-X', '080442957x']) assert.ok(C.isbn10Valid(i), i);
  assert.ok(!C.isbn10Valid('0306406153'));
  assert.ok(!C.isbn10Valid('03064061'));
});
t('ISBN-10 ↔ ISBN-13 conversion', () => {
  assert.equal(C.isbn10to13('0306406152'), '9780306406157');
  assert.equal(C.isbn10to13('972-21-1831-5'), '9789722118316');
  assert.equal(C.isbn10to13('080442957X'), '9780804429573');
  assert.equal(C.isbn13to10('9780804429573'), '080442957X');
  assert.equal(C.isbn13to10('9789722118316'), '9722118315');
  assert.equal(C.isbn13to10('9791032305690'), null, '979 has no ISBN-10');
  assert.equal(C.toIsbn13(' 978-0-306-40615-7 '), '9780306406157');
  assert.equal(C.toIsbn13('0306406152'), '9780306406157');
  assert.equal(C.toIsbn13('12345'), null);
  assert.equal(C.formatIsbn13('9789722118316'), '978-972211831-6');
});
t('barcode filter: only Bookland 978/979 EAN-13 count as books', () => {
  assert.ok(C.isBookBarcode('9789722118316'));
  assert.ok(!C.isBookBarcode('5601234567892'));
  assert.ok(!C.isBookBarcode('9789722118317'));
});

/* ---------- Lookup parsing (recorded responses) ---------- */
t('Open Library /api/books parse (recorded, PT edition)', () => {
  const b = C.parseOlBooks(JSON.parse(fx('ol-books-9789722118316.json')), '9789722118316');
  assert.equal(b.title, 'As pequenas memórias'.normalize('NFC'));
  assert.equal(b.author, 'José Saramago');
  assert.equal(b.pages, 149); assert.equal(b.year, 2006); assert.equal(b.publisher, 'Caminho');
  assert.equal(b.isbn, '9789722118316');
  assert.equal(b.coverUrl, 'https://covers.openlibrary.org/b/id/12792919-L.jpg');
  assert.equal(b.source, 'openlibrary');
  assert.equal(C.parseOlBooks(JSON.parse(fx('ol-books-miss.json')), '9789720033123'), null);
});
t('Open Library /search.json parse (recorded)', () => {
  const r = C.parseOlSearch(JSON.parse(fx('ol-search-saramago-caverna.json')));
  assert.equal(r.length, 3);
  assert.equal(r[0].title, 'The cave'); assert.equal(r[0].author, 'José Saramago');
  assert.equal(r[0].isbn, '9780151004140', 'ISBN-10 from the edition is converted');
  assert.equal(r[0].coverUrl, 'https://covers.openlibrary.org/b/id/9842573-L.jpg');
  assert.equal(r[2].author, '', 'missing author tolerated');
});
t('Google Books volume parse (constructed from the documented shape)', () => {
  const b = C.parseGbIsbn(JSON.parse(fx('gb-isbn-9789720033123.constructed.json')));
  assert.deepEqual([b.title, b.author, b.pages, b.year, b.publisher, b.isbn, b.source], ['O Apelo Selvagem', 'Jack London', 128, 2014, 'Porto Editora', '9789720033123', 'google']);
  assert.ok(b.thumbUrl.startsWith('https://'), 'thumbnail upgraded to https');
  assert.equal(C.parseGbIsbn(JSON.parse(fx('gb-empty.json'))), null);
});
t('lookupIsbn: Open Library hit makes one request', async () => {
  const f = fakeFetch([['https://openlibrary.org/api/books', { status: 200, body: fx('ol-books-9789722118316.json') }]]);
  const b = await C.lookupIsbn('972-21-1831-5', f);
  assert.equal(b.title, 'As pequenas memórias'.normalize('NFC'));
  assert.equal(f.calls.length, 1);
  assert.ok(f.calls[0].includes('ISBN:9789722118316'), 'ISBN-10 input looked up as ISBN-13');
});
t('lookupIsbn: falls back to Google Books when Open Library has nothing', async () => {
  const f = fakeFetch([['https://openlibrary.org/', { status: 200, body: fx('ol-books-miss.json') }], ['https://www.googleapis.com/books', { status: 200, body: fx('gb-isbn-9789720033123.constructed.json') }]]);
  const b = await C.lookupIsbn('9789720033123', f);
  assert.equal(b.source, 'google'); assert.equal(b.title, 'O Apelo Selvagem');
  assert.equal(b.coverUrl, 'https://covers.openlibrary.org/b/isbn/9789720033123-L.jpg?default=false', 'cover still tried from Open Library (Google thumbnails have no CORS)');
  assert.equal(f.calls.length, 2);
});
t('lookupIsbn: Open Library down → Google; both missing → null; Google 429 (recorded) → null, not a crash', async () => {
  let f = fakeFetch([['https://openlibrary.org/', { status: 503, body: '{}' }], ['https://www.googleapis.com/', { status: 200, body: fx('gb-isbn-9789720033123.constructed.json') }]]);
  assert.equal((await C.lookupIsbn('9789720033123', f)).source, 'google');
  f = fakeFetch([['https://openlibrary.org/', { status: 200, body: '{}' }], ['https://www.googleapis.com/', { status: 200, body: fx('gb-empty.json') }]]);
  assert.equal(await C.lookupIsbn('9789720033123', f), null);
  f = fakeFetch([['https://openlibrary.org/', { status: 200, body: '{}' }], ['https://www.googleapis.com/', { status: 429, body: fx('gb-429.json') }]]);
  assert.equal(await C.lookupIsbn('9789720033123', f), null);
  f = fakeFetch([['https://openlibrary.org/', new TypeError('Failed to fetch')], ['https://www.googleapis.com/', new TypeError('Failed to fetch')]]);
  await assert.rejects(C.lookupIsbn('9789720033123', f), /Failed to fetch/, 'offline surfaces an error the UI can explain');
  await assert.rejects(C.lookupIsbn('123', f), /valid ISBN/);
});
t('searchBooks: Open Library first, Google only when empty; ISBN text searches by isbn:', async () => {
  let f = fakeFetch([['https://openlibrary.org/search.json', { status: 200, body: fx('ol-search-saramago-caverna.json') }]]);
  let r = await C.searchBooks('saramago caverna', f);
  assert.equal(r.source, 'openlibrary'); assert.equal(r.results.length, 3); assert.equal(f.calls.length, 1);
  assert.ok(f.calls[0].includes('q=saramago%20caverna') && f.calls[0].includes('fields='), 'asks only for the fields it uses');
  f = fakeFetch([['https://openlibrary.org/search.json', { status: 200, body: '{"numFound":0,"docs":[]}' }], ['https://www.googleapis.com/', { status: 200, body: fx('gb-isbn-9789720033123.constructed.json') }]]);
  r = await C.searchBooks('apelo selvagem london', f);
  assert.equal(r.source, 'google'); assert.equal(r.results[0].title, 'O Apelo Selvagem');
  assert.ok(C.olSearchUrl('972-21-1831-5').includes('q=isbn%3A9789722118316'));
});

/* ---------- Manual entry / normalize ---------- */
t('manual entry: normalizeBook cleans and defaults', () => {
  const b = C.newBook({ title: '  O Ano da Morte de Ricardo Reis ', author: 'José Saramago', isbn: '972-21-1831-5', pages: '415', tags: 'Fiction, PT, fiction', rating: 3.7, shelf: 'nope', format: 'audio' });
  assert.equal(b.title, 'O Ano da Morte de Ricardo Reis');
  assert.equal(b.isbn, '9789722118316'); assert.equal(b.pages, 415);
  assert.deepEqual(b.tags, ['fiction', 'pt']); assert.equal(b.rating, 3.5, 'half stars');
  assert.equal(b.shelf, 'want'); assert.equal(b.mode, 'minutes', 'audiobooks count minutes');
  const m = C.newBook({ title: '', isbn: '12345' });
  assert.equal(m.title, 'Untitled'); assert.equal(m.isbn, '12345', 'invalid ISBN kept as typed');
  assert.equal(C.normalizeBook({ title: 'x', rating: 9 }).rating, 5);
  assert.equal(C.newBook({ title: 'E', format: 'ebook' }).mode, 'percent', 'ebooks count % by default');
  assert.equal(C.newBook({ title: 'P' }).mode, 'page');
  assert.equal(C.newBook({ title: 'E2', format: 'ebook', mode: 'page' }).mode, 'page', 'an explicit choice is kept');
});

/* ---------- Progress maths ---------- */
t('setProgress clamps, logs one entry per day, starts the book', () => {
  const b = C.newBook({ title: 'A', pages: 300 });
  C.setProgress(b, 20, '2026-12-01');
  assert.equal(b.shelf, 'reading'); assert.equal(b.started, '2026-12-01');
  C.setProgress(b, 35, '2026-12-01'); C.setProgress(b, 60, '2026-12-03'); C.setProgress(b, 999, '2026-12-04');
  assert.deepEqual(b.log, [{ d: '2026-12-01', v: 35 }, { d: '2026-12-03', v: 60 }, { d: '2026-12-04', v: 300 }]);
  assert.equal(b.progress, 300); assert.equal(C.fraction(b), 1);
  C.setProgress(b, -5, '2026-12-05'); assert.equal(b.progress, 0);
});
t('pace: pages per day and estimated finish', () => {
  const b = C.newBook({ title: 'A', pages: 300, started: '2026-12-01', shelf: 'reading' });
  C.setProgress(b, 100, '2026-12-04'); // 4 days inclusive → 25/day, 200 left → 8 days
  const p = C.pace(b, '2026-12-04');
  assert.equal(p.perDay, 25); assert.equal(p.daysLeft, 8); assert.equal(p.finish, '2026-12-12');
  assert.equal(C.pace(C.newBook({ title: 'B', pages: 100 }), '2026-12-04').finish, null, 'no progress → no estimate');
  const noTotal = C.newBook({ title: 'C', started: '2026-12-01', shelf: 'reading' }); C.setProgress(noTotal, 50, '2026-12-02');
  assert.equal(C.pace(noTotal, '2026-12-02').perDay, 25); assert.equal(C.pace(noTotal, '2026-12-02').finish, null);
  // Across the DST change at the end of March (Europe/Lisbon) the day count stays whole.
  assert.equal(C.daysBetween('2026-03-28', '2026-03-30'), 2);
});
t('percent and minutes modes', () => {
  const pc = C.newBook({ title: 'E', mode: 'percent' }); C.setProgress(pc, 40, '2026-12-01');
  assert.equal(C.fraction(pc), 0.4); assert.equal(C.progressTotal(pc), 100);
  const au = C.newBook({ title: 'Au', format: 'audio', minutes: 600, started: '2026-12-01' }); C.setProgress(au, 120, '2026-12-02');
  assert.equal(au.mode, 'minutes'); assert.equal(C.fraction(au), 0.2);
  assert.equal(C.pace(au, '2026-12-02').daysLeft, 8);
});
t('markRead fills dates and progress', () => {
  const b = C.newBook({ title: 'R', pages: 200 }); C.markRead(b, '2026-12-09');
  assert.deepEqual([b.shelf, b.finished, b.started, b.progress, C.fraction(b)], ['read', '2026-12-09', '2026-12-09', 200, 1]);
});

/* ---------- Stats ---------- */
const lib = () => [
  C.newBook({ title: 'Jan', pages: 100, shelf: 'read', finished: '2026-01-10', rating: 4, log: [{ d: '2026-01-08', v: 50 }, { d: '2026-01-10', v: 100 }] }),
  C.newBook({ title: 'Jan2', pages: 250, shelf: 'read', finished: '2026-01-31', rating: 5 }),
  C.newBook({ title: 'Mar', pages: 300, shelf: 'read', finished: '2026-03-02' }),
  C.newBook({ title: 'Old', pages: 50, shelf: 'read', finished: '2025-12-31', rating: 2 }),
  C.newBook({ title: 'Now', pages: 400, shelf: 'reading', log: [{ d: '2026-12-07', v: 10 }, { d: '2026-12-08', v: 30 }, { d: '2026-12-09', v: 45 }] }),
  C.newBook({ title: 'Quit', pages: 999, shelf: 'abandoned', finished: '2026-05-05' }),
];
t('books and pages per month', () => {
  const m = C.perMonth(lib(), 2026);
  assert.deepEqual(m.map(x => x.books), [2, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(m.map(x => x.pages).slice(0, 3), [350, 0, 300]);
  assert.equal(C.perMonth(lib(), 2025)[11].books, 1);
});
t('year summary (year in review)', () => {
  const s = C.yearSummary(lib(), 2026);
  assert.deepEqual(s.list.map(b => b.title), ['Jan', 'Jan2', 'Mar']);
  assert.equal(s.books, 3); assert.equal(s.pages, 650); assert.equal(s.avgRating, 4.5);
  assert.equal(s.longest.title, 'Mar'); assert.equal(s.shortest.title, 'Jan'); assert.equal(s.best.title, 'Jan2');
});
t('goal progress vs schedule', () => {
  const g = C.goalProgress(12, 24, 2026, '2026-07-02'); // day 183 of 365
  assert.equal(g.pct, 0.5); assert.equal(g.left, 12); assert.ok(Math.abs(g.expected - 12.03) < 0.01);
  assert.equal(C.goalProgress(30, 24, 2025, '2026-01-05').pct, 1);
  assert.equal(C.goalProgress(1, 0, 2026), null);
});
t('streaks: current (today or ending yesterday) and longest', () => {
  assert.deepEqual(C.streaks(lib(), '2026-12-09'), { current: 3, longest: 3, readToday: true, days: 9 });
  const s = C.streaks(lib(), '2026-12-10'); assert.equal(s.current, 3); assert.equal(s.readToday, false);
  assert.equal(C.streaks(lib(), '2026-12-11').current, 0);
});

/* ---------- Filter, sort, quotes ---------- */
t('filter (accent-insensitive), sort and quotes search', () => {
  const books = [C.newBook({ title: 'Memorial do Convento', author: 'José Saramago', tags: ['pt'], shelf: 'read', rating: 4 }), C.newBook({ title: 'Ensaio', author: 'Ana Silva', format: 'ebook', rating: 5 })];
  assert.equal(C.filterBooks(books, { q: 'jose' }).length, 1);
  assert.equal(C.filterBooks(books, { tag: 'pt' }).length, 1);
  assert.equal(C.filterBooks(books, { format: 'ebook' })[0].title, 'Ensaio');
  assert.equal(C.filterBooks(books, { shelf: 'read' }).length, 1);
  assert.deepEqual(C.sortBooks(books, 'author').map(b => b.title), ['Memorial do Convento', 'Ensaio']);
  assert.deepEqual(C.sortBooks(books, 'rating').map(b => b.title), ['Ensaio', 'Memorial do Convento']);
  books[0].quotes.push({ id: 'q1', kind: 'quote', text: 'A vida é breve', page: 12, created: '2026-01-01' });
  assert.equal(C.allQuotes(books, 'vida').length, 1); assert.equal(C.allQuotes(books, 'saramago').length, 1, 'search by author');
  assert.equal(C.quoteShareText(books[0].quotes[0], books[0]), '“A vida é breve”\n— José Saramago, Memorial do Convento, p. 12');
});

/* ---------- Goodreads ---------- */
t('Goodreads CSV import (sample export)', () => {
  const b = C.parseGoodreads(readFileSync(new URL('./goodreads-sample.csv', import.meta.url), 'utf8'));
  assert.equal(b.length, 6);
  const [sar, catcher, f451, habits, alch, h2g2] = b;
  assert.deepEqual([sar.shelf, sar.rating, sar.finished, sar.isbn, sar.pages, sar.own], ['read', 5, '2026-03-14', '9789722118316', 149, '']);
  assert.deepEqual(sar.tags, ['favorites', 'portuguese']);
  assert.equal(sar.review, 'Lovely.\n\nShort, "tender" memoir.');
  assert.equal(sar.quotes[0].kind, 'note'); assert.equal(sar.quotes[0].text, 'Borrowed copy');
  assert.equal(sar.progress, 149); assert.deepEqual(sar.log, [{ d: '2026-03-14', v: 149 }]);
  assert.equal(catcher.publisher, 'Little, Brown and Company'); assert.equal(catcher.own, 'owned'); assert.equal(catcher.year, 2001);
  assert.deepEqual([f451.format, f451.mode, f451.progress, C.fraction(f451)], ['ebook', 'percent', 100, 1]); assert.equal(f451.isbn, '');
  assert.deepEqual(f451.log, [{ d: '2025-11-30', v: 100 }]);
  assert.deepEqual([habits.shelf, habits.format, habits.mode, habits.pages], ['reading', 'audio', 'minutes', null]);
  assert.deepEqual([alch.shelf, alch.tags, alch.author], ['want', ['book-club'], 'Paulo Coelho, Alan R. Clarke']);
  assert.deepEqual([h2g2.shelf, h2g2.finished, h2g2.review], ['abandoned', '', 'Not for me,\nmulti-line review']);
  assert.equal(sar.created.slice(0, 10), '2026-02-01');
  assert.equal(C.perMonth(b, 2026)[2].books, 1);
  assert.throws(() => C.parseGoodreads('a,b\n1,2'), /Goodreads/);
});
t('CSV parser: quotes, escaped quotes, CRLF, BOM, embedded newlines', () => {
  assert.deepEqual(C.parseCsv('﻿a,"b,c","d ""e"""\r\n1,"x\ny",3\r\n'), [['a', 'b,c', 'd "e"'], ['1', 'x\ny', '3']]);
});

/* ---------- Backup ---------- */
t('backup round trip through JSON is identical', () => {
  const books = lib(); books[0].quotes.push({ id: 'q', kind: 'quote', text: 'Olá', page: 3, created: '2026-01-02T00:00:00.000Z' });
  const settings = C.normalizeSettings({ goals: { 2026: { books: 24, pages: 8000 } }, chart: 'pages' });
  const file = JSON.stringify({ app: 'reading-list', version: 1, books, settings, covers: { [books[0].id]: 'data:image/jpeg;base64,AAAA' } });
  const v = C.validateBackup(JSON.parse(file));
  assert.deepEqual(v.books, books); assert.deepEqual(C.normalizeSettings(v.settings), settings);
  assert.equal(v.covers[books[0].id], 'data:image/jpeg;base64,AAAA');
  assert.throws(() => C.validateBackup({ app: 'loyalty-cards', books: [] }), /another tool/);
  assert.throws(() => C.validateBackup({}), /No books/);
});
t('import plan + merge: new / updated / same; newer wins; quotes and logs from both kept', () => {
  const a = C.newBook({ id: 'a', title: 'A', isbn: '9789722118316', updated: '2026-01-01T00:00:00Z', quotes: [{ id: 'q1', text: 'one', created: '2026-01-01' }], log: [{ d: '2026-01-01', v: 10 }] });
  const b = C.newBook({ id: 'b', title: 'B' });
  const a2 = C.normalizeBook({ ...a, id: 'other-id', rating: 4, updated: '2026-02-01T00:00:00Z', quotes: [{ id: 'q2', text: 'two', created: '2026-02-01' }], log: [{ d: '2026-02-01', v: 50 }] });
  const plan = C.planImport([a, b], [a2, { ...b }, C.newBook({ id: 'c', title: 'C' })]);
  assert.deepEqual([plan.add.length, plan.update.length, plan.same.length], [1, 1, 1]);
  const { books } = C.mergeBooks([a, b], [a2, C.newBook({ id: 'c', title: 'C' })]);
  const m = books.find(x => x.id === 'a');
  assert.equal(m.rating, 4, 'newer copy wins'); assert.deepEqual(m.quotes.map(q => q.text).sort(), ['one', 'two']);
  assert.deepEqual(m.log, [{ d: '2026-01-01', v: 10 }, { d: '2026-02-01', v: 50 }]);
  assert.equal(books.length, 3);
});
t('settings normalize and sync summary', () => {
  assert.deepEqual(C.normalizeSettings({ goals: { 2026: { books: '12.4' }, bad: { books: 3 } } }), { goals: { 2026: { books: 12, pages: 0 } }, chart: 'books' });
  assert.equal(C.summarize(lib()), '6 books · 1 reading · 4 read');
});

for (const [name, fn] of queue) {
  try { await fn(); pass++; } catch (e) { fail++; console.error('✗', name, '\n ', e.stack); }
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
