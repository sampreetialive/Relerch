# Relerch — Find what matters. Faster.

A full-screen local document search workspace built with Flask, HTML, CSS and vanilla JavaScript.

## Run it

```bash
cd Relerch
python -m venv venv
venv\\Scripts\\activate          # Windows (Mac/Linux: source venv/bin/activate)
pip install -r requirements.txt
python app.py   # landing page at /, dashboard at /app
```
Open http://127.0.0.1:5000.

## Current capabilities

- Full-window layout with a warm white/cream light theme and dark theme.
- Live search while typing (debounced), exact-phrase search, meaning-aware term expansion, ranked snippets and highlighted matches.
- Search history stored in SQLite and retained across server restarts.
- TXT, text-based PDF and DOCX extraction (5 MB per file); scanned PDFs need OCR and are reported clearly.
- Persistent document content and inverted index in `data/relerch.sqlite3`.
- Result filters by format and minimum relevance, plus sorting by relevance, name or recency.
- Document preview, rename, export extracted text, individual deletion and clear-library controls.
- Search-result quick answer is extractive: it surfaces the leading matching passage from the indexed documents.

## Search and privacy

Search is local to this Flask application. Documents are extracted in memory and saved to the local SQLite database so indexing survives restarts. The database remains on the machine running Relerch; do not expose the development server publicly without adding authentication, access controls, HTTPS and deployment hardening.

The semantic layer currently uses natural-language cleanup and a small built-in synonym expansion dictionary alongside the inverted index. It is not a neural embedding model or a generative AI system. Cloud storage connectors (Google Drive, OneDrive, Dropbox, etc.) require provider selection, OAuth credentials, consent and provider-specific integration, so they are not silently enabled.

## Tests

```bash
python -m unittest discover -s tests -t .
```
