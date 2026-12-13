# Folio — a local book reader

Reads every book in this folder: **EPUB**, **PDF**, and **AZW3/MOBI** (Kindle files are converted to EPUB once and cached).

## Setup
Put this folder next to (or inside) your books, then run `npm install` once.
Books are read from this folder by default; set `BOOKS_DIR` to read another folder.

## Start
Double-click `Open Folio.bat`, or run `npm start`, then open http://localhost:4747.
Drop new books into this folder and press the rescan button on the shelf.

## Features
- Shelf with covers, search, sort, and filters: Reading / Not started / Bookmarked / Completed
- Continue-reading card for the last book you opened
- Reader: page or scroll layout, contents drawer, position slider, full screen (button or **F**; the bars fade while you read), keyboard (← → or A D to turn pages, Space, Esc to go back)
- Highlights: select text, pick one of four colours, add an optional note; the ✎ panel (or **H**) lists them, and you can export a book's highlights — or all of them from the shelf — as Markdown
- Bookmarks per book (ribbon button or **B**), each with a text snippet; click one to jump, × to delete
- Mark completed (button in the reader, or the ••• menu on a cover); you're also asked when you reach the last page
- Themes (Paper, Sepia, Sage, Night), font, size and line spacing; PDF zoom and fit

## Where things are kept
- `.reader/state.json`: progress, bookmarks and completed status (back it up if you care)
- `.reader/covers`, `.reader/cache`: cover images and converted Kindle books (safe to delete; rebuilt on start)

AZW3/MOBI conversion needs Python with `pip install mobi`.
