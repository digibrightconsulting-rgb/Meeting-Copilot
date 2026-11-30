// Files people attach to a meeting brief: reports, exports, screenshots.
//
// Text-like files (CSV, Excel, Word, text) are turned into text in the browser.
// PDFs and images are sent to the AI as they are. Nothing is uploaded to our
// servers for storage: files go to the AI with the brief request, and are kept
// in this browser (IndexedDB) with the saved meeting so the brief can be rebuilt.

// Kept small on purpose: a one- or two-page report, a sheet extract or a
// screenshot. That keeps each brief quick and cheap (roughly 15k input tokens
// at most, against ~2k for a brief without files).
export const MAX_FILES = 3;
export const MAX_PDF_PAGES = 2;
const MAX_PDF_BYTES = 1024 * 1024;           // per PDF
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;   // per screenshot
export const MAX_BINARY_BYTES = 2.5 * 1024 * 1024; // PDFs + images together
export const MAX_TEXT_CHARS = 25000;         // text from all files together
const MAX_TEXT_PER_FILE = 12000;
const MAX_SHEETS = 3, MAX_ROWS = 200, MAX_CELL = 100;

export const ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.gif,.csv,.tsv,.txt,.md,.json,.xlsx,.docx";
const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const TEXT_EXT = ["csv", "tsv", "txt", "md", "json"];

const ext = (name) => (name.split(".").pop() || "").toLowerCase();
export const formatSize = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n[… cut here: the file is longer than Unmute can send]` : text);

const csvCell = (v) => {
  if (v === null || v === undefined) return "";
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// Table rows → CSV text, keeping only the first MAX_ROWS non-empty rows
function rowsToText(rows) {
  const kept = rows.filter(r => r.some(c => c !== null && c !== ""));
  const text = kept.slice(0, MAX_ROWS).map(r => r.map(c => csvCell(typeof c === "string" ? c.slice(0, MAX_CELL) : c)).join(",")).join("\n");
  return kept.length > MAX_ROWS ? `${text}\n[… only the first ${MAX_ROWS} of ${kept.length} rows are included]` : text;
}

async function readXlsx(file) {
  const { default: readExcelFile } = await import("read-excel-file/browser");
  const sheets = await readExcelFile(file);
  const parts = sheets.slice(0, MAX_SHEETS).map(({ sheet, data }) => `## Sheet: ${sheet}\n${rowsToText(data)}`);
  if (sheets.length > MAX_SHEETS) parts.push(`[… only the first ${MAX_SHEETS} of ${sheets.length} sheets are included]`);
  return parts.join("\n\n");
}

// Rough page count from the PDF's page objects. Returns 0 when the pages are
// stored compressed and can't be counted this way (then only the size limit applies).
function countPdfPages(buffer) {
  const text = new TextDecoder("latin1").decode(buffer);
  return (text.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
}

async function readDocx(file) {
  const mammoth = await import("mammoth");
  const { value } = await (mammoth.default || mammoth).extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return value;
}

// Reads one File into an attachment, or throws an Error with a message for the person.
export async function readAttachment(file) {
  const e = ext(file.name);
  const base = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name: file.name, size: file.size };
  if (e === "pdf") {
    if (file.size > MAX_PDF_BYTES) throw new Error(`${file.name} is ${formatSize(file.size)}. PDFs can be up to ${formatSize(MAX_PDF_BYTES)}: export just the page or two you need.`);
    const buffer = await file.arrayBuffer();
    const pages = countPdfPages(buffer);
    if (pages > MAX_PDF_PAGES) throw new Error(`${file.name} has ${pages} pages. Attach up to ${MAX_PDF_PAGES}: export or print just the pages you need.`);
    return { ...base, kind: "pdf", mediaType: "application/pdf", data: toBase64(buffer) };
  }
  if (IMAGE_TYPES[e]) {
    if (file.size > MAX_IMAGE_BYTES) throw new Error(`${file.name} is ${formatSize(file.size)}. Screenshots can be up to ${formatSize(MAX_IMAGE_BYTES)}.`);
    return { ...base, kind: "image", mediaType: IMAGE_TYPES[e], data: toBase64(await file.arrayBuffer()) };
  }
  let text;
  if (e === "csv" || e === "tsv") {
    const sep = e === "tsv" ? "\t" : ",";
    const lines = (await file.text()).split(/\r?\n/).filter(l => l.trim());
    text = lines.slice(0, MAX_ROWS).join("\n") + (lines.length > MAX_ROWS ? `\n[… only the first ${MAX_ROWS} of ${lines.length} rows are included]` : "");
    if (sep === "\t") text = `(tab-separated)\n${text}`;
  } else if (TEXT_EXT.includes(e)) text = await file.text();
  else if (e === "xlsx") text = await readXlsx(file);
  else if (e === "docx") text = await readDocx(file);
  else if (e === "xls") throw new Error(`${file.name}: old .xls files aren't supported. Save it as .xlsx or .csv.`);
  else if (e === "pptx" || e === "ppt") throw new Error(`${file.name}: save the PowerPoint as a PDF, then attach that.`);
  else throw new Error(`${file.name}: this file type isn't supported.`);
  text = String(text || "").trim();
  if (!text) throw new Error(`${file.name}: couldn't find any text or data in this file.`);
  return { ...base, kind: "text", text: clip(text, MAX_TEXT_PER_FILE) };
}

// Adds files to the current list, enforcing the limits. Returns { files, errors }.
export async function addAttachments(current, fileList) {
  const files = [...current];
  const errors = [];
  for (const file of Array.from(fileList)) {
    if (files.length >= MAX_FILES) { errors.push(`You can attach up to ${MAX_FILES} files.`); break; }
    try {
      const a = await readAttachment(file);
      const binary = files.filter(f => f.kind !== "text").reduce((n, f) => n + f.size, 0);
      const text = files.filter(f => f.kind === "text").reduce((n, f) => n + f.text.length, 0);
      if (a.kind !== "text" && binary + a.size > MAX_BINARY_BYTES) { errors.push(`${file.name}: PDFs and screenshots can be ${formatSize(MAX_BINARY_BYTES)} in total. Remove one first.`); continue; }
      if (a.kind === "text" && text >= MAX_TEXT_CHARS) { errors.push(`${file.name}: there's already as much data attached as Unmute can send.`); continue; }
      if (a.kind === "text" && text + a.text.length > MAX_TEXT_CHARS) a.text = clip(a.text, MAX_TEXT_CHARS - text);
      files.push(a);
    } catch (err) {
      errors.push(err.message || `${file.name}: couldn't read this file.`);
    }
  }
  return { files, errors };
}

// Turns attachments into message content blocks for the AI.
export function attachmentBlocks(files) {
  return (files || []).map(f => {
    if (f.kind === "pdf") return { type: "document", source: { type: "base64", media_type: f.mediaType, data: f.data }, title: f.name };
    if (f.kind === "image") return { type: "image", source: { type: "base64", media_type: f.mediaType, data: f.data } };
    return { type: "text", text: `<attached_file name="${f.name.replace(/"/g, "'")}">\n${f.text}\n</attached_file>` };
  });
}

// ── Keeping attachments with saved meetings (IndexedDB, this browser only) ──
const DB_NAME = "unmute", STORE = "meeting_files";
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function withStore(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req?.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}
export const saveMeetingFiles = (meetingId, files) =>
  withStore("readwrite", s => (files?.length ? s.put(files, String(meetingId)) : s.delete(String(meetingId)))).catch(e => console.warn("Couldn't keep attachments:", e));
export const loadMeetingFiles = (meetingId) =>
  withStore("readonly", s => s.get(String(meetingId))).then(f => f || []).catch(() => []);
export const deleteMeetingFiles = (meetingId) =>
  withStore("readwrite", s => s.delete(String(meetingId))).catch(() => {});
