# Relerch

**Find what matters. Faster.**

Relerch is a document organisation and search tool. Upload files or whole folders, then search inside all of them at once. Everything runs in your browser, so there is no server and no account. Your documents are never uploaded anywhere.

**Live site:** https://sampreetialive.github.io/Relerch/

## Features

- **Upload files or folders**: browse or drag and drop. Folders keep their structure and appear as colour-coded folders in your library.
- **Supported formats**: `.txt`, `.pdf` and `.docx`, up to 20 MB per file.
- **Search inside documents**: type a word or phrase, or use `"quotes"` for an exact phrase. Natural questions work too, and a few common synonyms are matched.
- **Ranked results**: every result shows a relevance score, highlighted snippets and how many words matched.
- **Preview**: open any document and see the matches highlighted in the full text.
- **Library management**: rename files and folders, delete files, or clear the whole library.
- **Search history**: recent searches are saved so you can run them again.
- **Light and dark theme**.
- **Saved between visits**: your library stays in your browser until you remove it.

## How it works

1. **Read**: text is extracted from each file in the browser. `.txt` is decoded directly, `.docx` is unzipped and read from its XML, and `.pdf` is read with [pdf.js](https://mozilla.github.io/pdf.js/).
2. **Index**: the text is split into words and stored in an inverted index (word → documents → positions), which makes searching fast.
3. **Rank**: each document is scored as `5 × exact phrases + 2 × different query words found + 1 × total word occurrences`. Scores are shown relative to the best result.
4. **Store**: documents and search history are saved in the browser's IndexedDB.

## Tech stack

- HTML, CSS and vanilla JavaScript (no framework, no build step)
- IndexedDB for storage
- pdf.js (loaded from a CDN) for PDF text extraction
- Lucide icons and Google Fonts (EB Garamond, Instrument Sans, DM Mono)

## Run locally

No installation needed.

1. Download or clone this repository.
2. Open the folder in VS Code and use the **Live Server** extension on `index.html`, or open `index.html` directly in Chrome or Edge.

## Project structure

```
index.html        Landing page (start here)
dashboard.html    The app: upload, search, files, history, settings
static/
  css/style.css   Dashboard styles
  js/script.js    Dashboard logic and upload animation
  js/backend.js   Search engine, file reading and storage (runs in the browser)
  images/         Logo and landing page images
```

## Deploy on GitHub Pages

1. Push these files to the root of a GitHub repository.
2. Go to **Settings → Pages**.
3. Under *Build and deployment*, choose **Deploy from a branch**, select `main` and `/ (root)`, then **Save**.
4. After a minute or two, the site is live at `https://YOUR-USERNAME.github.io/REPO-NAME/`.

## Limitations

- Each visitor has their own private library, saved only in their own browser. Clearing site data removes it.
- Scanned PDFs (images of text) can't be searched, because there is no OCR.
- PDF reading needs an internet connection the first time, to load pdf.js.
- Password-protected PDFs and files over 20 MB are skipped, with a message explaining why.

## Team

Sampreeti Ghosh || Pixel Pioneers

Built for FAST-BATCH Hackathon.
