const http = require("http");
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");
const zlib = require("zlib");
const { exec } = require("child_process");

const root = __dirname;
const port = Number(process.env.PORT || 4188);
const host = process.env.HOST || "127.0.0.1";

const accessToken = String(process.env.DUDU_ACCESS_TOKEN || "").trim();

function timingSafeTextEqual(actual, expected) {
  const left = Buffer.from(String(actual || ""), "utf8");
  const right = Buffer.from(String(expected || ""), "utf8");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function isPublicAccessGranted(request) {
  if (!accessToken) return true;
  const header = String(request.headers.authorization || "");
  if (!header.startsWith("Basic ")) return false;
  let decoded = "";
  try {
    decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
  } catch {
    return false;
  }
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  const username = decoded.slice(0, separator);
  const password = decoded.slice(separator + 1);
  return username === "dudu" && timingSafeTextEqual(password, accessToken);
}
const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon"
};

function sendJson(response, status, payload) {
  if (response.headersSent) return response.end();
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(payload));
}

function readBody(request, limit = 70 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error(`请求体超过 ${Math.round(limit / 1024 / 1024)}MB 限制。`));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

async function readJson(request, limit) {
  const buffer = await readBody(request, limit);
  try {
    return JSON.parse(buffer.toString("utf8") || "{}");
  } catch {
    throw new Error("请求体必须是有效 JSON。");
  }
}

function normalizeBase(raw) {
  const value = String(raw || "").trim();
  if (!value) throw new Error("API Base URL 为空。");
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("API 地址只支持 http 或 https。");
  let pathname = url.pathname.replace(/\/+$/, "");
  pathname = pathname.replace(/\/(?:chat\/completions|models|images\/(?:generations|edits))$/i, "");
  if (!/(?:\/v\d+(?:beta)?(?:\/openai)?|\/openai)$/i.test(pathname)) pathname += "/v1";
  return `${url.origin}${pathname}`;
}

function parseExtraHeaders(value) {
  if (!value) return {};
  let parsed = value;
  if (typeof value === "string") {
    try { parsed = JSON.parse(value); } catch { throw new Error("额外请求头不是有效 JSON。"); }
  }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error("额外请求头必须是 JSON 对象。");
  const headers = {};
  for (const [key, headerValue] of Object.entries(parsed)) {
    if (!/^(host|content-length|connection|transfer-encoding)$/i.test(key) && headerValue != null) headers[key] = String(headerValue);
  }
  return headers;
}

function buildHeaders(payload, includeJson = true) {
  const headers = { Accept: "application/json", ...parseExtraHeaders(payload.extraHeaders) };
  if (includeJson) headers["Content-Type"] = "application/json";
  const apiKey = String(payload.apiKey || "").trim();
  if (payload.authType === "none") return headers;
  if (payload.authType === "x-api-key") headers["x-api-key"] = apiKey;
  else if (payload.authType === "api-key") headers["api-key"] = apiKey;
  else headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

function upstreamErrorText(status, raw) {
  const text = String(raw || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return `上游接口 HTTP ${status}${text ? `：${text.slice(0, 1200)}` : ""}`;
}

async function fetchWithTimeout(url, options, timeout = 300000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error.name === "AbortError") throw new Error("上游 API 超时，请稍后重试或换一个模型。");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function xmlEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(parseInt(code, 10)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
function readZipEntry(buffer, wantedName) {
  const eocdSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const eocd = buffer.lastIndexOf(eocdSignature);
  if (eocd < 0) throw new Error("DOCX 不是有效的 ZIP 文件。");
  const entryCount = buffer.readUInt16LE(eocd + 10);
  let pointer = buffer.readUInt32LE(eocd + 16);
  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(pointer) !== 0x02014b50) throw new Error("DOCX 中央目录损坏。");
    const method = buffer.readUInt16LE(pointer + 10);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const localOffset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.subarray(pointer + 46, pointer + 46 + nameLength).toString("utf8");
    if (name === wantedName) {
      if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("DOCX 本地文件头损坏。");
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) return compressed;
      if (method === 8) return zlib.inflateRawSync(compressed);
      throw new Error(`DOCX 使用了不支持的压缩方式：${method}`);
    }
    pointer += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}
function extractDocxText(buffer) {
  const xmlBuffer = readZipEntry(buffer, "word/document.xml");
  if (!xmlBuffer) throw new Error("DOCX 中找不到正文内容。");
  const xml = xmlBuffer.toString("utf8");
  const text = xml.replace(/<w:tab\b[^>]*\/>/g, "\t").replace(/<w:br\b[^>]*\/>/g, "\n").replace(/<\/w:p>/g, "\n").replace(/<\/w:tr>/g, "\n").replace(/<[^>]+>/g, "");
  return xmlEntities(text).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
function stripHtml(value) {
  return xmlEntities(String(value).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, "\n").replace(/<[^>]+>/g, " "));
}
async function handleExtract(request, response) {
  const payload = await readJson(request, 25 * 1024 * 1024);
  const name = String(payload.name || "reference.txt");
  const extension = path.extname(name).toLowerCase();
  const supported = new Set([".txt", ".md", ".markdown", ".json", ".csv", ".html", ".htm", ".docx"]);
  if (!supported.has(extension)) throw new Error("暂不支持这个文件类型。请上传 txt、md、json、csv、html 或 docx。");
  const buffer = Buffer.from(String(payload.data || ""), "base64");
  if (!buffer.length) throw new Error("文件内容为空。");
  if (buffer.length > 20 * 1024 * 1024) throw new Error("文件超过 20MB。");
  let text;
  if (extension === ".docx") text = extractDocxText(buffer);
  else {
    text = buffer.toString("utf8").replace(/^\uFEFF/, "");
    if (extension === ".html" || extension === ".htm") text = stripHtml(text);
  }
  text = text.replace(/\u0000/g, "").trim().slice(0, 180000);
  if (!text) throw new Error("文件里没有可读取的文字。");
  sendJson(response, 200, { name, type: extension, characters: text.length, text });
}
async function handleModels(request, response) {
  const payload = await readJson(request, 1024 * 1024);
  const base = normalizeBase(payload.baseUrl);
  const upstream = await fetchWithTimeout(`${base}/models`, { method: "GET", headers: buildHeaders(payload, false) }, 60000);
  const raw = await upstream.text();
  if (!upstream.ok) throw new Error(upstreamErrorText(upstream.status, raw));
  try { JSON.parse(raw || "{}"); } catch { throw new Error("模型列表返回内容不是有效 JSON。"); }
  response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(raw || "{}");
}
async function handleChat(request, response) {
  const payload = await readJson(request, 25 * 1024 * 1024);
  const base = normalizeBase(payload.baseUrl);
  if (!payload.model) throw new Error("没有填写文本模型。");
  if (!Array.isArray(payload.messages) || !payload.messages.length) throw new Error("消息列表为空。");
  const endpoint = `${base}/chat/completions`;
  const baseBody = {
    model: String(payload.model), messages: payload.messages,
    temperature: Number.isFinite(Number(payload.temperature)) ? Number(payload.temperature) : 0.8,
    stream: Boolean(payload.stream)
  };
  if (Number(payload.maxTokens) > 0) baseBody.max_tokens = Math.min(16000, Number(payload.maxTokens));
  const requestChat = (useCompletionTokens) => {
    const body = { ...baseBody };
    if (useCompletionTokens && body.max_tokens) { body.max_completion_tokens = body.max_tokens; delete body.max_tokens; }
    return fetchWithTimeout(endpoint, { method: "POST", headers: buildHeaders(payload, true), body: JSON.stringify(body) });
  };
  let upstream = await requestChat(false);
  if (upstream.status === 400) {
    const errorRaw = await upstream.text();
    if (/max_tokens|max_completion_tokens/i.test(errorRaw)) upstream = await requestChat(true);
    else throw new Error(upstreamErrorText(upstream.status, errorRaw));
  }
  if (!upstream.ok) {
    const errorRaw = await upstream.text();
    throw new Error(upstreamErrorText(upstream.status, errorRaw));
  }
  response.writeHead(upstream.status, {
    "Content-Type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
    "Cache-Control": "no-store", "X-Accel-Buffering": "no"
  });
  if (!upstream.body) return response.end();
  try {
    const reader = upstream.body.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      response.write(Buffer.from(value));
    }
    response.end();
  } catch (error) {
    if (!response.writableEnded) {
      response.write(`data: ${JSON.stringify({ error: { message: error.message } })}\n\n`);
      response.end();
    }
  }
}
function extractImagesFromPayload(payload) {
  const images = [];
  const seen = new Set();
  const add = (value, mime = "") => {
    if (!value) return;
    const normalized = typeof value === "string" ? value : value.b64_json || value.b64 || value.url || value.dataUrl || "";
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    if (String(normalized).startsWith("data:image/")) images.push({ dataUrl: normalized });
    else if (/^https?:\/\//i.test(String(normalized))) images.push({ url: normalized });
    else images.push({ b64_json: normalized, mime: mime || "image/png" });
  };
  const walk = (node, parentKey = "") => {
    if (node == null) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (typeof item === "string" && (/images?|data|output|artifacts?/i.test(parentKey))) add(item);
        else walk(item, parentKey);
      }
      return;
    }
    if (typeof node === "string") {
      if (node.startsWith("data:image/") || (/^https?:\/\//i.test(node) && /url|image/i.test(parentKey))) add(node);
      return;
    }
    if (typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === "string") {
        if (/^(b64_json|base64|b64)$/i.test(key)) add(value, node.mime || node.content_type || "image/png");
        else if (/^(url|image_url|data_url|dataUrl)$/i.test(key)) add(value);
      } else if (key === "image_url" && value && typeof value === "object") {
        if (typeof value.url === "string") add(value.url);
      } else if (value && typeof value === "object") walk(value, key);
    }
  };
  walk(payload);
  return images;
}
async function parseImageResponse(upstream) {
  const contentType = upstream.headers.get("content-type") || "";
  if (!upstream.ok) {
    const raw = await upstream.text();
    throw new Error(upstreamErrorText(upstream.status, raw));
  }
  if (/^image\//i.test(contentType)) {
    const buffer = Buffer.from(await upstream.arrayBuffer());
    return { images: [{ b64_json: buffer.toString("base64"), mime: contentType.split(";")[0] }] };
  }
  const raw = await upstream.text();
  let payload;
  try { payload = JSON.parse(raw); }
  catch { throw new Error(`图片接口返回了非 JSON 内容：${raw.slice(0, 500)}`); }
  if (payload.error) throw new Error(upstreamErrorText(upstream.status, JSON.stringify(payload)));
  const images = extractImagesFromPayload(payload);
  if (!images.length) throw new Error("图片接口返回成功，但没有找到 b64_json、url 或 data URL。");
  return { images, requestId: upstream.headers.get("x-request-id") || payload.id || "" };
}
async function handleImages(request, response) {
  const payload = await readJson(request, 70 * 1024 * 1024);
  const base = normalizeBase(payload.baseUrl);
  if (!payload.model) throw new Error("没有填写生图模型。");
  if (!String(payload.prompt || "").trim()) throw new Error("提示词为空。");
  const refs = Array.isArray(payload.references) ? payload.references.filter((item) => item && item.data) : [];
  const useEdits = payload.mode === "edits" || (payload.mode === "auto" && refs.length > 0);
  if (useEdits && !refs.length) throw new Error("当前策略要求使用图片编辑接口，但没有参考图。请切回自动模式或上传参考图。");
  let upstream;
  let mode;
  if (useEdits) {
    mode = "edits";
    const makeForm = (fieldName) => {
      const form = new FormData();
      form.append("model", String(payload.model));
      form.append("prompt", String(payload.prompt));
      form.append("n", String(Math.max(1, Math.min(4, Number(payload.n) || 1))));
      if (payload.size) form.append("size", String(payload.size));
      if (payload.quality) form.append("quality", String(payload.quality));
      refs.forEach((item, index) => {
        const buffer = Buffer.from(String(item.data), "base64");
        const mimeValue = item.mime || "image/png";
        const ext = mimeValue.includes("jpeg") ? "jpg" : mimeValue.includes("webp") ? "webp" : "png";
        form.append(fieldName, new Blob([buffer], { type: mimeValue }), `reference-${index + 1}.${ext}`);
      });
      return form;
    };
    upstream = await fetchWithTimeout(`${base}/images/edits`, { method: "POST", headers: buildHeaders(payload, false), body: makeForm("image[]") });
    if (!upstream.ok && [400, 422].includes(upstream.status)) {
      const raw = await upstream.text();
      if (/image(?:\[\])?.*(?:required|missing)|required.*image/i.test(raw)) {
        upstream = await fetchWithTimeout(`${base}/images/edits`, { method: "POST", headers: buildHeaders(payload, false), body: makeForm("image") });
      } else throw new Error(upstreamErrorText(upstream.status, raw));
    }
  } else {
    mode = "generations";
    const body = { model: String(payload.model), prompt: String(payload.prompt), n: Math.max(1, Math.min(4, Number(payload.n) || 1)) };
    if (payload.size) body.size = String(payload.size);
    if (payload.quality) body.quality = String(payload.quality);
    upstream = await fetchWithTimeout(`${base}/images/generations`, { method: "POST", headers: buildHeaders(payload, true), body: JSON.stringify(body) });
  }
  const result = await parseImageResponse(upstream);
  sendJson(response, 200, { ...result, mode, referenceCount: useEdits ? refs.length : 0 });
}
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    table[index] = value >>> 0;
  }
  return table;
})();
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  };
}
function buildZip(files) {
  const localParts = [];
  const centralParts = [];
  const stamp = dosDateTime();
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const source = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, "utf8");
    const compressed = zlib.deflateRawSync(source);
    const checksum = crc32(source);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(source.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(stamp.time, 12);
    central.writeUInt16LE(stamp.date, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(source.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralBuffer, eocd]);
}
function xmlEscape(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
function buildDocx(title, chapters) {
  const safeTitle = String(title || "未命名故事").trim() || "未命名故事";
  const body = [];
  body.push(`<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>${xmlEscape(safeTitle)}</w:t></w:r></w:p>`);
  body.push(`<w:p><w:pPr><w:pStyle w:val="Subtitle"/></w:pPr><w:r><w:t>共 ${chapters.length} 章 · 滴嘟创作屋</w:t></w:r></w:p>`);
  for (const [index, chapter] of chapters.entries()) {
    if (index > 0) body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    const number = Number(chapter.number) || index + 1;
    const heading = chapter.title ? `第 ${number} 章 · ${chapter.title}` : `第 ${number} 章`;
    body.push(`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${xmlEscape(heading)}</w:t></w:r></w:p>`);
    const lines = String(chapter.content || "").replace(/\r\n?/g, "\n").split("\n");
    for (const line of lines) {
      if (!line.trim()) body.push('<w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr></w:p>');
      else body.push(`<w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto" w:after="0"/><w:ind w:firstLine="480"/><w:jc w:val="both"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEscape(line)}</w:t></w:r></w:p>`);
    }
  }
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/><w:docGrid w:linePitch="312"/></w:sectPr></w:body></w:document>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:eastAsia="SimSun" w:hAnsi="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:after="360"/></w:pPr><w:rPr><w:rFonts w:eastAsia="Microsoft YaHei"/><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:after="480"/></w:pPr><w:rPr><w:color w:val="777777"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="240"/></w:pPr><w:rPr><w:rFonts w:eastAsia="Microsoft YaHei"/><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style></w:styles>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`;
  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const stamp = new Date().toISOString();
  const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlEscape(safeTitle)}</dc:title><dc:creator>滴嘟创作屋</dc:creator><cp:lastModifiedBy>滴嘟创作屋</cp:lastModifiedBy><cp:revision>1</cp:revision><dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified></cp:coreProperties>`;
  const appXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>滴嘟创作屋</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>16.0000</AppVersion></Properties>`;
  return buildZip([
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rootRels },
    { name: "word/document.xml", data: documentXml },
    { name: "word/styles.xml", data: stylesXml },
    { name: "word/_rels/document.xml.rels", data: documentRels },
    { name: "docProps/core.xml", data: coreXml },
    { name: "docProps/app.xml", data: appXml }
  ]);
}
function safeDownloadName(value) {
  return String(value || "dudu-story").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").trim().slice(0, 70) || "dudu-story";
}
async function handleDocxExport(request, response) {
  const payload = await readJson(request, 80 * 1024 * 1024);
  const title = String(payload.title || "未命名故事").trim() || "未命名故事";
  const chapters = Array.isArray(payload.chapters) ? payload.chapters.map((chapter, index) => ({ number: Number(chapter.number) || index + 1, title: String(chapter.title || `第 ${index + 1} 章`), content: String(chapter.content || "") })) : [];
  if (!chapters.length) throw new Error("没有可导出的章节。");
  const file = buildDocx(title, chapters);
  const filename = `${safeDownloadName(title)}.docx`;
  response.writeHead(200, {
    "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "Content-Disposition": `attachment; filename="dudu-story.docx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    "Content-Length": file.length,
    "Cache-Control": "no-store"
  });
  response.end(file);
}
async function handleImageProxy(request, response) {
  const payload = await readJson(request, 1024 * 1024);
  const target = new URL(String(payload.url || ""));
  if (!["http:", "https:"].includes(target.protocol)) throw new Error("图片地址只支持 http 或 https。");
  const upstream = await fetchWithTimeout(target, { method: "GET", headers: { Accept: "image/*" } }, 120000);
  if (!upstream.ok) throw new Error(`图片下载失败：HTTP ${upstream.status}`);
  const buffer = Buffer.from(await upstream.arrayBuffer());
  if (buffer.length > 40 * 1024 * 1024) throw new Error("图片超过 40MB。");
  response.writeHead(200, { "Content-Type": upstream.headers.get("content-type") || "application/octet-stream", "Cache-Control": "no-store", "Content-Length": buffer.length });
  response.end(buffer);
}
function serveStatic(request, response, requestPath) {
  const relative = requestPath === "/" ? "index.html" : requestPath.replace(/^\/+/, "");
  const filePath = path.resolve(root, relative);
  if (!filePath.startsWith(root + path.sep)) {
    response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    return response.end("Forbidden");
  }
  fs.stat(filePath, (error, stats) => {
    if (error || !stats.isFile()) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return response.end("Not found");
    }
    response.writeHead(200, {
      "Content-Type": mime[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "Content-Length": stats.size,
      "Cache-Control": /\.(?:html|js|css)$/i.test(filePath) ? "no-store" : "public, max-age=3600"
    });
    if (request.method === "HEAD") return response.end();
    fs.createReadStream(filePath).pipe(response);
  });
}

const server = http.createServer(async (request, response) => {
  const requestPath = decodeURIComponent((request.url || "/").split("?")[0]);
  if (requestPath === "/healthz") {
    return sendJson(response, 200, { ok: true, name: "dudu-studio" });
  }
  if (!isPublicAccessGranted(request)) {
    response.writeHead(401, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "WWW-Authenticate": `Basic realm="Dudu Studio", charset="UTF-8"` });
    return response.end("需要滴嘟创作屋访问密码。");
  }
  try {
    if (requestPath === "/api/health") {
      if (request.method !== "GET") return sendJson(response, 405, { error: "Use GET." });
      return sendJson(response, 200, { ok: true, name: "dudu-studio", version: 1 });
    }
    if (requestPath.startsWith("/api/")) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "Use POST for this local API route." });
      if (requestPath === "/api/models") return await handleModels(request, response);
      if (requestPath === "/api/chat") return await handleChat(request, response);
      if (requestPath === "/api/images") return await handleImages(request, response);
      if (requestPath === "/api/export-docx") return await handleDocxExport(request, response);
      if (requestPath === "/api/extract") return await handleExtract(request, response);
      if (requestPath === "/api/image-proxy") return await handleImageProxy(request, response);
      return sendJson(response, 404, { error: "Unknown local API route." });
    }
    if (!["GET", "HEAD"].includes(request.method)) {
      response.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      return response.end("Method not allowed");
    }
    serveStatic(request, response, requestPath);
  } catch (error) {
    console.error(`[${new Date().toISOString()}] ${requestPath}: ${error.message}`);
    const status = /超时/.test(error.message) ? 504 : requestPath.startsWith("/api/") ? 502 : 500;
    sendJson(response, status, { error: error.message || "Internal server error." });
  }
});

server.listen(port, host, () => {
  const address = `http://${host}:${port}/`;
  console.log(`Dudu Studio running at ${address}`);
  console.log("API keys stay in this browser; this local server only forwards requests to your configured API.");
  if (process.platform === "win32" && process.env.NO_OPEN !== "1") exec(`start "" "${address}"`);
});

server.on("error", (error) => {
  console.error(`Server failed: ${error.message}`);
  if (error.code === "EADDRINUSE") console.error(`Port ${port} is busy. Set another port with $env:PORT=...`);
  process.exitCode = 1;
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}






