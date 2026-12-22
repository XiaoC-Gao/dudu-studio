/* Browser-side compatibility layer for static hosting (GitHub Pages).
   On the local Node server or a full Node hosting service, the original /api routes are used. */
(() => {
  "use strict";
  const staticHosts = ["github.io", "pages.dev", "netlify.app", "vercel.app", "surge.sh"];
  const hostname = String(location.hostname || "").toLowerCase();
  if (!staticHosts.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`))) return;

  const nativeFetch = window.fetch.bind(window);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const jsonResponse = (status, payload) => new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  const browserErrorText = (error) => {
    const message = String(error?.message || error || "未知错误");
    if (/failed to fetch|networkerror|load failed|cors|cross-origin/i.test(message)) {
      return "浏览器无法直接访问这个 API，常见原因是上游没有允许跨域（CORS）。请使用支持浏览器 CORS 的 API，或部署带 Node 后端的版本。";
    }
    return message;
  };
  const normalizeBase = (raw) => {
    const value = String(raw || "").trim();
    if (!value) throw new Error("API Base URL 为空。");
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("API 地址只支持 http 或 https。");
    let pathname = url.pathname.replace(/\/+$/, "");
    pathname = pathname.replace(/\/(?:chat\/completions|models|images\/(?:generations|edits))$/i, "");
    if (!/(?:\/v\d+(?:beta)?(?:\/openai)|\/openai)$/i.test(pathname)) pathname += "/v1";
    return `${url.origin}${pathname}`;
  };
  const parseExtraHeaders = (value) => {
    if (!value) return {};
    let parsed = value;
    if (typeof value === "string") {
      try { parsed = JSON.parse(value); } catch { throw new Error("额外请求头不是有效 JSON。"); }
    }
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error("额外请求头必须是 JSON 对象。");
    const headers = {};
    for (const [key, headerValue] of Object.entries(parsed)) {
      if (!/^(host|content-length|connection|transfer-encoding|content-type|accept|authorization)$/i.test(key) && headerValue != null) headers[key] = String(headerValue);
    }
    return headers;
  };
  const buildHeaders = (payload, includeJson = true) => {
    const headers = { Accept: "application/json", ...parseExtraHeaders(payload.extraHeaders) };
    if (includeJson) headers["Content-Type"] = "application/json";
    const apiKey = String(payload.apiKey || "").trim();
    if (payload.authType === "none") return headers;
    if (payload.authType === "x-api-key") headers["x-api-key"] = apiKey;
    else if (payload.authType === "api-key") headers["api-key"] = apiKey;
    else headers.Authorization = `Bearer ${apiKey}`;
    return headers;
  };
  const upstreamErrorText = (status, raw) => {
    const text = String(raw || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return `上游接口 HTTP ${status}${text ? `：${text.slice(0, 1200)}` : ""}`;
  };
  const fetchWithTimeout = async (url, options = {}, timeout = 300000) => {
    const controller = new AbortController();
    const outer = options.signal;
    const onAbort = () => controller.abort();
    if (outer) {
      if (outer.aborted) controller.abort();
      else outer.addEventListener("abort", onAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      return await nativeFetch(url, { ...options, signal: controller.signal });
    } catch (error) {
      if (error?.name === "AbortError" && !outer?.aborted) throw new Error("上游 API 超时，请稍后重试或换一个模型。");
      throw new Error(browserErrorText(error));
    } finally {
      clearTimeout(timer);
      if (outer) outer.removeEventListener("abort", onAbort);
    }
  };
  const readJsonInit = async (init) => {
    const body = init?.body;
    if (!body) return {};
    if (typeof body === "string") return JSON.parse(body || "{}");
    if (body instanceof Blob) return JSON.parse(await body.text());
    return JSON.parse(String(body));
  };
  const parseDataUrl = (dataUrl) => {
    const match = String(dataUrl || "").match(/^data:([^;,]+)?;base64,(.*)$/s);
    if (!match) throw new Error("参考图不是有效的 base64 data URL。");
    const mime = match[1] || "image/png";
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return { mime, bytes };
  };
  const bytesToBase64 = (bytes) => {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    return btoa(binary);
  };
  const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("文件读取失败。"));
    reader.readAsDataURL(blob);
  });

  async function handleModels(payload, init) {
    const base = normalizeBase(payload.baseUrl);
    const upstream = await fetchWithTimeout(`${base}/models`, { method: "GET", headers: buildHeaders(payload, false), signal: init.signal }, 60000);
    const raw = await upstream.text();
    if (!upstream.ok) throw new Error(upstreamErrorText(upstream.status, raw));
    JSON.parse(raw || "{}");
    return new Response(raw || "{}", { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  }

  async function handleChat(payload, init) {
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
      return fetchWithTimeout(endpoint, { method: "POST", headers: buildHeaders(payload, true), body: JSON.stringify(body), signal: init.signal }, 300000);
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
    const headers = new Headers();
    headers.set("Content-Type", upstream.headers.get("content-type") || "application/json; charset=utf-8");
    headers.set("Cache-Control", "no-store");
    const requestId = upstream.headers.get("x-request-id");
    if (requestId) headers.set("x-request-id", requestId);
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  async function handleImages(payload, init) {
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
          const { mime, bytes } = parseDataUrl(`data:${item.mime || "image/png"};base64,${item.data}`);
          const ext = mime.includes("jpeg") ? "jpg" : mime.includes("webp") ? "webp" : "png";
          form.append(fieldName, new Blob([bytes], { type: mime }), `reference-${index + 1}.${ext}`);
        });
        return form;
      };
      upstream = await fetchWithTimeout(`${base}/images/edits`, { method: "POST", headers: buildHeaders(payload, false), body: makeForm("image[]"), signal: init.signal }, 300000);
      if (!upstream.ok && [400, 422].includes(upstream.status)) {
        const raw = await upstream.text();
        if (/image(?:\[\])?.*(?:required|missing)|required.*image/i.test(raw)) upstream = await fetchWithTimeout(`${base}/images/edits`, { method: "POST", headers: buildHeaders(payload, false), body: makeForm("image"), signal: init.signal }, 300000);
        else throw new Error(upstreamErrorText(upstream.status, raw));
      }
    } else {
      mode = "generations";
      const body = { model: String(payload.model), prompt: String(payload.prompt), n: Math.max(1, Math.min(4, Number(payload.n) || 1)) };
      if (payload.size) body.size = String(payload.size);
      if (payload.quality) body.quality = String(payload.quality);
      upstream = await fetchWithTimeout(`${base}/images/generations`, { method: "POST", headers: buildHeaders(payload, true), body: JSON.stringify(body), signal: init.signal }, 300000);
    }
    const contentType = upstream.headers.get("content-type") || "";
    if (!upstream.ok) throw new Error(upstreamErrorText(upstream.status, await upstream.text()));
    if (/^image\//i.test(contentType)) {
      const blob = await upstream.blob();
      return jsonResponse(200, { images: [{ dataUrl: await blobToDataUrl(blob) }], mode, referenceCount: useEdits ? refs.length : 0 });
    }
    const raw = await upstream.text();
    let data;
    try { data = JSON.parse(raw); } catch { throw new Error(`图片接口返回了非 JSON 内容：${raw.slice(0, 500)}`); }
    if (data.error) throw new Error(upstreamErrorText(upstream.status, JSON.stringify(data)));
    const images = extractImagesFromPayload(data);
    if (!images.length) throw new Error("图片接口返回成功，但没有找到 b64_json、url 或 data URL。");
    return jsonResponse(200, { images, requestId: upstream.headers.get("x-request-id") || data.id || "", mode, referenceCount: useEdits ? refs.length : 0 });
  }

  async function handleImageProxy(payload, init) {
    const target = new URL(String(payload.url || ""));
    if (!["http:", "https:"].includes(target.protocol)) throw new Error("图片地址只支持 http 或 https。");
    const upstream = await fetchWithTimeout(target, { method: "GET", headers: { Accept: "image/*" }, signal: init.signal }, 120000);
    if (!upstream.ok) throw new Error(`图片下载失败：HTTP ${upstream.status}`);
    const blob = await upstream.blob();
    if (blob.size > 40 * 1024 * 1024) throw new Error("图片超过 40MB。");
    return new Response(blob, { status: 200, headers: { "Content-Type": upstream.headers.get("content-type") || "application/octet-stream", "Cache-Control": "no-store" } });
  }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === "undefined") throw new Error("当前浏览器不支持解压 DOCX，请改用 txt、md 或 html。");
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function readZipEntry(bytes, wantedName) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i -= 1) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("DOCX 不是有效的 ZIP 文件。");
    const entryCount = view.getUint16(eocd + 10, true);
    let pointer = view.getUint32(eocd + 16, true);
    for (let index = 0; index < entryCount; index += 1) {
      if (view.getUint32(pointer, true) !== 0x02014b50) throw new Error("DOCX 中央目录损坏。");
      const method = view.getUint16(pointer + 10, true);
      const compressedSize = view.getUint32(pointer + 20, true);
      const nameLength = view.getUint16(pointer + 28, true);
      const extraLength = view.getUint16(pointer + 30, true);
      const commentLength = view.getUint16(pointer + 32, true);
      const localOffset = view.getUint32(pointer + 42, true);
      const name = decoder.decode(bytes.subarray(pointer + 46, pointer + 46 + nameLength));
      if (name === wantedName) {
        if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error("DOCX 本地文件头损坏。");
        const localNameLength = view.getUint16(localOffset + 26, true);
        const localExtraLength = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + localNameLength + localExtraLength;
        const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
        if (method === 0) return compressed;
        if (method === 8) return inflateRaw(compressed);
        throw new Error(`DOCX 使用了不支持的压缩方式：${method}`);
      }
      pointer += 46 + nameLength + extraLength + commentLength;
    }
    return null;
  }

  async function extractDocxText(bytes) {
    const xmlBuffer = await readZipEntry(bytes, "word/document.xml");
    if (!xmlBuffer) throw new Error("DOCX 中找不到正文内容。");
    const xml = decoder.decode(xmlBuffer);
    const text = xml.replace(/<w:tab\b[^>]*\/>/g, "\t").replace(/<w:br\b[^>]*\/>/g, "\n").replace(/<\/w:p>/g, "\n").replace(/<\/w:tr>/g, "\n").replace(/<[^>]+>/g, "");
    return xmlEntities(text).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  async function handleExtract(payload) {
    const name = String(payload.name || "reference.txt");
    const extension = (name.match(/\.[^.]+$/) || [""])[0].toLowerCase();
    const supported = new Set([".txt", ".md", ".markdown", ".json", ".csv", ".html", ".htm", ".docx"]);
    if (!supported.has(extension)) throw new Error("暂不支持这个文件类型。请上传 txt、md、json、csv、html 或 docx。");
    const bytes = Uint8Array.from(atob(String(payload.data || "")), (char) => char.charCodeAt(0));
    if (!bytes.length) throw new Error("文件内容为空。");
    if (bytes.length > 20 * 1024 * 1024) throw new Error("文件超过 20MB。");
    let text;
    if (extension === ".docx") text = await extractDocxText(bytes);
    else {
      text = decoder.decode(bytes).replace(/^\uFEFF/, "");
      if (extension === ".html" || extension === ".htm") text = stripHtml(text);
    }
    text = text.replace(/\u0000/g, "").trim().slice(0, 180000);
    if (!text) throw new Error("文件里没有可读取的文字。");
    return jsonResponse(200, { name, type: extension, characters: text.length, text });
  }

  async function handleDocxExport(payload) {
    const title = String(payload.title || "未命名故事").trim() || "未命名故事";
    const chapters = Array.isArray(payload.chapters) ? payload.chapters.map((chapter, index) => ({ number: Number(chapter.number) || index + 1, title: String(chapter.title || `第 ${index + 1} 章`), content: String(chapter.content || "") })) : [];
    if (!chapters.length) throw new Error("没有可导出的章节。");
    const blob = await buildDocx(title, chapters);
    return new Response(blob, { status: 200, headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Cache-Control": "no-store" } });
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
  const crc32 = (bytes) => {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const dosDateTime = (date = new Date()) => {
    const year = Math.max(1980, date.getFullYear());
    return { time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2), date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate() };
  };
  const compressRaw = async (bytes) => {
    if (typeof CompressionStream === "undefined") return { method: 0, data: bytes };
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
      return { method: 8, data: new Uint8Array(await new Response(stream).arrayBuffer()) };
    } catch { return { method: 0, data: bytes }; }
  };
  const buildZip = async (files) => {
    const localParts = [];
    const centralParts = [];
    const stamp = dosDateTime();
    let offset = 0;
    for (const file of files) {
      const name = encoder.encode(file.name);
      const source = typeof file.data === "string" ? encoder.encode(file.data) : new Uint8Array(file.data);
      const compressedInfo = await compressRaw(source);
      const compressed = compressedInfo.data;
      const method = compressedInfo.method;
      const checksum = crc32(source);
      const local = new Uint8Array(30);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, method, true);
      lv.setUint16(10, stamp.time, true); lv.setUint16(12, stamp.date, true); lv.setUint32(14, checksum, true); lv.setUint32(18, compressed.length, true);
      lv.setUint32(22, source.length, true); lv.setUint16(26, name.length, true); lv.setUint16(28, 0, true);
      localParts.push(local, name, compressed);
      const central = new Uint8Array(46);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, method, true);
      cv.setUint16(12, stamp.time, true); cv.setUint16(14, stamp.date, true); cv.setUint32(16, checksum, true); cv.setUint32(20, compressed.length, true); cv.setUint32(24, source.length, true);
      cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true);
      centralParts.push(central, name);
      offset += local.length + name.length + compressed.length;
    }
    const centralSize = centralParts.reduce((sum, item) => sum + item.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true); ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true);
    return new Blob([...localParts, ...centralParts, eocd], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  };
function xmlEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(parseInt(code, 10)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

function stripHtml(value) {
  return xmlEntities(String(value).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, "\n").replace(/<[^>]+>/g, " "));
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

  window.fetch = async (input, init = {}) => {
    const rawUrl = typeof input === "string" ? input : input?.url || String(input || "");
    let path;
    try { path = new URL(rawUrl, location.href).pathname; } catch { return nativeFetch(input, init); }
    if (!path.startsWith("/api/")) return nativeFetch(input, init);
    try {
      if (path === "/api/health") return jsonResponse(200, { ok: true, name: "dudu-studio-static", version: 1 });
      if (init.method && !/^POST$/i.test(init.method)) return jsonResponse(405, { error: "Use POST for this browser API route." });
      const payload = await readJsonInit(init);
      if (path === "/api/models") return await handleModels(payload, init);
      if (path === "/api/chat") return await handleChat(payload, init);
      if (path === "/api/images") return await handleImages(payload, init);
      if (path === "/api/image-proxy") return await handleImageProxy(payload, init);
      if (path === "/api/extract") return await handleExtract(payload);
      if (path === "/api/export-docx") return await handleDocxExport(payload);
      return jsonResponse(404, { error: "Unknown browser API route." });
    } catch (error) {
      return jsonResponse(502, { error: browserErrorText(error) });
    }
  };
  window.DUDU_STATIC_API = { enabled: true, host: hostname };
  const applyStaticNotice = () => {
    const note = document.querySelector(".settings-callout p");
    if (note) note.innerHTML = "<b>密钥只留在当前浏览器。</b>在线静态版会由浏览器直接请求你填写的 API。请使用公开可访问、支持跨域（CORS）的 HTTPS 接口。";
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", applyStaticNotice, { once: true });
  else applyStaticNotice();
})();