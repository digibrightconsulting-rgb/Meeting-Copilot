import { verifyUser } from "./_verify.js";

// Only these models can be called, each with a hard ceiling on output tokens.
const ALLOWED_MODELS = {
  "claude-haiku-4-5-20251001": 800,
  "claude-sonnet-4-6": 3000,
};
const MAX_MESSAGES = 20;
const MAX_TEXT_CHARS = 130000;      // all text, including text from attached files
const MAX_FILE_CHARS = 3500000;     // base64 of attached PDFs and images (~2.5 MB of files)
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

// Rebuilds the messages from allowed parts only: text, and base64 images/PDFs.
// Returns { messages } or { error, status }.
export function cleanMessages(messages) {
  let text = 0, files = 0;
  const out = [];
  for (const m of messages) {
    if (!m || !["user", "assistant"].includes(m.role)) return { error: "Invalid messages", status: 400 };
    if (typeof m.content === "string") { text += m.content.length; out.push({ role: m.role, content: m.content }); continue; }
    if (!Array.isArray(m.content) || m.content.length === 0 || m.content.length > 12) return { error: "Invalid messages", status: 400 };
    const blocks = [];
    for (const b of m.content) {
      if (b?.type === "text" && typeof b.text === "string") { text += b.text.length; blocks.push({ type: "text", text: b.text }); continue; }
      const src = b?.source;
      if (m.role !== "user" || src?.type !== "base64" || typeof src.data !== "string" || !/^[A-Za-z0-9+/=]+$/.test(src.data)) return { error: "Invalid attachment", status: 400 };
      if (b.type === "image" && IMAGE_TYPES.includes(src.media_type)) blocks.push({ type: "image", source: { type: "base64", media_type: src.media_type, data: src.data } });
      else if (b.type === "document" && src.media_type === "application/pdf") blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: src.data }, ...(typeof b.title === "string" ? { title: b.title.slice(0, 200) } : {}) });
      else return { error: "Invalid attachment", status: 400 };
      files += src.data.length;
    }
    out.push({ role: m.role, content: blocks });
  }
  if (text > MAX_TEXT_CHARS || files > MAX_FILE_CHARS) return { error: "Request too large", status: 413 };
  return { messages: out };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Signed-in Unmute users only
  const user = await verifyUser(req);
  if (!user) return res.status(401).json({ error: "Not signed in" });

  let body;
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
  } catch {
    return res.status(400).json({ error: "Invalid JSON" });
  }

  const { model, max_tokens, messages } = body;

  if (!ALLOWED_MODELS[model]) {
    return res.status(400).json({ error: "Model not allowed" });
  }
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) {
    return res.status(400).json({ error: "Invalid messages" });
  }
  const cleaned = cleanMessages(messages);
  if (cleaned.error) return res.status(cleaned.status).json({ error: cleaned.error });

  const cappedTokens = Math.min(Math.max(Number(max_tokens) || 600, 1), ALLOWED_MODELS[model]);

  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": process.env.ANTHROPIC_KEY,
        "anthropic-version": "2023-06-01",
      },
      // Forward only the fields we allow — nothing else from the client
      body: JSON.stringify({ model, max_tokens: cappedTokens, messages: cleaned.messages }),
    });

    const data = await response.json();
    res.status(response.status).json(data);
  } catch (error) {
    console.error("API error:", error);
    res.status(500).json({ error: "API call failed" });
  }
}
