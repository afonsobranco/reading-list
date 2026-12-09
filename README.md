# Reading List

Your books in one place: add them by scanning the ISBN barcode, typing the ISBN or searching by title/author; track progress; keep quotes and notes; rate and review; and follow a yearly goal with books and pages per month.

Live: https://afonsobranco.github.io/reading-list/ · part of [Tuna's Utility Tools](https://afonsobranco.github.io/).

## Features

- **Add books:** camera scan with `BarcodeDetector` (EAN-13 978/979 only; the button is hidden where unsupported, e.g. iPhone), ISBN-10/13 (validated, converted to 13), or title/author search (debounced, min. 3 letters, results memoised per session). Manual entry and editing are always available, including a cover photo.
- **Lookups:** Open Library first (`/api/books?jscmd=data` for an ISBN: one request returns title, authors, pages, publisher and cover; `/search.json` with only the needed `fields` for search). Google Books' public volumes endpoint (no key) when Open Library has nothing. Covers from `covers.openlibrary.org` (CORS-enabled), resized to ≤360×540 JPEG and stored in IndexedDB so they work offline and sync. Google's thumbnails have no CORS headers, so they're shown in search results only; the saved cover is tried from Open Library by ISBN.
- **Shelves:** Want to read, Reading, Read, Abandoned; tags; format (paper, ebook, audiobook); owned / borrowed (from whom) / library.
- **Progress:** pages, % or minutes (paper counts pages, ebooks % and audiobooks minutes by default; switchable per book); quick +N buttons; start/finish dates; pace per day since the start and an estimated finish date; one log entry per day feeds the streak.
- **Quotes & notes** per book with page; searchable list of all quotes; share as text (Web Share or clipboard).
- **Rating** with half stars, and a review.
- **Stats:** yearly goal (books and/or pages) with an "even pace" marker, books/pages per month (inline SVG), current and longest reading streak, year in review.
- **Import/export:** JSON backup (covers as data URLs) with a preview and merge/replace; Goodreads CSV import (exclusive shelf → shelf, shelves → tags, ratings, dates, reviews, binding → format, owned copies, private notes → note). "Find missing covers" fetches covers by ISBN at one request per 3.2 s (Open Library limits ISBN cover lookups to 100 per 5 min).
- **Undo** for deleting a book, a quote, an import and "delete all".
- **Sync:** Tuna Sync (Google Drive appDataFolder) with books, covers (as blobs), progress, quotes and settings.

## Storage

- localStorage: `reading-list-books`, `reading-list-settings`, `reading-list-theme`, `reading-list-ui`.
- IndexedDB: `reading-list` (store `covers`, keyPath `id` = book id).
- Cache Storage: `reading-list-v2` (app shell + `/sync/v1/` files). API responses are never cached by the service worker.

## Tests

```
node test/core.test.mjs
```

ISBN maths, lookup parsing against recorded responses in `test/fixtures` (no network), fallback order, manual entry, progress and pace maths, stats, Goodreads CSV (`test/goodreads-sample.csv`), backup round trip and merge. The Google Books success fixture is constructed from the documented response shape: the keyless endpoint answered 429 (quota 0) from the development network.

## Credits

Book data and covers: [Open Library](https://openlibrary.org/developers/api) (Internet Archive), with [Google Books](https://developers.google.com/books) as fallback.
