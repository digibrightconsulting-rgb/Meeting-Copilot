// Files people attach to a meeting brief: reports, exports, screenshots.
//
// Text-like files (CSV, Excel, Word, text) are turned into text in the browser.
// PDFs and images are sent to the AI as they are. Nothing is uploaded to our
// servers for storage: files go to the AI with the brief request, and are kept
// in this browser (IndexedDB) with the saved meeting so the brief can be rebuilt.

export const MAX_FILES = 5;
export const MAX_BINARY_BYTES = 3 * 1024 * 1024;   // PDFs + images together (request limit is ~4.5 MB once encoded)
export const MAX_TEXT_CHARS = 60000;               // text from all files together
const MAX_TEXT_PER_FILE = 30000;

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

async function readXlsx(file) {
  const { default: readExcelFile } = await import("read-excel-file/browser");
  const sheets = await readExcelFile(file);
  return sheets
    .map(({ sheet, data }) => `## Sheet: ${sheet}\n${data.filter(r => r.some(c => c !== null && c !== "")).map(r => r.map(csvCell).join(",")).join("\n")}`)
    .join("\n\n");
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
  if (e === "pdf") return { ...base, kind: "pdf", mediaType: "application/pdf", data: toBase64(await file.arrayBuffer()) };
  if (IMAGE_TYPES[e]) return { ...base, kind: "image", mediaType: IMAGE_TYPES[e], data: toBase64(await file.arrayBuffer()) };
  let text;
  if (TEXT_EXT.includes(e)) text = await file.text();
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
      if (a.kind !== "text" && binary + a.size > MAX_BINARY_BYTES) { errors.push(`${file.name}: PDFs and images can be ${formatSize(MAX_BINARY_BYTES)} in total. Try a smaller export or a screenshot of the key page.`); continue; }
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
