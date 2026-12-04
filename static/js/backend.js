/* backend.js - Relerch's Flask API, re-implemented in the browser so the site can be hosted as static files
   (GitHub Pages). It intercepts fetch("/api/...") and answers with the same JSON the Flask app returned.
   Documents are saved in this browser's IndexedDB, so the library is still there on the next visit. */
(() => {
  "use strict";
  const ALLOWED = [".txt", ".pdf", ".docx"], MAX_FILE = 20 * 1024 * 1024, DEFAULT_COLOR = "#1FB5C2";
  const PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/";
  const WORD = /[\p{L}\p{N}\p{M}_]+(?:['’][\p{L}\p{N}\p{M}_]+)*/gu;
  const STOP = new Set("what where when why how which who is are was were the a an of in on for to and or with about does do i my me find show tell".split(" "));
  const SYN = { quick: "fast rapid", fast: "quick rapid", car: "automobile vehicle", automobile: "car vehicle", learn: "study understand", study: "learn understand", error: "issue problem bug", problem: "issue error", bug: "error issue", purchase: "buy bought", buy: "purchase bought", help: "guide support", guide: "help instructions", meeting: "appointment discussion", salary: "pay income", job: "work employment" };

  class ProcessingError extends Error {}
  class Duplicate extends Error {}
  class ValueErr extends Error {}

  /* ---------------- storage (IndexedDB; falls back to memory if the browser blocks it) ---------------- */
  let dbp;
  const openDb = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open("relerch-library", 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("docs", { keyPath: "id" }); r.result.createObjectStore("history", { keyPath: "id", autoIncrement: true }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const run = async (store, mode, fn) => {
    const d = await openDb();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode), r = fn(t.objectStore(store));
      t.oncomplete = () => res(r && r.result); t.onerror = t.onabort = () => rej(t.error);
    });
  };
  let storeWarned = false;
  const persist = (store, mode, fn) => run(store, mode, fn).catch(() => {
    if (!storeWarned) { storeWarned = true; console.warn("Relerch: this browser blocked saving; the library will reset when the page closes."); }
  });

  /* ---------------- index ---------------- */
  const docs = new Map(), postings = new Map(), keys = new Set();
  let history = [];

  const tokenize = (text) => Array.from(text.matchAll(WORD), (m) => [m[0].toLowerCase().replace(/’/g, "'"), m.index, m.index + m[0].length]);
  const pub = (d) => ({ id: d.id, name: d.name, path: d.path, size: d.size, uploaded_at: d.uploaded_at, status: d.status, color: d.color, batch: d.batch, batch_label: d.batch_label });
  const record = (d) => ({ ...pub(d), content: d.content, digest: d.digest });
  const indexDoc = (d) => {
    d.offsets = []; d.terms = new Set();
    if (d.status !== "indexed") return;
    tokenize(d.content).forEach(([t, s, e], pos) => {
      let byDoc = postings.get(t); if (!byDoc) postings.set(t, (byDoc = new Map()));
      let list = byDoc.get(d.id); if (!list) byDoc.set(d.id, (list = []));
      list.push(pos); d.offsets.push([s, e]); d.terms.add(t);
    });
  };
  const uid = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(16).slice(2) + Date.now().toString(16)).slice(0, 12);

  const ready = (async () => {
    try {
      const all = await run("docs", "readonly", (s) => s.getAll());
      for (const r of all || []) { const d = { ...r }; indexDoc(d); docs.set(d.id, d); keys.add(d.path + "\0" + d.digest); }
      const h = await run("history", "readonly", (s) => s.getAll());
      history = (h || []).sort((a, b) => b.id - a.id);
    } catch { /* start empty */ }
  })();

  /* ---------------- reading files ---------------- */
  function cleanRelativePath(raw, fallback) {
    const parts = [];
    for (let part of (raw || fallback || "").replace(/\\/g, "/").split("/")) {
      part = part.replace(/[\x00-\x1f\x7f]/g, "").trim();
      if (["", ".", ".."].includes(part) || part.includes(":")) continue;
      parts.push(part.slice(0, 120));
    }
    if (!parts.length) throw new ProcessingError("Invalid file name.");
    return [parts.join("/"), parts[parts.length - 1]];
  }
  const splitext = (n) => { const i = n.lastIndexOf("."); return i > 0 && n.slice(0, i).replace(/\./g, "") !== "" ? [n.slice(0, i), n.slice(i)] : [n, ""]; };

  function decodeText(u8) {
    if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder("utf-16le").decode(u8);
    if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder("utf-16be").decode(u8);
    if (u8.subarray(0, 8192).includes(0)) throw new ProcessingError("This looks like a binary file, not plain text.");
    try { return new TextDecoder("utf-8", { fatal: true }).decode(u8); } catch { return new TextDecoder("windows-1252").decode(u8); }
  }

  const loadScript = (src) => new Promise((res, rej) => {
    const s = document.createElement("script"); s.src = src; s.onload = res;
    s.onerror = () => rej(new ProcessingError("The PDF reader could not be loaded. Check your internet connection and try again."));
    document.head.appendChild(s);
  });
  async function pdfText(buf) {
    if (!window.pdfjsLib) { await loadScript(PDFJS + "pdf.min.js"); window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.js"; }
    let pdf;
    try { pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise; }
    catch (e) { if (e && e.name === "PasswordException") throw new ProcessingError("This PDF is password-protected. Remove its password and try again."); throw e; }
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const tc = await (await pdf.getPage(i)).getTextContent();
      pages.push(tc.items.map((it) => it.str + (it.hasEOL ? "\n" : "")).join(""));
    }
    const text = pages.join("\n");
    if (!text.trim()) throw new ProcessingError("No extractable text found in this PDF (scanned PDFs need OCR).");
    return text;
  }

  // A .docx is a zip file; read word/document.xml with the browser's built-in inflate (no library needed).
  async function unzipEntry(buf, name) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    let e = u8.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error("not a zip archive");
    const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
    for (let i = 0; i < n && dv.getUint32(p, true) === 0x02014b50; i++) {
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
      if (new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl)) === name) {
        const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true), data = u8.subarray(start, start + csize);
        if (method === 0) return data;
        if (method !== 8) throw new Error("unsupported zip compression");
        const ds = new DecompressionStream("deflate-raw"), w = ds.writable.getWriter(); w.write(data); w.close();
        return new Uint8Array(await new Response(ds.readable).arrayBuffer());
      }
      p += 46 + nl + el + cl;
    }
    return null;
  }
  async function docxText(buf) {
    const xml = await unzipEntry(buf, "word/document.xml");
    if (!xml) throw new Error("word/document.xml not found");
    const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const dom = new DOMParser().parseFromString(new TextDecoder().decode(xml), "application/xml");
    const body = dom.getElementsByTagNameNS(W, "body")[0];
    if (!body) throw new Error("document body not found");
    const kids = (el, tag) => Array.from(el.children).filter((c) => c.namespaceURI === W && c.localName === tag);
    const para = (p) => Array.from(p.getElementsByTagNameNS(W, "*")).map((x) => x.localName === "t" ? x.textContent : x.localName === "tab" ? "\t" : (x.localName === "br" || x.localName === "cr") ? "\n" : "").join("");
    const chunks = [], tables = [];
    for (const c of body.children) {
      if (c.namespaceURI !== W) continue;
      if (c.localName === "p") { const t = para(c); if (t) chunks.push(t); } else if (c.localName === "tbl") tables.push(c);
    }
    for (const t of tables) for (const tr of kids(t, "tr")) chunks.push(kids(tr, "tc").map((tc) => kids(tc, "p").map(para).join("\n")).join(" | "));
    return chunks.join("\n");
  }

  async function sha256(buf) {
    if (crypto.subtle) return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", buf)), (b) => b.toString(16).padStart(2, "0")).join("");
    let h = 5381; for (const b of new Uint8Array(buf)) h = ((h * 33) ^ b) >>> 0; return "x" + h.toString(16) + buf.byteLength; // non-secure pages only
  }

  async function processFile(rawPath, fallback, file) {
    const [path, name] = cleanRelativePath(rawPath, fallback);
    const ext = splitext(name)[1].toLowerCase();
    if (!ALLOWED.includes(ext)) throw new ProcessingError("Unsupported file type (only .txt, .pdf and .docx files are accepted).");
    if (file.size > MAX_FILE) throw new ProcessingError("File is larger than the 20 MB limit.");
    const buf = await file.arrayBuffer();
    let text;
    try { text = ext === ".txt" ? decodeText(new Uint8Array(buf)) : ext === ".pdf" ? await pdfText(buf) : await docxText(buf); }
    catch (e) {
      if (e instanceof ProcessingError) throw e;
      throw new ProcessingError(`Could not extract this ${ext.slice(1).toUpperCase()} file: ${e.name}: ${e.message}`);
    }
    text = text.replace(/\r\n?/g, "\n");
    return { path, name, size: file.size, text, digest: await sha256(buf), empty: !text.trim() };
  }

  /* ---------------- library operations ---------------- */
  function addDoc(info, color, batch, label) {
    const key = info.path + "\0" + info.digest;
    if (keys.has(key)) throw new Duplicate();
    const d = { id: uid(), name: info.name, path: info.path, size: info.size, uploaded_at: new Date().toISOString().slice(0, 19) + "+00:00",
      status: info.empty ? "empty" : "indexed", content: info.text, color, batch, batch_label: label, digest: info.digest };
    indexDoc(d); docs.set(d.id, d); keys.add(key);
    persist("docs", "readwrite", (s) => s.put(record(d)));
    return d;
  }
  function removeDoc(id) {
    const d = docs.get(id); if (!d) return false;
    docs.delete(id);
    for (const t of d.terms) { const m = postings.get(t); if (m) { m.delete(id); if (!m.size) postings.delete(t); } }
    keys.delete(d.path + "\0" + d.digest);
    persist("docs", "readwrite", (s) => s.delete(id));
    return true;
  }
  function renameDoc(id, newName) {
    const d = docs.get(id); if (!d) return false;
    const orig = splitext(d.name)[1], supplied = splitext(newName)[1];
    if (supplied && supplied.toLowerCase() !== orig.toLowerCase()) throw new ValueErr(`Keep the original ${orig} file extension.`);
    const base = (supplied ? newName.slice(0, -supplied.length) : newName).replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, "").trim().replace(/\.+$/, "");
    if (!base || base === "." || base === "..") throw new ValueErr("Enter a valid file name.");
    d.name = (base.slice(0, 110) + orig).slice(0, 120);
    persist("docs", "readwrite", (s) => s.put(record(d)));
    return true;
  }
  function renameBatch(batch, label) {
    const list = [...docs.values()].filter((d) => d.batch === batch);
    if (!list.length) return false;
    label = String(label).trim().slice(0, 80);
    if (!label) throw new ValueErr("Enter a valid folder name.");
    for (const d of list) { d.batch_label = label; persist("docs", "readwrite", (s) => s.put(record(d))); }
    return true;
  }
  const listing = () => [...docs.values()].map(pub).sort((a, b) => (a.uploaded_at < b.uploaded_at ? 1 : a.uploaded_at > b.uploaded_at ? -1 : 0));

  /* ---------------- search (port of search.py + ranking.py) ---------------- */
  function parseQuery(query) {
    const quoted = Array.from(query.matchAll(/"([^"]+)"/g), (m) => m[1]);
    const rest = query.replace(/"[^"]*"/g, " "), phrases = [];
    for (const q of quoted) { const t = tokenize(q).map((x) => x[0]); if (t.length) phrases.push([t, true]); }
    let loose = tokenize(rest).map((x) => x[0]);
    if (loose.length > 2) { const useful = loose.filter((t) => !STOP.has(t)); if (useful.length) loose = useful; }
    if (!quoted.length && loose.length >= 2) phrases.push([loose, false]);
    const terms = [];
    for (const tokens of [...phrases.map((p) => p[0]), loose]) for (const t of tokens) if (!terms.includes(t)) terms.push(t);
    const expanded = [...terms];
    for (const t of terms) for (const s of (SYN[t] || "").split(" ")) if (s && !expanded.includes(s)) expanded.push(s);
    return { terms: expanded, phrases };
  }
  function phraseHits(id, phrase) {
    const first = postings.get(phrase[0])?.get(id); if (!first) return [];
    const rest = phrase.slice(1).map((t) => new Set(postings.get(t)?.get(id) || []));
    return first.filter((p) => rest.every((s, i) => s.has(p + i + 1)));
  }
  function bisectLeft(arr, x) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < x) lo = m + 1; else hi = m; } return lo; }
  const isSpace = (c) => /\s/.test(c);
  function snippets(doc, anchors, spans, radius = 110, limit = 5) {
    const text = doc.content, n = text.length, windows = [], out = [], starts = spans.map((s) => s[0]);
    for (const idx of anchors) {
      const [s, e] = doc.offsets[idx];
      let a = Math.max(0, s - radius), b = Math.min(n, e + radius);
      while (a > 0 && a < s && !isSpace(text[a - 1])) a++;
      let steps = 0;
      while (b < n && !isSpace(text[b]) && steps < 20) { b++; steps++; }
      if (windows.some(([w0, w1]) => a < w1 && b > w0)) continue;
      windows.push([a, b]);
      const raw = text.slice(a, b).replace(/[\n\r\t]/g, " "), base = a + (raw.length - raw.trimStart().length), seg = raw.trim(), marks = [];
      for (let i = bisectLeft(starts, base); i < spans.length && spans[i][1] <= base + seg.length; i++)
        if (spans[i][0] >= base) marks.push([spans[i][0] - base, spans[i][1] - base]);
      out.push({ text: seg, highlights: marks, before: base > 0, after: base + seg.length < n });
      if (out.length >= limit) break;
    }
    return out;
  }
  const byPos = (a, b) => a[0] - b[0] || a[1] - b[1];
  function documentHighlights(doc, query) {
    const { terms } = parseQuery(query);
    return terms.flatMap((t) => (postings.get(t)?.get(doc.id) || []).map((i) => doc.offsets[i])).sort(byPos).map((s) => [...s]);
  }
  function search(query, maxResults = 100) {
    const t0 = performance.now(), parsed = parseQuery(query || "");
    if (!parsed.terms.length) throw new ValueErr("Please type a word or phrase to search for.");
    const cand = new Set(); for (const t of parsed.terms) for (const id of postings.get(t)?.keys() || []) cand.add(id);
    let results = [];
    for (const id of cand) {
      const doc = docs.get(id), per = {};
      for (const t of parsed.terms) { const l = postings.get(t)?.get(id); if (l) per[t] = l; }
      let phraseTotal = 0, starts = [], skip = false;
      for (const [tokens, required] of parsed.phrases) {
        const hits = phraseHits(id, tokens);
        if (required && !hits.length) { skip = true; break; }
        phraseTotal += hits.length; starts = starts.concat(hits);
      }
      if (skip) continue;
      const names = Object.keys(per), occ = names.reduce((a, t) => a + per[t].length, 0);
      const spans = names.flatMap((t) => per[t].map((i) => doc.offsets[i])).sort(byPos);
      const rarest = [...names].sort((x, y) => postings.get(x).size - postings.get(y).size);
      const anchors = starts.sort((a, b) => a - b).slice(0, 3).concat(rarest.map((t) => per[t][0]));
      results.push({ ...pub(doc), score: 5 * phraseTotal + 2 * names.length + occ, phrases: phraseTotal, terms_matched: names.length,
        terms_total: parsed.terms.length, matches: occ, snippets: snippets(doc, anchors, spans) });
    }
    results.sort((a, b) => b.score - a.score || (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1));
    const top = results.length ? results[0].score : 1;
    results.forEach((r) => { r.percent = Math.max(1, Math.round((100 * r.score) / top)); });
    return { query, terms: parsed.terms, total: results.length, results: results.slice(0, maxResults),
      answer: results.length && results[0].snippets.length ? results[0].snippets[0].text : "", took_ms: Math.round((performance.now() - t0) * 10) / 10 };
  }

  /* ---------------- the API ---------------- */
  const ok = (message = "OK", data = {}, status = 200) => [status, { success: true, message, ...data }];
  const fail = (message, status = 400, data = {}) => [status, { success: false, message, error: message, ...data }];
  const cleanLabel = (v) => (String(v || "").replace(/[\x00-\x1f\x7f<>]/g, "").trim().slice(0, 80)) || "Uploaded files";

  async function handleUpload(fd, keepPaths) {
    const files = fd ? fd.getAll("files") : [];
    if (!files.length) return fail("No files were received. Please choose a folder or supported .txt, .pdf or .docx files.");
    const paths = fd.getAll("paths");
    let color = String(fd.get("color") || ""); if (!/^#[0-9a-fA-F]{6}$/.test(color)) color = DEFAULT_COLOR;
    let batch = String(fd.get("batch") || ""); if (!/^[A-Za-z0-9_-]{1,40}$/.test(batch)) batch = uid();
    const label = cleanLabel(fd.get("label")), results = [], added = [], counts = { indexed: 0, empty: 0, duplicate: 0, rejected: 0, error: 0 };
    for (let i = 0; i < files.length; i++) {
      const f = files[i]; let shown = f.name || "unnamed file", status, message;
      try {
        const info = await processFile(keepPaths && i < paths.length ? paths[i] : f.name, f.name, f);
        shown = info.path;
        const doc = addDoc(info, color, batch, label);
        status = doc.status; added.push(pub(doc));
        message = status === "indexed" ? "Indexed" : "Empty file - skipped indexing";
      } catch (e) {
        if (e instanceof Duplicate) { status = "duplicate"; message = "Already in your library"; }
        else if (e instanceof ProcessingError) { status = /Unsupported|20 MB/.test(e.message) ? "rejected" : "error"; message = e.message; }
        else { status = "error"; message = "This file could not be read."; console.error(e); }
      }
      counts[status]++; results.push({ name: shown, status, message });
    }
    return ok(`${counts.indexed} file(s) indexed`, { documents: added, results, counts, batch });
  }

  async function route(method, path, init) {
    await ready;
    const u = new URL(path, "http://x"), p = u.pathname, body = init && init.body, json = () => { try { return JSON.parse(body) || {}; } catch { return {}; } };
    let m;
    try {
      if (p === "/api/config" && method === "GET") return ok("OK", { max_file_mb: MAX_FILE / 1048576, formats: ALLOWED });
      if (p === "/api/upload" && method === "POST") return await handleUpload(body, false);
      if (p === "/api/upload-folder" && method === "POST") return await handleUpload(body, true);
      if (p === "/api/files" && method === "GET") {
        const l = listing(); return ok("OK", { documents: l, total: l.length, indexed: l.filter((d) => d.status === "indexed").length, terms: postings.size });
      }
      if (p === "/api/files" && method === "DELETE") {
        docs.clear(); postings.clear(); keys.clear(); persist("docs", "readwrite", (s) => s.clear()); return ok("Library cleared.");
      }
      if ((m = p.match(/^\/api\/files\/([^/]+)$/))) {
        const id = decodeURIComponent(m[1]), doc = docs.get(id);
        if (method === "GET") {
          if (!doc) return fail("That document no longer exists.", 404);
          const q = u.searchParams.get("q") || "";
          return ok("OK", { document: pub(doc), content: doc.content.slice(0, 300000), truncated: doc.content.length > 300000, highlights: q ? documentHighlights(doc, q) : [] });
        }
        if (method === "DELETE") return removeDoc(id) ? ok("Document removed.") : fail("That document no longer exists.", 404);
        if (method === "PATCH") {
          const name = json().name;
          if (typeof name !== "string" || !name.trim()) return fail("Enter a valid document name.");
          return renameDoc(id, name.trim()) ? ok("Document renamed.", { document: pub(docs.get(id)) }) : fail("That document no longer exists.", 404);
        }
      }
      if ((m = p.match(/^\/api\/folders\/([^/]+)$/)) && method === "PATCH") {
        const label = json().label;
        if (typeof label !== "string" || !label.trim()) return fail("Enter a valid folder name.");
        const id = decodeURIComponent(m[1]);
        return renameBatch(id, cleanLabel(label)) ? ok("Folder renamed.", { folder: { id, label: cleanLabel(label) } }) : fail("That folder no longer exists.", 404);
      }
      if (p === "/api/search" && method === "POST") {
        const b = json(), q = b.query;
        if (typeof q !== "string" || !q.trim()) return fail("Please type a word or phrase to search for.");
        const data = search(q.trim().slice(0, 300));
        if (!b.live) {
          const entry = { query: q.trim().slice(0, 300), time: new Date().toISOString().slice(0, 19) + "+00:00", results: data.total };
          const old = history.filter((h) => h.query.toLowerCase() === entry.query.toLowerCase());
          history = history.filter((h) => !old.includes(h));
          for (const h of old) persist("history", "readwrite", (s) => s.delete(h.id));
          await persist("history", "readwrite", (s) => s.add(entry)).then(async () => { history = ((await run("history", "readonly", (s) => s.getAll()).catch(() => [])) || []).sort((a, b) => b.id - a.id); });
          for (const h of history.slice(100)) persist("history", "readwrite", (s) => s.delete(h.id));
          history = history.slice(0, 100);
        }
        return ok(`${data.total} result(s)`, data);
      }
      if (p === "/api/history" && method === "GET") return ok("OK", { history: history.map((h) => ({ query: h.query, time: h.time, results: h.results })) });
      if (p === "/api/history" && method === "DELETE") { history = []; persist("history", "readwrite", (s) => s.clear()); return ok("Search history cleared."); }
      return fail("Not found.", 404);
    } catch (e) {
      if (e instanceof ValueErr) return fail(e.message);
      console.error(e); return fail("Something went wrong. Please try again.", 500);
    }
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input && input.url;
    if (typeof url !== "string" || !url.startsWith("/api/")) return realFetch(input, init);
    const [status, data] = await route(((init && init.method) || "GET").toUpperCase(), url, init);
    return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  };
})();
