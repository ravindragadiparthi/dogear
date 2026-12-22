# Dogear

An e-book reader for iPhone and iPad that installs from the browser and works without internet.
Books, notes and progress stay on the device. There is no account and no server.

## Run it

    npm install
    npm start          # builds dist/ and serves http://127.0.0.1:4173
    npm test           # end-to-end tests: iPhone and iPad (WebKit), desktop (Chromium)

## Put it on an iPhone or iPad

Installing with offline support needs an HTTPS address, so `dist/` must be hosted somewhere.
It is a folder of static files with relative paths: any static host works, including a subfolder.
`.github/workflows/pages.yml` publishes to GitHub Pages when started by hand.

1. Open the address in Safari, tap Share, then Add to Home Screen.
2. Open Dogear from its icon once while online. The You tab says when it is ready for offline use.
3. Add books inside the installed app. It has its own storage, separate from Safari.

## Formats

EPUB, MOBI, AZW3, FB2, CBZ, TXT and PDF. Copy-protected (DRM) store purchases can't be opened.
PDFs open as flowing text, rebuilt on the device, with their original pages one switch away (Aa menu).
Comics, scanned PDFs and original pages are fixed: no text resizing, highlights, search or read aloud.

## Layout

    app/            the app, plain ES modules with no framework
      js/reader.js  reading screen; library.js, notes.js, you.js are the other screens
      js/db.js      IndexedDB storage
      sw.js         offline cache (file list filled in by the build)
      vendor/       foliate-js, MIT; local changes are listed in VENDORED.md
    scripts/        build, local server, icon and guide generators
    tests/          end-to-end tests and generated sample books

The Content-Security-Policy in `app/index.html` stops scripts inside books and blocks all outside
requests. Don't loosen it: book files are untrusted.
