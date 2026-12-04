/* ==========================================================
   Relerch — script.js
   Talks to Flask (/api/...), switches views, runs the upload animation.
   User text is always inserted with textContent / DOM nodes, never innerHTML.
   ========================================================== */
"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Each upload gets the next colour. The folder keeps it everywhere in the app.
const PALETTE = ["#1FB5C2", "#8A7CF2", "#FF8A4C", "#3D9BF0", "#45BF74", "#F25C84", "#F2B81C", "#B65AE0"];
const state = { files: [], total: 0, indexed: 0, terms: 0, view: "dashboard", batchFilter: null, last: null, busy: false };
let MAX_MB = 5;

/* ---------- tiny helpers ---------- */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k === "style") for (const [p, val] of Object.entries(v)) el.style.setProperty(p, val);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
const icon = (name) => h("i", { "data-lucide": name });
const refreshIcons = () => { if (window.lucide) window.lucide.createIcons(); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uid = () => Math.random().toString(36).slice(2, 12);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const fmtSize = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`);
function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

async function api(path, opts) {
  try {
    const res = await fetch(path, opts);
    return await res.json().catch(() => ({ success: false, message: "Unexpected reply from the server." }));
  } catch {
    return { success: false, message: "Can't reach the Relerch server. Is it still running?" };
  }
}

function toast(message, kind = "info") {
  const t = h("div", { class: `toast ${kind}`, text: message });
  $("#toasts").append(t);
  setTimeout(() => t.remove(), 4200);
}

/* ---------- views ---------- */
function switchView(name) {
  state.view = name;
  $$(".view").forEach((v) => (v.hidden = v.id !== `view-${name}`));
  $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  $("#sidebar").classList.remove("open");
  $(".content").scrollTop = 0;
  if (name === "files") renderFiles();
}

/* ---------- data ---------- */
async function loadFiles() {
  const d = await api("/api/files");
  if (!d.success) return toast(d.message, "error");
  Object.assign(state, { files: d.documents, total: d.total, indexed: d.indexed, terms: d.terms });
}

function batches() {
  const map = new Map();
  for (const f of state.files) {
    const b = map.get(f.batch) || { id: f.batch, label: f.batch_label, color: f.color, count: 0, size: 0, latest: "" };
    b.count++; b.size += f.size;
    if (f.uploaded_at > b.latest) b.latest = f.uploaded_at;
    map.set(f.batch, b);
  }
  return [...map.values()].sort((a, b) => (a.latest < b.latest ? 1 : -1));
}

/* ---------- history (browser session) ---------- */
const getHistory = () => { try { return JSON.parse(sessionStorage.getItem("relerch.history")) || []; } catch { return []; } };
async function syncHistory() {
  const d = await api("/api/history");
  if (d.success) {
    const list = d.history.map(x => ({ q: x.query, t: new Date(x.time).getTime(), n: x.results }));
    try { sessionStorage.setItem("relerch.history", JSON.stringify(list)); } catch {}
    renderHistory();
  }
}
function addHistory(q, n) {
  const list = getHistory().filter((x) => x.q.toLowerCase() !== q.toLowerCase());
  list.unshift({ q, t: Date.now(), n });
  try { sessionStorage.setItem("relerch.history", JSON.stringify(list.slice(0, 30))); } catch { /* storage full: ignore */ }
  renderHistory();
}

/* ---------- rendering ---------- */
function renderAll() {
  $("#statTotal").textContent = state.total;
  $("#statIndexed").textContent = state.indexed;
  $("#statTerms").textContent = state.terms.toLocaleString();
  $("#navCount").textContent = state.total;
  $("#topStat").textContent = `${plural(state.indexed, "document")} indexed`;
  renderFolders(); renderRecentDocs(); renderHistory(); renderFiles(); renderResults();
  refreshIcons();
}

function folderCard(b, onclick, active) {
  const card = h("button", { class: `folder-card${active ? " active" : ""}${b.id === state.freshBatch ? " fresh" : ""}`, style: { "--c": b.color }, onclick, "aria-label": `Open folder ${b.label}, ${plural(b.count, "item")}` },
    h("span", { class: "ft", text: b.label }),
    h("span", { class: "fm" }, h("span", {}, h("i", { class: "dot" }), fmtSize(b.size)), h("span", { text: plural(b.count, "item") })));
  return h("div", { class: "folder-wrap" }, card,
    h("button", { class: "folder-rename icon-btn", title: "Rename folder", "aria-label": `Rename folder ${b.label}`, onclick: (e) => { e.stopPropagation(); renameFolder(b); } }, icon("pencil")));
}
const addCard = () => h("button", { class: "folder-card add", onclick: () => $("#folderInput").click() }, icon("plus"), h("span", { text: "Add folder" }));

function renderFolders() {
  const all = batches();
  $("#folderCount").textContent = all.length;
  $("#folderCount2").textContent = all.length;
  $("#dashFolders").replaceChildren(...all.slice(0, 5).map((b) => folderCard(b, () => { state.batchFilter = b.id; switchView("files"); })), addCard());
  $("#filesFolders").replaceChildren(...all.map((b) => folderCard(b, () => { state.batchFilter = state.batchFilter === b.id ? null : b.id; renderFiles(); }, state.batchFilter === b.id)), addCard());
  const side = $("#sideFolders");
  side.replaceChildren(...(all.length ? all.map((b) => h("button", { class: "side-folder", onclick: () => { state.batchFilter = b.id; switchView("files"); } },
    h("span", { class: "sw", style: { "--c": b.color } }), h("span", { text: b.label }), h("span", { class: "nav-count", text: b.count }))) : [h("p", { class: "side-empty", text: "No folders yet" })]));
}

function renderRecentDocs() {
  const box = $("#recentDocs");
  if (!state.files.length) return box.replaceChildren(h("div", { class: "empty" }, h("strong", { text: "Nothing here yet" }), "Upload a folder or supported documents to begin."));
  box.replaceChildren(...state.files.slice(0, 5).map((f) => h("button", { class: "row-btn", style: { "--c": f.color }, onclick: () => openPreview(f, null, "") },
    h("span", { class: "sw" }), h("span", { class: "grow" }, h("span", { class: "t", text: f.name }), h("span", { class: "s", text: `${f.path} · ${ago(f.uploaded_at)}` })), icon("eye"))));
}

function renderHistory() {
  const list = getHistory();
  const row = (x) => h("button", { class: "row-btn", onclick: () => runSearch(x.q) }, icon("clock"),
    h("span", { class: "grow" }, h("span", { class: "t", text: x.q }), h("span", { class: "s", text: `${new Date(x.t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` })),
    h("span", { class: "pill", text: plural(x.n, "result") }));
  const empty = h("div", { class: "empty" }, h("strong", { text: "No searches yet" }), "Your recent searches will appear here.");
  $("#historyList").replaceChildren(...(list.length ? list.map(row) : [empty]));
  $("#recentSearches").replaceChildren(...(list.length ? list.slice(0, 5).map(row) : [h("div", { class: "empty" }, h("strong", { text: "No searches yet" }), "Try searching for a word or \"an exact phrase\".")]));
  refreshIcons();
}

function renderFiles() {
  const f = state.batchFilter ? state.files.filter((x) => x.batch === state.batchFilter) : state.files;
  const b = batches().find((x) => x.id === state.batchFilter);
  if (state.batchFilter && !b) state.batchFilter = null;
  $("#filesMeta").textContent = `${plural(state.total, "document")} · ${plural(state.indexed, "indexed file")}`;
  $("#tableTitle").textContent = b ? b.label : "Documents";
  $("#showAllFiles").hidden = !state.batchFilter;
  $("#filesBody").replaceChildren(...(f.length ? f.map((d) => h("tr", {},
    h("td", {}, h("span", { class: "cell-name", style: { "--c": d.color } }, h("i", { class: "sw" }), d.name)),
    h("td", { class: "td-path", text: d.path, title: d.path }),
    h("td", { text: fmtSize(d.size) }),
    h("td", { text: ago(d.uploaded_at) }),
    h("td", {}, h("span", { class: `chip ${d.status}`, text: d.status === "indexed" ? "Indexed" : "Empty · skipped" })),
    h("td", {}, h("div", { class: "btn-row" },
      h("button", { class: "icon-btn", "aria-label": `Rename ${d.name}`, title: "Rename file", onclick: () => renameFile(d) }, icon("pencil")),
      d.status === "indexed" ? h("button", { class: "icon-btn", "aria-label": `Preview ${d.name}`, title: "Preview file", onclick: () => openPreview(d, null, "") }, icon("eye")) : null,
      h("button", { class: "icon-btn", "aria-label": `Remove ${d.name}`, title: "Remove file", onclick: () => removeFile(d) }, icon("trash-2")))))) :
    [h("tr", {}, h("td", { colspan: 6 }, h("div", { class: "empty" }, h("strong", { text: "No documents yet" }), "Use Add folder or Add files to get started.")))]));
  refreshIcons();
}

function highlight(el, text, spans) {
  let pos = 0;
  for (const [s, e] of spans) {
    if (s < pos) continue;
    el.append(text.slice(pos, s), h("mark", { text: text.slice(s, e) }));
    pos = e;
  }
  el.append(text.slice(pos));
  return el;
}

function makeSnippet(sn, cls = "snippet") {
  const p = h("p", { class: cls }, sn.before ? "… " : "");
  highlight(p, sn.text, sn.highlights);
  if (sn.after) p.append(" …");
  return p;
}

function renderResults() {
  const d = state.last, list = $("#resultsList");
  if (!d) {
    $("#answerPanel").hidden = true;
    $("#resultsMeta").textContent = 'Search for a word or an "exact phrase" to see ranked results.';
    return list.replaceChildren(h("div", { class: "panel" }, h("div", { class: "empty" }, h("strong", { text: "Nothing searched yet" }), "Use the search bar above.")));
  }
  $("#resultsMeta").textContent = `${plural(d.total, "document")} for “${d.query}” · ${d.took_ms} ms. Score = 5 × exact phrases + 2 × words matched + 1 × occurrences.`;
  if (!d.results.length) {
    $("#answerPanel").hidden = true;
    const msg = state.total ? "Try different words, or check the spelling." : "Your library is empty — add some files first.";
    return list.replaceChildren(h("div", { class: "panel" }, h("div", { class: "empty" }, h("strong", { text: "No matching documents" }), msg)));
  }
  const type = $("#typeFilter")?.value || "all", sort = $("#sortFilter")?.value || "relevance", min = Number($("#minFilter")?.value || 0);
  let visible = d.results.filter(r => (type === "all" || r.name.split(".").pop().toLowerCase() === type) && r.percent >= min);
  if (sort === "name") visible.sort((a,b) => a.name.localeCompare(b.name));
  if (sort === "recent") visible.sort((a,b) => b.uploaded_at.localeCompare(a.uploaded_at));
  const answer = $("#answerPanel");
  if (d.answer) { answer.hidden = false; answer.replaceChildren(h("strong", { text: "Quick answer from your documents" }), h("p", { text: d.answer })); } else answer.hidden = true;
  list.replaceChildren(...visible.map((r) => h("article", { class: "result", style: { "--c": r.color } },
    h("div", { class: "res-top" },
      h("div", {}, h("h3", { class: "res-name", text: r.name }), h("p", { class: "res-path mono", text: r.path })),
      h("div", { class: "score", title: `Raw score ${r.score}` }, h("b", { text: r.percent }), " ", h("small", { text: "/ 100" }), h("div", { class: "bar" }, h("span", { style: { width: `${r.percent}%` } })))),
    r.snippets[0] ? makeSnippet(r.snippets[0]) : null,
    h("div", { class: "res-foot" },
      h("div", { class: "facts" },
        h("span", { class: "fact", text: plural(r.matches, "occurrence") }),
        h("span", { class: "fact", text: `${r.terms_matched}/${r.terms_total} words` }),
        r.phrases ? h("span", { class: "fact", text: plural(r.phrases, "exact phrase") }) : null),
      h("button", { class: "btn small", onclick: () => openPreview(r, r, d.query) }, icon("eye"), "Open preview")))));
  if (!visible.length && d.results.length) list.replaceChildren(h("div", { class: "empty" }, h("strong", { text: "No results match these filters" }), "Adjust the format or match threshold."));
  refreshIcons();
}

/* ---------- search ---------- */
let liveTimer = null, liveSequence = 0;
async function liveSearch(q) {
  q = (q || "").trim();
  clearTimeout(liveTimer);
  if (!q) { state.last = null; if (state.view === "results") renderResults(); return; }
  liveTimer = setTimeout(async () => {
    const seq = ++liveSequence;
    const d = await api("/api/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: q, live: true }) });
    if (seq !== liveSequence || $("#searchInput").value.trim() !== q) return;
    if (!d.success) return;
    state.last = d;
    if (state.view !== "results") switchView("results");
    renderResults();
  }, 220);
}
async function runSearch(q) {
  q = (q || "").trim();
  if (!q) { toast("Please type a word or phrase to search for."); $("#searchInput").focus(); return; }
  $("#searchInput").value = q;
  const d = await api("/api/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: q }) });
  if (!d.success) return toast(d.message, "error");
  state.last = d;
  addHistory(q, d.total);
  await syncHistory();
  renderResults();
  switchView("results");
}

/* ---------- preview dialog ---------- */
let pvDoc = null, pvQuery = "", pvResult = null, pvFull = false;
async function openPreview(doc, result, query) {
  pvDoc = doc; pvResult = result; pvQuery = query; pvFull = !result || !result.snippets.length;
  $("#pvTitle").textContent = doc.name;
  $("#pvPath").textContent = doc.path;
  $("#preview").style.setProperty("--c", doc.color);
  $("#pvToggle").hidden = pvFull;
  await drawPreview();
  $("#preview").showModal();
}
async function drawPreview() {
  const body = $("#pvBody");
  if (!pvFull) {
    body.replaceChildren(...pvResult.snippets.map((s) => makeSnippet(s)));
    $("#pvToggle").textContent = "Show full document";
    return;
  }
  body.replaceChildren(h("p", { class: "muted", text: "Loading…" }));
  const d = await api(`/api/files/${pvDoc.id}?q=${encodeURIComponent(pvQuery)}`);
  if (!d.success) return body.replaceChildren(h("p", { text: d.message }));
  const pre = highlight(h("pre"), d.content, d.highlights);
  body.replaceChildren(pre, d.truncated ? h("p", { class: "muted", text: "Preview shortened to the first 300,000 characters." }) : null);
  $("#pvToggle").textContent = "Show matching sections";
}

/* ---------- file actions ---------- */
async function renameFolder(folder) {
  const entered = window.prompt("Choose a new folder name:", folder.label);
  if (entered === null) return;
  const label = entered.trim();
  if (!label) return toast("Please enter a folder name.", "error");
  const d = await api(`/api/folders/${encodeURIComponent(folder.id)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label })
  });
  if (!d.success) return toast(d.message, "error");
  await loadFiles(); renderAll();
  toast("Folder name saved.");
}

async function renameFile(doc) {
  const extension = (doc.name.match(/\.[^.]+$/) || [""])[0];
  const currentBase = extension ? doc.name.slice(0, -extension.length) : doc.name;
  const entered = window.prompt(`Choose a new name. The ${extension || "file"} extension will be kept:`, currentBase);
  if (entered === null) return;
  const base = entered.trim();
  if (!base) return toast("Please enter a file name.", "error");
  const d = await api(`/api/files/${doc.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: base }) });
  if (!d.success) return toast(d.message, "error");
  await loadFiles(); renderAll();
  if (pvDoc && pvDoc.id === doc.id) { pvDoc = state.files.find((f) => f.id === doc.id) || pvDoc; $("#pvTitle").textContent = pvDoc.name; }
  toast("File name saved.");
}
async function removeFile(doc) {
  const d = await api(`/api/files/${doc.id}`, { method: "DELETE" });
  if (!d.success) toast(d.message, "error");
  else toast(`Removed ${doc.name}`);
  if (state.last) {   // also drop it from the results on screen
    state.last.results = state.last.results.filter((r) => r.id !== doc.id);
    state.last.total = state.last.results.length;
  }
  await loadFiles(); renderAll();
}

/* ==========================================================
   UPLOAD + ANIMATION
   Every route in (Select Folder, Upload Files, drag & drop) ends up in ingest().
   ========================================================== */
function nextColor() {
  const last = sessionStorage.getItem("relerch.lastColor");
  const inUse = new Set(state.files.map((f) => f.color.toLowerCase()));
  const pool = PALETTE.filter((c) => c !== last);
  const fresh = pool.filter((c) => !inUse.has(c.toLowerCase()));
  const from = fresh.length ? fresh : pool;
  const pick = from[Math.floor(Math.random() * from.length)];
  sessionStorage.setItem("relerch.lastColor", pick);
  return pick;
}

function batchLabel(items) {
  const withFolder = items.filter((i) => i.path.includes("/"));
  if (withFolder.length === items.length) {
    const tops = new Set(items.map((i) => i.path.split("/")[0]));
    return tops.size === 1 ? [...tops][0] : "Dropped folders";
  }
  return `Files · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

function setUpState(s) { $("#upCard").dataset.state = s; }

async function ingest(items) {
  if (state.busy) return toast("An import is already running — one moment.");
  if (!items.length) return toast("Invalid selection: no files were found.", "error");

  const supported = [], notes = [];
  let unsupported = 0;
  for (const it of items) {
    if (!/\.(txt|pdf|docx)$/i.test(it.path)) unsupported++;
    else if (it.file.size > MAX_MB * 1048576) notes.push(`${it.path}: larger than ${MAX_MB} MB, skipped`);
    else supported.push(it);
  }
  if (!supported.length) return toast(`No importable .txt, .pdf or .docx files found${unsupported ? ` (${plural(unsupported, "unsupported file")} ignored)` : ""}.`, "error");

  state.busy = true;
  const color = nextColor(), batch = uid(), label = batchLabel(supported);
  const useFolderRoute = supported.some((i) => i.path.includes("/"));
  const card = $("#upCard");
  card.style.setProperty("--c", color);
  $("#upTitle").textContent = "Upload Files";
  $("#upSub").textContent = `${plural(supported.length, "file")} ready`;
  $("#upBar").style.width = "0";
  $("#upNotes").replaceChildren();
  $("#upDone").hidden = true;
  $("#impCount").textContent = "0 files";
  setUpState("pre");
  $("#overlay").hidden = false;
  card.style.animation = "none"; void card.offsetWidth; card.style.animation = "";   // replay the pop-in

  await sleep(750);                       // let the documents fan out…
  setUpState("uploading");                // …then they collapse into the folder
  $("#upTitle").textContent = "Uploading Files";
  $("#upSub").textContent = label;

  // The counter climbs smoothly towards the real number of files the server has accepted.
  let shown = 0, target = 0;
  const step = Math.max(1, Math.ceil(supported.length / 36));
  const ticker = setInterval(() => {
    if (shown < target) { shown = Math.min(target, shown + step); $("#impCount").textContent = plural(shown, "file"); }
  }, 60);

  // Send in small batches so big folders show real progress.
  const chunks = []; let cur = [], bytes = 0;
  for (const it of supported) {
    if (cur.length && (cur.length >= 25 || bytes + it.file.size > 20 * 1048576)) { chunks.push(cur); cur = []; bytes = 0; }
    cur.push(it); bytes += it.file.size;
  }
  if (cur.length) chunks.push(cur);

  const t0 = Date.now(), totals = { indexed: 0, empty: 0, duplicate: 0, rejected: 0, error: 0 };
  let processed = 0;
  for (const chunk of chunks) {
    const fd = new FormData();
    chunk.forEach((it) => { fd.append("files", it.file, it.file.name); fd.append("paths", it.path); });
    fd.append("color", color); fd.append("batch", batch); fd.append("label", label);
    const d = await api(useFolderRoute ? "/api/upload-folder" : "/api/upload", { method: "POST", body: fd });
    processed += chunk.length;
    if (d.success) {
      for (const k of Object.keys(totals)) totals[k] += d.counts[k] || 0;
      target = totals.indexed;
      d.results.filter((r) => r.status !== "indexed").forEach((r) => notes.push(`${r.name}: ${r.message}`));
    } else {
      totals.error += chunk.length;
      notes.push(d.message);
    }
    $("#upBar").style.width = `${Math.round((processed / supported.length) * 100)}%`;
  }
  while (shown < target) await sleep(60);
  await sleep(Math.max(0, 1900 - (Date.now() - t0)));   // keep the animation visible for a moment
  clearInterval(ticker);

  state.freshBatch = totals.indexed + totals.empty ? batch : null;
  await loadFiles(); renderAll();

  const added = totals.indexed + totals.empty;
  if (unsupported) notes.unshift(`${plural(unsupported, "unsupported file")} ignored`);
  const shownNotes = notes.slice(0, 6);
  if (notes.length > 6) shownNotes.push(`…and ${notes.length - 6} more`);
  $("#upNotes").replaceChildren(...shownNotes.map((n) => h("li", { text: n })));
  if (added) {
    setUpState("done");
    $("#upTitle").textContent = "Import Successful";
    $("#upSub").textContent = `${plural(totals.indexed, "file")} from “${label}” ${totals.indexed === 1 ? "is" : "are"} now searchable.`;
  } else {
    setUpState("failed");
    $("#upTitle").textContent = "Nothing was imported";
    $("#upSub").textContent = "Every file was skipped. See the details below.";
  }
  $("#upBar").style.width = "100%";
  $("#upDone").hidden = false;
  $("#upDone").focus();
  state.busy = false;
}

function closeOverlay() {
  if (state.busy) return;
  $("#overlay").hidden = true;
  state.freshBatch = null;
  renderFolders(); refreshIcons();
}

/* ---- ways to bring files in ---- */
async function itemsFromDrop(dt) {
  // The entries must be grabbed synchronously, before the first "await".
  const entries = [...dt.items].filter((i) => i.kind === "file").map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
  const out = [];
  if (entries.some(Boolean)) {
    for (const e of entries) if (e) await walk(e, "", out);
  } else {
    for (const f of dt.files) out.push({ file: f, path: f.name });
  }
  return out;
}
async function walk(entry, prefix, out) {
  if (entry.isFile) {
    const file = await new Promise((res) => entry.file(res, () => res(null)));
    if (file) out.push({ file, path: prefix + entry.name });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    let batch;
    do {
      batch = await new Promise((res) => reader.readEntries(res, () => res([])));
      for (const child of batch) await walk(child, `${prefix}${entry.name}/`, out);
    } while (batch.length);
  }
}

function bindUploads() {
  const openFolder = () => $("#folderInput").click(), openFiles = () => $("#fileInput").click();
  $("#pickFolder").onclick = openFolder; $("#addFolder2").onclick = openFolder;
  $("#pickFiles").onclick = openFiles; $("#addFiles2").onclick = openFiles;

  $("#fileInput").addEventListener("change", (e) => {
    const items = [...e.target.files].map((f) => ({ file: f, path: f.name }));
    e.target.value = "";
    ingest(items);
  });
  $("#folderInput").addEventListener("change", (e) => {
    const items = [...e.target.files].map((f) => ({ file: f, path: f.webkitRelativePath || f.name }));
    e.target.value = "";
    if (!items.length) return toast("That folder is empty or couldn't be read.", "error");
    ingest(items);
  });

  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  window.addEventListener("dragenter", (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; $("#dropHint").hidden = false; $("#dropCard").classList.add("over"); });
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener("dragleave", (e) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) { $("#dropHint").hidden = true; $("#dropCard").classList.remove("over"); } });
  window.addEventListener("drop", async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0;
    $("#dropHint").hidden = true; $("#dropCard").classList.remove("over");
    ingest(await itemsFromDrop(e.dataTransfer));
  });

  $("#upDone").onclick = closeOverlay;
  $("#overlay").addEventListener("click", (e) => { if (e.target.id === "overlay") closeOverlay(); });
}

/* ---------- chrome: nav, theme, dialogs, shortcuts ---------- */
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem("relerch.theme", t);
  $$("[data-theme-set]").forEach((b) => b.classList.toggle("on", b.dataset.themeSet === t));
}

function bindChrome() {
  $$(".nav-item").forEach((b) => b.addEventListener("click", () => { if (b.dataset.view === "files") state.batchFilter = null; switchView(b.dataset.view); }));
  $$("[data-goto]").forEach((b) => b.addEventListener("click", () => switchView(b.dataset.goto)));
  $("#showAllFiles").onclick = () => { state.batchFilter = null; renderFiles(); renderFolders(); refreshIcons(); };
  $("#searchForm").addEventListener("submit", (e) => { e.preventDefault(); runSearch($("#searchInput").value); });
  $("#searchInput").addEventListener("input", e => liveSearch(e.target.value));
  ["#typeFilter", "#sortFilter", "#minFilter"].forEach(sel => $(sel).addEventListener("change", renderResults));

  const app = $("#app");
  if (localStorage.getItem("relerch.collapsed") === "1") app.classList.add("collapsed");
  const syncCollapseIcon = () => { $("#collapseBtn").replaceChildren(icon(app.classList.contains("collapsed") ? "panel-left-open" : "panel-left-close")); refreshIcons(); };
  $("#collapseBtn").onclick = () => { app.classList.toggle("collapsed"); localStorage.setItem("relerch.collapsed", app.classList.contains("collapsed") ? "1" : "0"); syncCollapseIcon(); };
  syncCollapseIcon();
  $("#menuBtn").onclick = () => $("#sidebar").classList.toggle("open");

  $$("[data-theme-set]").forEach((b) => b.addEventListener("click", () => setTheme(b.dataset.themeSet)));
  setTheme(document.documentElement.dataset.theme || "light");

  const wipeHistory = async () => { sessionStorage.removeItem("relerch.history"); await api("/api/history", { method: "DELETE" }); renderHistory(); toast("Search history cleared."); };
  $("#clearHistory").onclick = wipeHistory; $("#clearHistory2").onclick = wipeHistory;

  $("#clearLibrary").onclick = () => { if (!state.total) return toast("The library is already empty."); $("#confirm").showModal(); };
  $("#cfNo").onclick = () => $("#confirm").close();
  $("#cfYes").onclick = async () => {
    $("#confirm").close();
    const d = await api("/api/files", { method: "DELETE" });
    if (!d.success) return toast(d.message, "error");
    state.last = null; state.batchFilter = null;
    await loadFiles(); renderAll(); toast("Library cleared.");
  };

  $("#pvClose").onclick = () => $("#preview").close();
  $("#pvToggle").onclick = async () => { pvFull = !pvFull; await drawPreview(); };
  $$("dialog").forEach((d) => d.addEventListener("click", (e) => { if (e.target === d) d.close(); }));

  document.addEventListener("keydown", (e) => {
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
    if (e.key === "/" && !typing && !document.querySelector("dialog[open]")) { e.preventDefault(); $("#searchInput").focus(); }
    if (e.key === "Escape" && !$("#overlay").hidden) closeOverlay();
  });
}

/* ---------- files handed over by the landing page (IndexedDB) ---------- */
function takeHandoff() {
  return new Promise((res) => {
    const r = indexedDB.open("relerch-handoff", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("q");
    r.onerror = () => res([]);
    r.onsuccess = () => {
      const db = r.result, tx = db.transaction("q", "readwrite"), st = tx.objectStore("q"), get = st.get("items");
      get.onsuccess = () => { st.delete("items"); };
      tx.oncomplete = () => { db.close(); res(Array.isArray(get.result) ? get.result.filter((i) => i && i.file && typeof i.path === "string") : []); };
      tx.onerror = () => res([]);
    };
  });
}

/* ---------- start ---------- */
(async function init() {
  bindChrome(); bindUploads();
  const cfg = await api("/api/config");
  if (cfg.success) { MAX_MB = cfg.max_file_mb; $("#limitText").textContent = `Each file can be up to ${MAX_MB} MB. Files are sent in small batches, so big folders are fine.`; }
  await loadFiles();
  await syncHistory();
  renderAll();
  switchView("dashboard");
  if (location.search.includes("import")) {   // files handed over from the landing page
    history.replaceState(null, "", location.pathname);
    const items = await takeHandoff();
    if (items.length) ingest(items);
  }
})();
