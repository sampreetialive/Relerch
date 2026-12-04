"""app.py - Flask application: serves the page and exposes the JSON API."""
import re
import uuid
import os
import sqlite3
from datetime import datetime, timezone

from flask import Flask, jsonify, render_template, request, Response
from werkzeug.exceptions import HTTPException

from search_engine.indexer import DuplicateDocument, InvertedIndex
from search_engine.processor import MAX_FILE_BYTES, ProcessingError, process_file
from search_engine.search import document_highlights, search

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 60 * 1024 * 1024   # one request (the browser sends small batches)

index = InvertedIndex()   # the whole search index lives here, in memory
history = []              # recent searches (also mirrored in the browser's sessionStorage)

DEFAULT_COLOR = "#6FBFC6"
DB_PATH = index.db_path
with sqlite3.connect(DB_PATH) as _db:
    _db.execute("CREATE TABLE IF NOT EXISTS search_history (id INTEGER PRIMARY KEY AUTOINCREMENT, query TEXT, time TEXT, results INTEGER)")


def ok(message="OK", status=200, **data):
    return jsonify(success=True, message=message, **data), status


def fail(message, status=400, **data):
    return jsonify(success=False, message=message, error=message, **data), status


def _clean_label(value):
    return re.sub(r"[\x00-\x1f\x7f<>]", "", value or "").strip()[:80] or "Uploaded files"


def handle_upload(keep_paths):
    """Shared by /api/upload and /api/upload-folder. One bad file never stops the rest."""
    files = request.files.getlist("files")
    if not files:
        return fail("No files were received. Please choose a folder or supported .txt, .pdf or .docx files.")
    paths = request.form.getlist("paths")
    color = request.form.get("color", "")
    color = color if re.fullmatch(r"#[0-9a-fA-F]{6}", color) else DEFAULT_COLOR
    batch = request.form.get("batch", "")
    batch = batch if re.fullmatch(r"[A-Za-z0-9_-]{1,40}", batch) else uuid.uuid4().hex[:12]
    label = _clean_label(request.form.get("label"))

    results, added = [], []
    counts = {"indexed": 0, "empty": 0, "duplicate": 0, "rejected": 0, "error": 0}
    for i, f in enumerate(files):
        shown = f.filename or "unnamed file"
        try:
            raw_path = paths[i] if keep_paths and i < len(paths) else f.filename
            info = process_file(raw_path, f.filename, f.read(MAX_FILE_BYTES + 1))
            shown = info["path"]
            doc = index.add(info, color, batch, label)
            status = doc.status
            added.append(doc.public())
            message = "Indexed" if status == "indexed" else "Empty file - skipped indexing"
        except DuplicateDocument:
            status, message = "duplicate", "Already in your library"
        except ProcessingError as exc:
            status = "rejected" if "Unsupported" in str(exc) or "20 MB" in str(exc) else "error"
            message = str(exc)
        except Exception:   # unexpected: report it, keep going
            status, message = "error", "This file could not be read."
        counts[status] += 1
        results.append({"name": shown, "status": status, "message": message})

    summary = f"{counts['indexed']} file(s) indexed"
    return ok(summary, documents=added, results=results, counts=counts, batch=batch)


@app.get("/")
def landing():
    return render_template("landing.html")


@app.get("/app")
def dashboard():
    return render_template("index.html")


@app.get("/api/config")
def config():
    return ok(max_file_mb=MAX_FILE_BYTES // (1024 * 1024), formats=[".txt", ".pdf", ".docx"])


@app.post("/api/upload")
def upload():
    return handle_upload(keep_paths=False)


@app.post("/api/upload-folder")
def upload_folder():
    return handle_upload(keep_paths=True)


@app.get("/api/files")
def list_files():
    docs = index.listing()
    indexed = sum(1 for d in docs if d["status"] == "indexed")
    return ok(documents=docs, total=len(docs), indexed=indexed, terms=len(index.postings))


@app.get("/api/files/<doc_id>")
def get_file(doc_id):
    doc = index.docs.get(doc_id)
    if doc is None:
        return fail("That document no longer exists.", 404)
    q = request.args.get("q", "")
    return ok(document=doc.public(), content=doc.content[:300_000],
              truncated=len(doc.content) > 300_000,
              highlights=document_highlights(index, doc, q) if q else [])


@app.delete("/api/files/<doc_id>")
def delete_file(doc_id):
    if not index.remove(doc_id):
        return fail("That document no longer exists.", 404)
    return ok("Document removed.")


@app.get("/api/files/<doc_id>/export")
def export_file(doc_id):
    doc = index.docs.get(doc_id)
    if doc is None: return fail("That document no longer exists.", 404)
    safe = re.sub(r"[^A-Za-z0-9._-]", "_", doc.name.rsplit(".", 1)[0]) + ".txt"
    return Response(doc.content, mimetype="text/plain; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="{safe}"'})

@app.patch("/api/files/<doc_id>")
def update_file(doc_id):
    body = request.get_json(silent=True) or {}
    name = body.get("name", "")
    if not isinstance(name, str) or not name.strip(): return fail("Enter a valid document name.")
    try:
        renamed = index.rename(doc_id, name.strip())
    except ValueError as exc:
        return fail(str(exc))
    if not renamed: return fail("That document no longer exists.", 404)
    return ok("Document renamed.", document=index.docs[doc_id].public())

@app.patch("/api/folders/<batch_id>")
def rename_folder(batch_id):
    body = request.get_json(silent=True) or {}
    label = body.get("label", "")
    if not isinstance(label, str) or not label.strip():
        return fail("Enter a valid folder name.")
    try:
        renamed = index.rename_batch(batch_id, _clean_label(label))
    except ValueError as exc:
        return fail(str(exc))
    if not renamed:
        return fail("That folder no longer exists.", 404)
    return ok("Folder renamed.", folder={"id": batch_id, "label": _clean_label(label)})


@app.delete("/api/files")
def clear_files():
    index.clear()
    return ok("Library cleared.")


@app.post("/api/search")
def run_search():
    body = request.get_json(silent=True) or {}
    query = body.get("query", "")
    if not isinstance(query, str) or not query.strip():
        return fail("Please type a word or phrase to search for.")
    try:
        data = search(index, query.strip()[:300])
    except ValueError as exc:
        return fail(str(exc))
    if not body.get("live"):
        entry = {"query": query.strip()[:300], "time": datetime.now(timezone.utc).isoformat(timespec="seconds"), "results": data["total"]}
        with sqlite3.connect(DB_PATH) as db:
            db.execute("DELETE FROM search_history WHERE lower(query)=lower(?)", (entry["query"],))
            db.execute("INSERT INTO search_history(query,time,results) VALUES(?,?,?)", (entry["query"], entry["time"], entry["results"]))
            db.execute("DELETE FROM search_history WHERE id NOT IN (SELECT id FROM search_history ORDER BY id DESC LIMIT 100)")
    return ok(f"{data['total']} result(s)", **data)


@app.get("/api/history")
def get_history():
    with sqlite3.connect(DB_PATH) as db:
        rows = db.execute("SELECT query,time,results FROM search_history ORDER BY id DESC LIMIT 100").fetchall()
    return ok(history=[{"query":r[0],"time":r[1],"results":r[2]} for r in rows])


@app.delete("/api/history")
def clear_history():
    with sqlite3.connect(DB_PATH) as db: db.execute("DELETE FROM search_history")
    history.clear()
    return ok("Search history cleared.")


@app.errorhandler(413)
def too_large(_):
    return fail("That upload is too large. Try fewer files at once.", 413)


@app.errorhandler(404)
def not_found(_):
    return fail("Not found.", 404)


@app.errorhandler(405)
def bad_method(_):
    return fail("Method not allowed.", 405)


@app.errorhandler(Exception)
def crash(exc):
    if isinstance(exc, HTTPException):
        return fail(exc.description or "Request failed.", exc.code or 400)
    app.logger.exception(exc)   # details go to the terminal, never to the user
    return fail("Something went wrong on the server. Please try again.", 500)


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False)
