(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const STORE = {
    settings: "duduStudio.settings.v1",
    manuscript: "duduStudio.manuscript.v1",
    story: "duduStudio.story.v1",
    storyLibrary: "duduStudio.storyLibrary.v1",
    activeStoryId: "duduStudio.activeStoryId.v1",
    writerFiles: "duduStudio.writerFiles.v1",
    models: "duduStudio.models.v1"
  };
  const DEFAULT_SETTINGS = {
    baseUrl: "",
    apiKey: "",
    authType: "bearer",
    textModel: "",
    imageModel: "",
    imageMode: "auto",
    extraHeaders: ""
  };
  const DEFAULT_MANUSCRIPT = { title: "未命名故事", body: "", updatedAt: Date.now() };
  const DEFAULT_STORY = { title: "未命名故事", instructions: "", activeChapterId: "", migratedLegacy: false, outline: "", outlineFingerprint: "", outlineStale: true, outlineManual: false, chapterCount: 0, referenceFiles: [] };
  const VIEW_META = {
    writer: { title: "小说工作台", subtitle: "你给方向，AI 自动写章并编号。", icon: "icon-write", tone: "coral" },
    image: { title: "绘图工作台", subtitle: "先把参考说清楚，再让画面发生。", icon: "icon-image", tone: "mint" },
    gallery: { title: "我的作品架", subtitle: "把每次完成的小作品收好。", icon: "icon-gallery", tone: "lilac" }
  };
  const MASCOT_TIPS = [
    "今天也要写一点喜欢的故事呀。",
    "写不出来时，先描述一个气味或一束光。",
    "参考图不是模板，是给模型的一张小纸条。",
    "人物的动作，最好能透露一点没说出口的情绪。",
    "画坏了也没关系，下一张会更好。",
    "把场景和构图分开写，画面会乖很多。"
  ];
  const IMAGE_FIELD_IDS = {
    character: "imageCharacter",
    action: "imageAction",
    scene: "imageScene",
    composition: "imageComposition",
    shot: "imageShot",
    lens: "imageLens",
    angle: "imageAngle",
    lighting: "imageLighting",
    style: "imageStyle",
    extra: "imageExtra",
    negative: "imageNegative",
    size: "imageSize",
    count: "imageCount"
  };
  const IMAGE_REF_LABELS = { character: "人物参考", scene: "场景参考", style: "风格参考" };

  const state = {
    settings: loadJSON(STORE.settings, DEFAULT_SETTINGS),
    manuscript: loadJSON(STORE.manuscript, DEFAULT_MANUSCRIPT),
    story: loadJSON(STORE.story, DEFAULT_STORY),
    stories: loadJSON(STORE.storyLibrary, []),
    chapters: [],
    writerFiles: loadJSON(STORE.writerFiles, []),
    models: loadJSON(STORE.models, []),
    writerImages: [],
    writerImagesByStory: new Map(),
    writerReferenceBusy: false,
    imageRefs: { character: [], scene: [], style: [] },
    compositionSelections: new Set(),
    activeView: "writer",
    writerBusy: false,
    writerMode: "next",
    imageBusy: false,
    writerAbort: null,
    imageAbort: null,
    apiStatus: "untested",
    lastWriterResult: "",
    lastImageRequest: null,
    gallery: [],
    galleryTab: "images",
    lightbox: null,
    loadingTimer: null,
    tipIndex: 0,
    saveTimer: null,
    outlineUpdateQueue: null,
    outlineRebuildInProgress: false
  };

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return structuredClone(fallback);
      const value = JSON.parse(raw);
      if (Array.isArray(fallback)) return Array.isArray(value) ? value : structuredClone(fallback);
      return { ...structuredClone(fallback), ...(value && typeof value === "object" ? value : {}) };
    } catch {
      return structuredClone(fallback);
    }
  }
  

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      toast("本地存储空间不够了。可以先导出手稿，再清理浏览器存储。", "error", 5200);
      console.error(error);
      return false;
    }
  }
  

  function normalizeStoryObject(story) {
    const now = Date.now();
    const referenceFiles = Array.isArray(story?.referenceFiles) ? story.referenceFiles.filter((file) => file && file.id && file.name && typeof file.text === "string").slice(0, 5) : [];
    return { ...DEFAULT_STORY, ...(story || {}), id: story?.id || uid("story"), referenceFiles, createdAt: story?.createdAt || now, updatedAt: story?.updatedAt || now };
  }
  
  function findStoryById(id) {
    return state.stories.find((story) => story.id === id) || null;
  }
  
  function saveActiveStoryId(id) {
    try {
      localStorage.setItem(STORE.activeStoryId, String(id || ""));
      return true;
    } catch (error) {
      console.error(error);
      return false;
    }
  }
  
  function readActiveStoryId() {
    const raw = localStorage.getItem(STORE.activeStoryId) || "";
    if (!raw) return "";
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === "string" ? parsed : raw;
    } catch {
      return raw;
    }
  }
  
  function persistStoryLibrary() {
    saveJSON(STORE.storyLibrary, state.stories);
    if (state.story?.id) {
      saveActiveStoryId(state.story.id);
      saveJSON(STORE.story, state.story);
    }
  }
  
  function persistStoryObject(story) {
    const normalized = normalizeStoryObject(story);
    const index = state.stories.findIndex((item) => item.id === normalized.id);
    if (index >= 0) state.stories[index] = normalized;
    else state.stories.push(normalized);
    if (state.story?.id === normalized.id) state.story = state.stories[state.stories.findIndex((item) => item.id === normalized.id)];
    persistStoryLibrary();
    return normalized;
  }
  
  function persistActiveStory() {
    return persistStoryObject(state.story);
  }
  
  function cloneReferenceFiles(files) {
    return Array.isArray(files) ? files.map((file) => ({ ...file })) : [];
  }
  function loadWriterFilesForActiveStory() {
    state.writerFiles = cloneReferenceFiles(state.story?.referenceFiles);
    renderWriterReferences();
  }
  function rememberActiveWriterImages() {
    if (state.story?.id) state.writerImagesByStory.set(state.story.id, state.writerImages.map((image) => ({ ...image })));
  }
  function loadWriterImagesForActiveStory() {
    state.writerImages = state.story?.id ? (state.writerImagesByStory.get(state.story.id) || []).map((image) => ({ ...image })) : [];
    renderWriterReferences();
  }
  function initializeStoryLibrary() {
    let stories = Array.isArray(state.stories) ? state.stories.filter(Boolean) : [];
    if (!stories.length) {
      stories = [{ ...DEFAULT_STORY, ...(state.story || {}), id: state.story?.id || uid("story"), createdAt: state.story?.createdAt || Date.now(), updatedAt: state.story?.updatedAt || Date.now() }];
    }
    state.stories = stories.map(normalizeStoryObject);
    const activeId = readActiveStoryId();
    state.story = state.stories.find((story) => story.id === activeId) || state.stories[0];

    const legacyRaw = localStorage.getItem(STORE.writerFiles);
    if (legacyRaw !== null) {
      let legacyFiles = [];
      try {
        const parsed = JSON.parse(legacyRaw);
        legacyFiles = Array.isArray(parsed) ? parsed.filter((file) => file && file.id && file.name && typeof file.text === "string").slice(0, 5) : [];
      } catch {}
      if (legacyFiles.length && !state.story.referenceFiles.length) state.story.referenceFiles = legacyFiles;
      localStorage.removeItem(STORE.writerFiles);
    }
    state.writerFiles = cloneReferenceFiles(state.story.referenceFiles);
    persistStoryLibrary();
  }
  function escapeHTML(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }
  

  function uid(prefix = "id") {
    if (crypto?.randomUUID) return `${prefix}-${crypto.randomUUID()}`;
    return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }
  

  function debounce(fn, delay) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delay);
    };
  }
  

  function icon(name, className = "") {
    return `<svg${className ? ` class="${className}"` : ""} aria-hidden="true"><use href="#${name}"></use></svg>`;
  }
  

  function toast(message, type = "success", duration = 3500) {
    const stack = $("#toastStack");
    if (!stack) return;
    const item = document.createElement("div");
    item.className = `toast${type === "error" ? " is-error" : type === "warning" ? " is-warning" : ""}`;
    item.textContent = message;
    stack.append(item);
    window.setTimeout(() => {
      item.style.opacity = "0";
      item.style.transform = "translateY(6px)";
      window.setTimeout(() => item.remove(), 220);
    }, duration);
  }
  

  async function copyText(text) {
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    }
  }
  

  function formatNumber(number) {
    return new Intl.NumberFormat("zh-CN").format(Number(number) || 0);
  }
  

  function formatDate(timestamp) {
    try {
      return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(timestamp));
    } catch {
      return "";
    }
  }
  

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2500);
  }
  

  function sanitizeFilename(name, extension = "md") {
    const safe = String(name || "未命名").replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 70) || "未命名";
    return `${safe}.${extension}`;
  }
  

  function dataUrlToBlob(dataUrl) {
    const match = String(dataUrl).match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
    if (!match) throw new Error("图片数据格式不正确。");
    const mime = match[1] || "image/png";
    const isBase64 = Boolean(match[2]);
    const raw = isBase64 ? atob(match[3]) : decodeURIComponent(match[3]);
    const bytes = new Uint8Array(raw.length);
    for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
    return new Blob([bytes], { type: mime });
  }
  

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error || new Error("读取图片失败。"));
      reader.readAsDataURL(blob);
    });
  }
  

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        resolve(result.includes(",") ? result.split(",")[1] : result);
      };
      reader.onerror = () => reject(reader.error || new Error("读取文件失败。"));
      reader.readAsDataURL(file);
    });
  }
  

  async function postJSON(url, payload) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const raw = await response.text();
    let data = null;
    try { data = JSON.parse(raw); } catch { data = null; }
    if (!response.ok) {
      const message = extractApiError(data, raw) || `HTTP ${response.status}`;
      const error = new Error(message);
      error.status = response.status;
      error.payload = data;
      throw error;
    }
    if (data && data.error) throw new Error(extractApiError(data, raw) || "接口返回了错误。");
    return data ?? { raw };
  }
  

  function extractApiError(data, raw = "") {
    if (data) {
      const candidates = [data.error?.message, data.error, data.message, data.detail, data.msg, data.raw];
      for (const candidate of candidates) {
        if (typeof candidate === "string" && candidate.trim()) return candidate.trim().slice(0, 700);
      }
    }
    const text = String(raw || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return text.slice(0, 700);
  }
  
  function buildBasePreview(raw) {
    const value = String(raw || "").trim();
    if (!value) return null;
    try {
      const url = new URL(value);
      if (!["http:", "https:"].includes(url.protocol)) return null;
      let path = url.pathname.replace(/\/+$/, "");
      path = path.replace(/\/(?:chat\/completions|models|images\/(?:generations|edits))$/i, "");
      if (!/(?:\/v\d+(?:beta)?(?:\/openai)?|\/openai)$/i.test(path)) path += "/v1";
      return `${url.origin}${path}`;
    } catch { return null; }
  }
  
  function updateEndpointPreview() {
    const base = buildBasePreview($("#apiBaseUrl")?.value);
    const preview = $("#endpointPreview");
    if (!preview) return;
    preview.innerHTML = base ? `<span>请求路径预览</span><code>${escapeHTML(base)}/chat/completions<br>${escapeHTML(base)}/images/generations<br>${escapeHTML(base)}/images/edits</code>` : `<span>请求路径预览</span><code>先填写有效的 http(s) API 地址</code>`;
  }
  
  function hasApiBase(settings = state.settings) { return Boolean(buildBasePreview(settings.baseUrl) && (settings.apiKey || settings.authType === "none")); }
  
  function updateApiIndicators() {
    const configured = hasApiBase();
    const label = !configured ? "API 未配置" : state.apiStatus === "ok" ? "API 已连接" : state.apiStatus === "error" ? "API 连接失败" : "API 已配置";
    const sidebarLabel = !configured ? "还没接上 API" : state.apiStatus === "ok" ? "API 已经接好" : state.apiStatus === "error" ? "API 需要检查" : "API 已配置";
    const cls = !configured ? "is-offline" : state.apiStatus === "ok" ? "is-online" : state.apiStatus === "error" ? "is-error" : "is-offline";
    for (const button of [$("#topApiButton"), $("#sidebarApiButton")]) {
      if (!button) continue;
      button.classList.remove("is-online", "is-offline", "is-error");
      button.classList.add(cls);
    }
    if ($("#topApiLabel")) $("#topApiLabel").textContent = label;
    if ($("#sidebarApiLabel")) $("#sidebarApiLabel").textContent = sidebarLabel;
    const textReady = Boolean(configured && state.settings.textModel);
    const imageReady = Boolean(configured && state.settings.imageModel);
    const note = $("#writerModelNote");
    if (note) {
      note.textContent = textReady ? `文本模型：${state.settings.textModel}` : "还没有选择文本模型，去 API 设置里接上吧。";
      note.classList.toggle("is-ready", textReady);
    }
    if ($("#imageModelBadge")) $("#imageModelBadge").textContent = imageReady ? state.settings.imageModel : "生图模型未设置";
    updateGenerateHint();
  }
  
  function setApiStatus(status, title, note) {
    state.apiStatus = status;
    const box = $("#apiStatusBox");
    if (!box) return;
    box.classList.remove("is-success", "is-error", "is-testing");
    if (status === "ok") box.classList.add("is-success");
    if (status === "error") box.classList.add("is-error");
    if (status === "testing") box.classList.add("is-testing");
    box.innerHTML = `<span class="status-light"></span><div><b>${escapeHTML(title)}</b><p>${escapeHTML(note)}</p></div>`;
    updateApiIndicators();
  }
  
  function fillSettingsForm() {
    const settings = state.settings;
    $("#apiBaseUrl").value = settings.baseUrl || "";
    $("#apiKey").value = settings.apiKey || "";
    $("#authType").value = settings.authType || "bearer";
    $("#textModel").value = settings.textModel || "";
    $("#imageModel").value = settings.imageModel || "";
    $("#imageMode").value = settings.imageMode || "auto";
    $("#extraHeaders").value = settings.extraHeaders || "";
    $("#apiKey").type = "password";
    $("#toggleApiKeyButton").innerHTML = icon("icon-eye");
    updateEndpointPreview();
  }
  
  function readSettingsForm() {
    const baseUrl = $("#apiBaseUrl").value.trim();
    const apiKey = $("#apiKey").value.trim();
    const authType = $("#authType").value;
    const textModel = $("#textModel").value.trim();
    const imageModel = $("#imageModel").value.trim();
    const imageMode = $("#imageMode").value;
    const extraHeaders = $("#extraHeaders").value.trim();
    if (!buildBasePreview(baseUrl)) throw new Error("请填写有效的 http(s) API Base URL。");
    if (authType !== "none" && !apiKey) throw new Error("请填写 API Key，或把鉴权方式改为“不添加密钥”。");
    if (extraHeaders) {
      let parsed;
      try { parsed = JSON.parse(extraHeaders); } catch { throw new Error("额外请求头不是有效的 JSON。"); }
      if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error("额外请求头必须是一个 JSON 对象。");
    }
    return { baseUrl, apiKey, authType, textModel, imageModel, imageMode, extraHeaders };
  }
  
  function settingsFingerprint(settings) { return [settings.baseUrl, settings.apiKey, settings.authType, settings.textModel, settings.imageModel, settings.extraHeaders].join("|"); }
  
  function openSettings() {
    fillSettingsForm();
    renderModelBrowser();
    if (state.apiStatus === "ok") setApiStatus("ok", "上次连接成功", "如果修改了地址、密钥或模型，请重新测试。");
    else if (state.apiStatus === "error") setApiStatus("error", "上次连接失败", "检查 Base URL、密钥、模型名与额外请求头后重试。");
    else setApiStatus("untested", "还没有测试", "填好信息后点一下测试。");
    const dialog = $("#settingsDialog");
    if (!dialog.open) dialog.showModal();
  }
  
  function clearApiSettings() {
    state.settings = { ...DEFAULT_SETTINGS };
    state.testedFingerprint = "";
    state.apiStatus = "untested";
    state.models = [];
    saveJSON(STORE.settings, state.settings);
    saveJSON(STORE.models, state.models);
    populateModelDatalists([]);
    renderModelBrowser("");
    fillSettingsForm();
    updateApiIndicators();
    closeSettings();
    toast("API 配置已经清空。", "success");
  }
  
  function closeSettings() { const dialog = $("#settingsDialog"); if (dialog?.open) dialog.close(); }
  
  function saveSettingsFromForm() {
    let next;
    try { next = readSettingsForm(); } catch (error) { toast(error.message, "error", 5000); return; }
    const sameAsTested = state.testedFingerprint === settingsFingerprint(next);
    state.settings = next;
    if (!sameAsTested) state.apiStatus = "untested";
    saveJSON(STORE.settings, state.settings);
    updateApiIndicators();
    closeSettings();
    toast("API 设置已经收好了。", "success");
  }
  
  function setButtonBusy(button, busy, label = "处理中…") {
    if (!button) return;
    if (busy) {
      if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
      button.disabled = true;
      button.innerHTML = `<span>${escapeHTML(label)}</span>`;
    } else {
      button.disabled = false;
      if (button.dataset.originalHtml) { button.innerHTML = button.dataset.originalHtml; delete button.dataset.originalHtml; }
    }
  }
  
  async function fetchModels() {
    let draft;
    try { draft = readSettingsForm(); } catch (error) { toast(error.message, "error", 5000); return; }
    setButtonBusy($("#fetchModelsButton"), true, "正在拉取…");
    setApiStatus("testing", "正在读取模型列表", "请求 /models，稍等一下。");
    try {
      const data = await postJSON("/api/models", { baseUrl: draft.baseUrl, apiKey: draft.apiKey, authType: draft.authType, extraHeaders: draft.extraHeaders });
      const models = extractModelIds(data);
      if (!models.length) throw new Error("接口返回成功，但没有找到模型 ID。");
      state.models = models;
      saveJSON(STORE.models, state.models);
      populateModelDatalists(models);
      if ($("#modelSearch")) $("#modelSearch").value = "";
      renderModelBrowser("");
      if (!$("#textModel").value) $("#textModel").value = models[0];
      if (!$("#imageModel").value) $("#imageModel").value = models.find((model) => /image|dall|flux|imagen|midjourney|seedream/i.test(model)) || models[0];
      renderModelBrowser("");
      $("#modelListNote").textContent = `找到 ${models.length} 个模型，已全部显示在下方。点击“设文本”或“设生图”即可填入。`;
      setApiStatus("ok", `找到 ${models.length} 个模型`, "完整列表已展开，可以搜索或直接选择。记得点“保存设置”。");
      toast(`找到 ${models.length} 个模型。`, "success");
    } catch (error) {
      setApiStatus("error", "模型列表读取失败", error.message);
      toast(`拉取模型失败：${error.message}`, "error", 6000);
    } finally { setButtonBusy($("#fetchModelsButton"), false); }
  }
  
  function extractModelIds(payload) {
    const ids = [];
    const seen = new Set();
    const add = (value) => {
      if (typeof value !== "string") return;
      const id = value.trim();
      if (!id || id.length > 240 || seen.has(id)) return;
      seen.add(id);
      ids.push(id);
    };
    const modelContainer = /^(?:data|models?|model_list|items|list|result|objects|catalog)$/i;
    const visit = (node, context = "root", depth = 0) => {
      if (node == null || depth > 8) return;
      if (typeof node === "string") {
        if (context === "root" || modelContainer.test(context) || /model/i.test(context)) add(node);
        return;
      }
      if (Array.isArray(node)) {
        for (const item of node) visit(item, context === "root" ? "models" : context, depth + 1);
        return;
      }
      if (typeof node !== "object") return;
      const entries = Object.entries(node);
      for (const [key, value] of entries) {
        const lowered = key.toLowerCase();
        if (/^(id|name|model|model_id|slug)$/i.test(key) && typeof value === "string") {
          if (context === "root" || modelContainer.test(context) || /model/i.test(context)) add(value);
          continue;
        }
        if (modelContainer.test(lowered) || /models?$/.test(lowered) || /catalog/.test(lowered)) visit(value, lowered, depth + 1);
      }
      const hasModelIdentity = entries.some(([key]) => /^(id|name|model|model_id|slug)$/i.test(key));
      if (!hasModelIdentity && modelContainer.test(context) && entries.length) {
        for (const [key, value] of entries) {
          if (!/^(object|status|success|error|message|code|created|owned_by)$/i.test(key) && /^[\w.:@\/-]{2,180}$/.test(key) && (typeof value === "string" || (value && typeof value === "object"))) add(key);
        }
      }
      if (context === "root" && entries.length && entries.every(([key]) => !/^(object|status|success|error|message|code)$/i.test(key))) {
        for (const [key, value] of entries) {
          if (typeof value === "string" && /^[\w.:@\/-]{2,180}$/.test(key)) add(key);
        }
      }
    };
    visit(payload);
    return ids;
  }
  
  function populateModelDatalists(models) {
    const options = models.map((model) => `<option value="${escapeHTML(model)}"></option>`).join("");
    $("#textModelList").innerHTML = options;
    $("#imageModelList").innerHTML = options;
  }
  
  function modelKind(model) {
    if (/(?:image|dall|flux|imagen|midjourney|stable.?diffusion|sdxl|seedream|recraft)/i.test(model)) return "生图";
    if (/(?:embed|whisper|tts|speech|audio|moderation|rerank)/i.test(model)) return "其他";
    return "文本";
  }
  
  function renderModelBrowser(query = $("#modelSearch")?.value || "") {
    const browser = $("#modelBrowser");
    const list = $("#modelBrowserList");
    const empty = $("#modelBrowserEmpty");
    const badge = $("#modelCountBadge");
    if (!browser || !list) return;
    const all = state.models;
    if (!all.length) {
      browser.hidden = true;
      badge.textContent = "0";
      list.innerHTML = "";
      return;
    }
    const normalized = query.trim().toLowerCase();
    const filtered = normalized ? all.filter((model) => model.toLowerCase().includes(normalized)) : all;
    browser.hidden = false;
    badge.textContent = normalized ? `${filtered.length} / ${all.length}` : String(all.length);
    empty.hidden = filtered.length > 0;
    list.innerHTML = filtered.map((model) => {
      const kind = modelKind(model);
      const textSelected = $("#textModel")?.value === model;
      const imageSelected = $("#imageModel")?.value === model;
      return `<div class="model-row${textSelected || imageSelected ? " is-selected" : ""}" data-model-id="${escapeHTML(model)}" role="option" aria-selected="${textSelected || imageSelected}"><span class="model-kind kind-${kind === "生图" ? "image" : kind === "其他" ? "other" : "text"}">${kind}</span><span class="model-id" title="${escapeHTML(model)}">${escapeHTML(model)}</span><button type="button" class="model-use-button${textSelected ? " is-current" : ""}" data-model-target="text" data-model-value="${escapeHTML(model)}">${textSelected ? "当前文本" : "设文本"}</button><button type="button" class="model-use-button${imageSelected ? " is-current" : ""}" data-model-target="image" data-model-value="${escapeHTML(model)}">${imageSelected ? "当前生图" : "设生图"}</button></div>`;
    }).join("");
  }
  
  function syncModelSelection() {
    renderModelBrowser();
  }
  
  function chooseModel(target, model) {
    const input = target === "image" ? $("#imageModel") : $("#textModel");
    if (!input) return;
    input.value = model;
    syncModelSelection();
    toast(`已设为${target === "image" ? "生图" : "文本"}模型：${model}`, "success", 2600);
  }
  
  async function testApiConnection() {
    let draft;
    try { draft = readSettingsForm(); } catch (error) { toast(error.message, "error", 5000); return; }
    if (!draft.textModel) { toast("请先填写文本模型名。", "error"); return; }
    setButtonBusy($("#testApiButton"), true, "正在测试…");
    setApiStatus("testing", "正在敲门", "让文本模型回复一个短词，确认整条线路通畅。");
    const started = performance.now();
    try {
      const data = await postJSON("/api/chat", {
        baseUrl: draft.baseUrl, apiKey: draft.apiKey, authType: draft.authType, extraHeaders: draft.extraHeaders,
        model: draft.textModel,
        messages: [{ role: "system", content: "You are a connection test. Reply with exactly: CONNECTED. Do not include reasoning or explanations." }, { role: "user", content: "Reply with exactly one word: CONNECTED" }],
        temperature: 0, maxTokens: 256 + reasoningTokenReserve(state.settings.textModel), stream: false
      });
      const text = extractChatText(data);
      if (!text) {
        const reasoning = extractReasoningText(data);
        throw new Error(reasoning
          ? "连接成功，但模型只返回了思考内容，没有最终回答。请换用非推理文本模型，或增大最大输出长度。"
          : "连接成功，但响应里没有可读取的文本内容。可能是模型返回为空，或接口响应格式不兼容。");
      }
      state.testedFingerprint = settingsFingerprint(draft);
      setApiStatus("ok", `连接成功 · ${Math.round(performance.now() - started)}ms`, `模型回复：${text.trim().slice(0, 70)}`);
      toast("API 线路通了。", "success");
    } catch (error) {
      state.testedFingerprint = "";
      setApiStatus("error", "连接失败", error.message);
      toast(`连接失败：${error.message}`, "error", 6500);
    } finally { setButtonBusy($("#testApiButton"), false); }
  }
  
  function contentToText(content) {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) return content.map((part) => typeof part === "string" ? part : part?.text || part?.content || part?.output_text || "").join("");
    if (content && typeof content === "object") {
      const nested = content.text ?? content.content ?? content.output_text ?? content.value ?? content.message?.content;
      return nested == null ? "" : contentToText(nested);
    }
    return content ? String(content) : "";
  }
  
  function extractChatText(payload) {
    if (!payload) return "";
    if (typeof payload === "string") return payload;
    const choice = payload.choices?.[0];
    const wrapped = payload.data && payload.data !== payload ? extractChatText(payload.data) : "";
    const candidates = [
      payload.output_text,
      choice?.message?.content,
      choice?.message?.parts,
      choice?.text,
      choice?.delta?.content,
      payload.candidates?.[0]?.content?.parts,
      payload.message?.content,
      payload.output?.[0]?.content?.[0]?.text,
      payload.output?.map?.((item) => item?.content?.map?.((part) => part?.text || "").join("")).join(""),
      payload.result,
      wrapped
    ];
    for (const candidate of candidates) {
      const text = contentToText(candidate);
      if (text.trim()) return text;
    }
    return "";
  }
  
  function extractReasoningText(payload) {
    if (!payload || typeof payload !== "object") return "";
    const choice = payload.choices?.[0];
    const responseReasoning = payload.output?.filter?.((item) => item?.type === "reasoning").map((item) => item?.content?.map?.((part) => part?.text || "").join("")).join("") || "";
    const candidates = [
      choice?.message?.reasoning_content,
      choice?.message?.reasoning,
      choice?.message?.reasoning_text,
      choice?.delta?.reasoning_content,
      choice?.delta?.reasoning,
      payload.reasoning_content,
      payload.reasoning,
      responseReasoning
    ];
    for (const candidate of candidates) {
      const text = contentToText(candidate);
      if (text.trim()) return text;
    }
    return "";
  }
  
  function reasoningTokenReserve(model) {
    const name = String(model || "").toLowerCase();
    return /gemini|reason|think|qwq|gpt-5|(?:^|[-_/])(?:o1|o3|o4|o5)(?:$|[-_/])/i.test(name) ? 3500 : 0;
  }
  
  function extractDelta(payload) {
    const choice = payload?.choices?.[0];
    return contentToText(choice?.delta?.content || choice?.message?.content || choice?.text || payload?.delta || payload?.output_text || "");
  }
  
  function extractFinishReason(payload) {
    return payload?.choices?.[0]?.finish_reason || payload?.candidates?.[0]?.finishReason || payload?.finish_reason || "";
  }
  
  async function consumeChatStream(response, onDelta, onMeta = null) {
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const data = await response.json();
      if (data?.error) throw new Error(extractApiError(data, JSON.stringify(data)));
      if (extractReasoningText(data)) onMeta?.({ reasoning: true });
      const finishReason = extractFinishReason(data);
      if (finishReason) onMeta?.({ finishReason });
      const text = extractChatText(data);
      if (text) onDelta(text);
      return text;
    }
    if (!response.body) throw new Error("上游响应没有可读取的内容。");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let allRaw = "";
    let emitted = false;
    const processData = (raw) => {
      const data = raw.trim();
      if (!data || data === "[DONE]") return;
      try {
        const parsed = JSON.parse(data);
        if (parsed?.error) throw new Error(extractApiError(parsed, data));
        if (extractReasoningText(parsed)) onMeta?.({ reasoning: true });
        const finishReason = extractFinishReason(parsed);
        if (finishReason) onMeta?.({ finishReason });
        const delta = extractDelta(parsed) || extractChatText(parsed);
        if (delta) { emitted = true; onDelta(delta); }
      } catch (error) {
        if (error instanceof SyntaxError) {
          if (data && !data.startsWith("event:")) { emitted = true; onDelta(data); }
        } else throw error;
      }
    };
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      allRaw += chunk;
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (line.startsWith("data:")) processData(line.slice(5));
        else if (line.trim().startsWith("{") && line.trim().endsWith("}")) processData(line);
      }
    }
    buffer += decoder.decode();
    if (buffer.startsWith("data:")) processData(buffer.slice(5));
    else if (buffer.trim()) processData(buffer);
    if (!emitted) {
      let parsedText = "";
      try { parsedText = extractChatText(JSON.parse(allRaw)); } catch { parsedText = ""; }
      if (parsedText) { onDelta(parsedText); return parsedText; }
      return allRaw.trim();
    }
    return "";
  }
  
  function saveStoryConfig(showState = false) {
    state.story.title = ($("#manuscriptTitle")?.value || state.story.title || "未命名故事").trim() || "未命名故事";
    state.story.updatedAt = Date.now();
    const ok = persistActiveStory();
    const pill = $("#savePill");
    const status = $("#saveStatus");
    if (pill) pill.innerHTML = `<span class="save-dot"></span><span>${ok ? "章节自动记录" : "保存失败"}</span>`;
    if (status) status.innerHTML = `<span class="save-dot"></span>${ok ? "章节自动记录到这台电脑" : "记录失败，请先导出备份"}`;
    if (showState) toast(ok ? "故事设置已保存。" : "保存失败。", ok ? "success" : "error");
    return ok;
  }
  
  function scheduleStorySave() {
    clearTimeout(state.saveTimer);
    const pill = $("#savePill");
    if (pill) pill.innerHTML = `<span class="save-dot"></span><span>正在记录</span>`;
    state.saveTimer = window.setTimeout(() => saveStoryConfig(), 420);
  }
  
  function getActiveChapter() {
    return state.chapters.find((chapter) => chapter.id === state.story.activeChapterId) || state.chapters[state.chapters.length - 1] || null;
  }
  
  function renderInstructionSummary() {
    const summary = $("#instructionSummary");
    if (!summary) return;
    const text = String(state.story.instructions || "").replace(/\s+/g, " ").trim();
    summary.textContent = text ? (text.length > 100 ? `${text.slice(0, 100)}…` : text) : "还没有长期要求，可以填写文风、人称、禁忌和角色设定。";
    summary.classList.toggle("has-instructions", Boolean(text));
  }
  
  function renderChapterReader(options = {}) {
    const reader = $("#chapterReader");
    const badge = $("#chapterBadge");
    const live = $("#chapterLiveState");
    if (!reader) return;
    if (options.streaming) {
      const number = options.number || 1;
      const nearBottom = reader.scrollHeight - reader.scrollTop - reader.clientHeight < 80;
      const shouldFollow = options.forceFollow || reader.dataset.follow === "true" || nearBottom;
      const previousTop = reader.scrollTop;
      if (options.forceFollow) reader.dataset.follow = "true";
      badge.textContent = options.mode === "rewrite" ? `第 ${number} 章 · 重写中` : `第 ${number} 章 · 生成中`;
      live.textContent = "AI 正在写，请稍等";
      reader.classList.add("is-streaming");
      $("#editChapterButton").disabled = true;
      $("#deleteChapterButton").disabled = true;
      reader.textContent = options.text || "滴嘟正在构思这一章的开头…";
      if (shouldFollow) reader.scrollTop = reader.scrollHeight;
      else reader.scrollTop = previousTop;
      return;
    }
    reader.classList.remove("is-streaming");
    const preserveScroll = Boolean(options.preserveReaderScroll);
    const shouldFollow = reader.dataset.follow === "true";
    const previousTop = reader.scrollTop;
    const chapter = getActiveChapter();
    if (!chapter) {
      badge.textContent = "尚未生成章节";
      live.textContent = "等待第一章";
      reader.innerHTML = `<div class="chapter-reader-empty"><span class="empty-mascot"><svg viewBox="0 0 160 130" aria-hidden="true"><use href="#dudu-mascot"/></svg></span><h3>这里会长出第一段故事</h3><p>在右侧写下第一章要求，滴嘟写完后会自动保存并编号。</p></div>`;
    } else {
      badge.textContent = `第 ${chapter.number} 章`;
      live.textContent = `已自动保存 · ${formatDate(chapter.updatedAt || chapter.createdAt)}`;
      reader.textContent = String(chapter.content || "").trim();
    }
    $("#editChapterButton").disabled = !chapter;
    $("#deleteChapterButton").disabled = !chapter;
    if (preserveScroll) {
      reader.scrollTop = shouldFollow ? reader.scrollHeight : previousTop;
    } else {
      reader.scrollTop = 0;
      reader.dataset.follow = "true";
    }
    updateStoryStats();
  }
  
  function renderChapterList() {
    const host = $("#chapterList");
    if (!host) return;
    const activeId = getActiveChapter()?.id;
    host.innerHTML = state.chapters.length
      ? state.chapters.map((chapter) => `<button type="button" class="chapter-list-item${chapter.id === activeId ? " is-active" : ""}" data-chapter-id="${escapeHTML(chapter.id)}"><span class="chapter-number">${String(chapter.number).padStart(2, "0")}</span><span class="chapter-list-copy"><b>第 ${chapter.number} 章</b><small>${formatNumber(String(chapter.content || "").replace(/\s/g, "").length)} 字 · ${formatDate(chapter.updatedAt || chapter.createdAt)}</small></span></button>`).join("")
      : `<div class="chapter-list-empty">还没有章节，生成后会按顺序记录在这里。</div>`;
    if ($("#chapterListCount")) $("#chapterListCount").textContent = `${state.chapters.length} 章`;
  }
  
  function renderOutlineStatus() {
    const status = $("#outlineStatus");
    if (!status) return;
    status.classList.remove("is-ready", "is-stale");
    if (!state.chapters.length) status.textContent = "大纲待建立";
    else if (state.story.outline && !state.story.outlineStale) { status.textContent = state.story.outlineManual ? "手动大纲" : "大纲已同步"; status.classList.add("is-ready"); }
    else if (state.story.outline) { status.textContent = "大纲待更新"; status.classList.add("is-stale"); }
    else { status.textContent = "大纲待建立"; status.classList.add("is-stale"); }
  }
  
  function updateStoryStats() {
    const chapter = getActiveChapter();
    const count = String(chapter?.content || "").replace(/\s/g, "").length;
    if ($("#chapterCount")) $("#chapterCount").textContent = formatNumber(state.chapters.length);
    if ($("#charCount")) $("#charCount").textContent = formatNumber(count);
    if ($("#readingTime")) $("#readingTime").textContent = String(Math.max(count ? 1 : 0, Math.ceil(count / 450)));
    renderChapterList();
    renderOutlineStatus();
  }
  
  async function loadStoryChapters(options = {}) {
    const allRecords = await chapterDbGetAll();
    for (const record of allRecords) {
      if (!record.storyId) await chapterDbPut({ ...record, storyId: state.story.id });
    }
    let records = allRecords
      .filter((chapter) => chapter.storyId === state.story.id || !chapter.storyId)
      .map((chapter) => ({ ...chapter, storyId: chapter.storyId || state.story.id }));
    records.sort((a, b) => a.number - b.number);
    if (!records.length && !state.story.migratedLegacy && String(state.manuscript?.body || "").trim()) {
      const now = Date.now();
      const migrated = { id: uid("chapter"), storyId: state.story.id, number: 1, title: "第 1 章", content: state.manuscript.body.trim(), prompt: "从旧版手稿迁移", createdAt: state.manuscript.updatedAt || now, updatedAt: state.manuscript.updatedAt || now };
      await chapterDbPut(migrated);
      records = [migrated];
      if (!state.story.title || state.story.title === "未命名故事") state.story.title = state.manuscript.title || "未命名故事";
      state.story.migratedLegacy = true;
    }
    state.chapters = records;
    state.story.chapterCount = records.length;
    const activeExists = records.some((chapter) => chapter.id === state.story.activeChapterId);
    if (!activeExists) state.story.activeChapterId = records[records.length - 1]?.id || "";
    if ($("#manuscriptTitle")) $("#manuscriptTitle").value = state.story.title || "未命名故事";
    saveStoryConfig();
    renderInstructionSummary();
    renderChapterReader({ preserveReaderScroll: Boolean(options.preserveReaderScroll) });
    updateStoryStats();
  }
  
  function selectChapter(id) {
    if (!$("#chapterEditor").hidden) { toast("请先保存或取消当前章节编辑。", "warning"); return; }

    if (!state.chapters.some((chapter) => chapter.id === id)) return;
    state.story.activeChapterId = id;
    saveStoryConfig();
    renderChapterReader();
  }
  
  function openRewriteRequestDialog() {
    if (!$("#chapterEditor").hidden) { toast("请先保存或取消当前章节编辑。", "warning"); return; }

    const current = getActiveChapter();
    if (!current) { toast("还没有可重写的章节。", "warning"); return; }
    $("#rewriteRequestTitle").textContent = `重写第 ${current.number} 章`;
    $("#rewriteChapterNote").textContent = "重写成功后会覆盖当前章，不会新增章节编号。";
    $("#rewriteInstructions").value = "";
    const dialog = $("#rewriteRequestDialog");
    if (!dialog.open) dialog.showModal();
    $("#rewriteInstructions").focus();
  }
  
  function closeRewriteRequestDialog() {
    const dialog = $("#rewriteRequestDialog");
    if (dialog?.open) dialog.close();
  }
  
  function confirmRewriteRequest() {
    const instruction = $("#rewriteInstructions").value.trim();
    closeRewriteRequestDialog();
    runChapterGeneration("rewrite", { instruction });
  }
  
  function startChapterEdit() {
    const chapter = getActiveChapter();
    if (!chapter) { toast("还没有可编辑的章节。", "warning"); return; }
    $("#chapterEditor").value = String(chapter.content || "");
    $("#chapterReader").hidden = true;
    $("#chapterEditor").hidden = false;
    $("#chapterEditBar").hidden = false;
    $("#editChapterButton").disabled = true;
    $("#deleteChapterButton").disabled = true;
    $("#chapterEditor").focus();
  }
  
  function cancelChapterEdit() {
    $("#chapterEditor").hidden = true;
    $("#chapterEditBar").hidden = true;
    $("#chapterReader").hidden = false;
    renderChapterReader({ preserveReaderScroll: true });
  }
  
  async function saveChapterEdit() {
    const chapter = getActiveChapter();
    if (!chapter) return;
    const content = $("#chapterEditor").value.replace(/\r\n?/g, "\n");
    const record = { ...chapter, content, updatedAt: Date.now() };
    await chapterDbPut(record);
    state.story.outlineStale = true;
    persistActiveStory();
    $("#chapterEditor").hidden = true;
    $("#chapterEditBar").hidden = true;
    $("#chapterReader").hidden = false;
    await loadStoryChapters({ preserveReaderScroll: true });
    queueStoryOutlineUpdate(record, { revision: true });
    toast("本章修改已保存，后台大纲正在增量更新。", "success", 4800);
  }
  
  async function deleteActiveChapter() {
    const chapter = getActiveChapter();
    if (!chapter) return;
    if (!window.confirm(`删除第 ${chapter.number} 章？删除后会重新连续编号。`)) return;
    await chapterDbDelete(chapter.id);
    const remaining = (await chapterDbGetAll()).filter((chapter) => chapter.storyId === state.story.id).sort((a, b) => a.number - b.number);
    for (const [index, item] of remaining.entries()) {
      const number = index + 1;
      if (item.number !== number || item.title !== `第 ${number} 章`) await chapterDbPut({ ...item, number, title: `第 ${number} 章` });
    }
    state.story.activeChapterId = remaining[Math.max(0, Math.min(remaining.length - 1, chapter.number - 2))]?.id || remaining[remaining.length - 1]?.id || "";
    if (state.story.outline) state.story.outline = `${state.story.outline}\n\n【章节调整】第 ${chapter.number} 章已删除，后续章节已重新连续编号。`;
    state.story.outlineFingerprint = storyOutlineFingerprint();
    state.story.outlineStale = true;
    persistActiveStory();
    await loadStoryChapters();
    toast("章节已删除并重新编号，大纲已记录这次调整。", "success", 5000);
  }
  
  function updateOutlineDialogMeta() {
    const meta = $("#outlineDialogMeta");
    if (!meta) return;
    const text = String(state.story.outline || "").trim();
    const draft = String($("#storyOutlineEditor")?.value || "").trim();
    const dirty = draft !== text;
    const stateText = text ? (state.story.outlineStale ? "待更新" : state.story.outlineManual ? "手动大纲已启用" : "自动大纲已同步") : "尚未建立";
    meta.textContent = `${state.chapters.length} 章 · ${formatNumber(draft.length)} 字 · ${stateText}${dirty ? " · 有未保存修改" : ""}`;
    $("#rebuildOutlineButton").disabled = !state.chapters.length || state.outlineRebuildInProgress;
  }
  
  function updateOutlineProgress(current, total, message) {
    const box = $("#outlineRebuildProgress");
    if (!box) return;
    box.hidden = false;
    const percent = total ? Math.round((current / total) * 100) : 0;
    $("#outlineProgressBar").style.width = `${percent}%`;
    $("#outlineProgressText").textContent = message;
  }
  
  function openStoryOutlineDialog() {
    $("#storyOutlineEditor").value = state.story.outline || "";
    updateOutlineDialogMeta();
    const dialog = $("#storyOutlineDialog");
    if (!dialog.open) dialog.showModal();
    $("#storyOutlineEditor").focus();
  }
  
  function closeStoryOutlineDialog() {
    const dialog = $("#storyOutlineDialog");
    if (dialog?.open) dialog.close();
  }
  
  function saveStoryOutlineEdits() {
    const text = $("#storyOutlineEditor").value.trim();
    state.story.outline = text;
    state.story.outlineFingerprint = storyOutlineFingerprint();
    state.story.outlineManual = Boolean(text);
    state.story.outlineStale = !text && state.chapters.length > 0;
    persistActiveStory();
    renderOutlineStatus();
    updateOutlineDialogMeta();
    closeStoryOutlineDialog();
    toast(text ? "手动大纲已保存，后续生成会使用这一版。" : "大纲已清空，下次生成前会重新整理。", "success", 4700);
  }
  
  async function rebuildOutlineManually() {
    if (!state.chapters.length) { toast("还没有章节可用来生成大纲。", "warning"); return; }
    const button = $("#rebuildOutlineButton");
    state.outlineRebuildInProgress = true;
    button.disabled = true;
    updateOutlineProgress(0, 0, "正在统计章节并准备批次…");
    state.story.outlineStale = true;
    state.story.outlineManual = false;
    persistActiveStory();
    let failureMessage = "";
    try {
      const ok = await ensureStoryOutline({
        onProgress: (progress) => updateOutlineProgress(progress.current, progress.total, progress.message),
        onError: (message) => { failureMessage = message; updateOutlineProgress(0, 0, `重建失败：${message}`); }
      });
      if (ok) {
        $("#storyOutlineEditor").value = state.story.outline || "";
        updateOutlineProgress(1, 1, "重建完成，可以检查内容并保存或关闭窗口。");
        toast("精简大纲已重建完成。", "success", 4200);
      } else {
        updateOutlineProgress(0, 0, `重建失败：${failureMessage || "请检查文本模型或稍后重试。"}`);
      }
    } finally {
      state.outlineRebuildInProgress = false;
      await loadStoryChapters({ preserveReaderScroll: true });
      $("#storyOutlineEditor").value = state.story.outline || "";
      updateOutlineDialogMeta();
      button.disabled = false;
    }
  }
  
  function openStoryInstructionDialog() {
    const dialog = $("#storyInstructionDialog");
    $("#storyInstructions").value = state.story.instructions || "";
    if (!dialog.open) dialog.showModal();
    $("#storyInstructions").focus();
  }
  
  function closeStoryInstructionDialog() { const dialog = $("#storyInstructionDialog"); if (dialog?.open) dialog.close(); }
  
  function saveStoryInstructions() {
    state.story.instructions = $("#storyInstructions").value.trim();
    saveStoryConfig(false);
    renderInstructionSummary();
    closeStoryInstructionDialog();
    toast(state.story.instructions ? "后台写作指令已启用。" : "后台写作指令已清空。", "success");
  }
  
  async function newStory() {
    if (state.writerBusy) { toast("当前章节还在生成，结束后再新建小说。", "warning"); return; }
    if (state.writerReferenceBusy) { toast("参考资料还在读取，完成后再新建小说。", "warning"); return; }
    if (!$("#chapterEditor").hidden) { toast("请先保存或取消当前章节编辑，再新建小说。", "warning"); return; }
    rememberActiveWriterImages();
    saveStoryConfig();
    clearTimeout(state.saveTimer);
    const number = state.stories.length + 1;
    const now = Date.now();
    const story = normalizeStoryObject({
      ...DEFAULT_STORY,
      id: uid("story"),
      title: `新小说 ${number}`,
      instructions: "",
      activeChapterId: "",
      migratedLegacy: true,
      outline: "",
      outlineFingerprint: "",
      outlineStale: true,
      outlineManual: false,
      chapterCount: 0,
      createdAt: now,
      updatedAt: now
    });
    state.stories.push(story);
    state.story = story;
    state.chapters = [];
    persistStoryLibrary();
    loadWriterFilesForActiveStory();
    loadWriterImagesForActiveStory();
    $("#manuscriptTitle").value = story.title;
    $("#writerPrompt").value = "";
    $("#chapterEditor").hidden = true;
    $("#chapterEditBar").hidden = true;
    $("#chapterReader").hidden = false;
    await loadStoryChapters();
    renderStoryLibrary();
    toast(`已新建《${story.title}》，旧小说仍完整保存在小说库。`, "success", 5000);
  }
  
  async function switchStory(storyId) {
    if (state.writerBusy) { toast("当前章节还在生成，结束后再切换小说。", "warning"); return; }
    if (state.writerReferenceBusy) { toast("参考资料还在读取，完成后再切换小说。", "warning"); return; }
    if (!$("#chapterEditor").hidden) { toast("请先保存或取消当前章节编辑，再切换小说。", "warning"); return; }
    if (!storyId || storyId === state.story.id) { closeStoryLibraryDialog(); return; }
    const next = findStoryById(storyId);
    if (!next) return;
    rememberActiveWriterImages();
    saveStoryConfig();
    clearTimeout(state.saveTimer);
    state.story = next;
    state.chapters = [];
    persistStoryLibrary();
    loadWriterFilesForActiveStory();
    loadWriterImagesForActiveStory();
    $("#manuscriptTitle").value = next.title || "未命名故事";
    $("#writerPrompt").value = "";
    $("#chapterEditor").hidden = true;
    $("#chapterEditBar").hidden = true;
    $("#chapterReader").hidden = false;
    closeStoryLibraryDialog();
    await loadStoryChapters();
    renderStoryLibrary();
    toast(`已切换到《${next.title || "未命名故事"}》。`, "success", 3600);
  }
  function renderStoryLibrary() {
    const host = $("#storyLibraryList");
    if (!host) return;
    host.innerHTML = state.stories.map((story, index) => {
      const active = story.id === state.story.id;
      const count = active ? state.chapters.length : Number(story.chapterCount || 0);
      const title = story.title || `新小说 ${index + 1}`;
      return `<div class="story-library-row"><button type="button" class="story-library-item${active ? " is-active" : ""}" data-story-id="${escapeHTML(story.id)}"><div><b>${escapeHTML(title)}</b><small>${count} 章 · 更新于 ${formatDate(story.updatedAt || story.createdAt)}</small></div>${active ? '<span class="story-library-badge">当前</span>' : '<span class="story-library-badge" style="background:var(--paper-deep);color:var(--ink-soft)">打开</span>'}</button><button type="button" class="story-library-delete" data-delete-story-id="${escapeHTML(story.id)}" title="删除《${escapeHTML(title)}》" aria-label="删除《${escapeHTML(title)}》">${icon("icon-trash")}</button></div>`;
    }).join("");
  }
  async function deleteStory(storyId) {
    if (state.writerBusy) { toast("当前章节还在生成，结束后再删除小说。", "warning"); return; }
    if (state.writerReferenceBusy) { toast("参考资料还在读取，完成后再删除小说。", "warning"); return; }
    if (!$("#chapterEditor").hidden) { toast("请先保存或取消当前章节编辑，再删除小说。", "warning"); return; }
    if (state.outlineUpdateQueue) { toast("后台大纲还在更新，完成后再删除小说。", "warning"); return; }
    const index = state.stories.findIndex((story) => story.id === storyId);
    if (index < 0) return;
    const target = state.stories[index];
    const active = target.id === state.story.id;
    const count = active ? state.chapters.length : Number(target.chapterCount || 0);
    const confirmed = window.confirm(`删除《${target.title || "未命名故事"}》？\n\n这会同时删除该小说的 ${count} 个章节、参考资料和后台大纲，且无法恢复。`);
    if (!confirmed) return;
    try {
      const records = await chapterDbGetAll();
      const recordsToDelete = records.filter((chapter) => chapter.storyId === storyId || (!chapter.storyId && active));
      for (const chapter of recordsToDelete) await chapterDbDelete(chapter.id);
      state.writerImagesByStory.delete(storyId);
      state.stories.splice(index, 1);

      if (active) {
        clearTimeout(state.saveTimer);
        let next = state.stories[Math.min(index, state.stories.length - 1)];
        if (!next) {
          const now = Date.now();
          next = normalizeStoryObject({
            ...DEFAULT_STORY,
            id: uid("story"),
            title: "未命名故事",
            migratedLegacy: true,
            createdAt: now,
            updatedAt: now
          });
          state.stories.push(next);
        }
        state.story = next;
        state.chapters = [];
        persistStoryLibrary();
        loadWriterFilesForActiveStory();
        loadWriterImagesForActiveStory();
        $("#manuscriptTitle").value = next.title || "未命名故事";
        $("#writerPrompt").value = "";
        $("#chapterEditor").hidden = true;
        $("#chapterEditBar").hidden = true;
        $("#chapterReader").hidden = false;
        await loadStoryChapters();
      } else {
        persistStoryLibrary();
      }

      renderStoryLibrary();
      toast(`已删除《${target.title || "未命名故事"}》及其章节。`, "success", 4600);
    } catch (error) {
      toast(`删除小说失败：${error.message}`, "error", 6200);
    }
  }
  
  async function openStoryLibraryDialog() {
    saveStoryConfig();
    const allRecords = await chapterDbGetAll();
    const fallbackStoryId = state.stories[0]?.id;
    const counts = {};
    for (const chapter of allRecords) {
      const storyId = chapter.storyId || fallbackStoryId;
      if (storyId) counts[storyId] = (counts[storyId] || 0) + 1;
    }
    for (const story of state.stories) story.chapterCount = story.id === state.story.id ? state.chapters.length : counts[story.id] || 0;
    persistStoryLibrary();
    renderStoryLibrary();
    const dialog = $("#storyLibraryDialog");
    if (!dialog.open) dialog.showModal();
  }
  
  function closeStoryLibraryDialog() {
    const dialog = $("#storyLibraryDialog");
    if (dialog?.open) dialog.close();
  }
  async function exportAllChapters() {
    const records = (await chapterDbGetAll()).filter((chapter) => chapter.storyId === state.story.id).sort((a, b) => a.number - b.number);
    if (!records.length) { toast("还没有可导出的章节。", "warning"); return; }
    const title = state.story.title || "未命名故事";
    const content = `《${title}》\n共 ${records.length} 章\n\n${records.map((chapter) => `第 ${chapter.number} 章\n\n${String(chapter.content || "").trim()}`).join("\n\n\n")}\n`;
    downloadBlob(new Blob(["\uFEFF" + content], { type: "text/plain;charset=utf-8" }), sanitizeFilename(title, "txt"));
    toast(`已导出全书 ${records.length} 章。`, "success");
  }
  
  async function exportAllChaptersToWord() {
    const records = (await chapterDbGetAll()).filter((chapter) => chapter.storyId === state.story.id).sort((a, b) => a.number - b.number);
    if (!records.length) { toast("还没有可导出的章节。", "warning"); return; }
    const button = $("#exportWordButton");
    button.disabled = true;
    button.classList.add("is-loading");
    try {
      const title = state.story.title || "未命名故事";
      const response = await fetch("/api/export-docx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          chapters: records.map((chapter) => ({ number: chapter.number, title: chapter.title || `第 ${chapter.number} 章`, content: chapter.content || "" }))
        })
      });
      if (!response.ok) {
        const raw = await response.text();
        let data = null;
        try { data = JSON.parse(raw); } catch { data = null; }
        throw new Error(extractApiError(data, raw) || `HTTP ${response.status}`);
      }
      const blob = await response.blob();
      downloadBlob(blob, sanitizeFilename(title, "docx"));
      toast(`已导出 Word 文档，共 ${records.length} 章。`, "success", 4200);
    } catch (error) {
      toast(`Word 导出失败：${error.message}`, "error", 6500);
    } finally {
      button.disabled = false;
      button.classList.remove("is-loading");
    }
  }
  
  function storyOutlineFingerprint(records = state.chapters) {
    return records.map((chapter) => `${chapter.number}:${chapter.id}:${chapter.updatedAt || chapter.createdAt || 0}`).join("|");
  }
  
  async function requestOutlineUpdate(prompt, maxTokens = 2800) {
    if (!hasApiBase() || !state.settings.textModel) throw new Error("没有可用的文本模型。");
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: state.writerAbort?.signal,
      body: JSON.stringify({
        baseUrl: state.settings.baseUrl,
        apiKey: state.settings.apiKey,
        authType: state.settings.authType,
        extraHeaders: state.settings.extraHeaders,
        model: state.settings.textModel,
        messages: [
          { role: "system", content: "你是小说资料管理员。你的任务是维护一份供后续写作使用的一致性大纲。只输出大纲正文，不要解释过程，不要写正文。" },
          { role: "user", content: prompt }
        ],
        temperature: 0.25,
        maxTokens: Math.min(16000, maxTokens + reasoningTokenReserve(state.settings.textModel)),
        stream: false
      })
    });
    const raw = await response.text();
    let data = null;
    try { data = JSON.parse(raw); } catch { data = null; }
    if (!response.ok || data?.error) throw new Error(extractApiError(data, raw) || `HTTP ${response.status}`);
    const text = extractChatText(data).trim();
    if (!text) throw new Error("大纲模型返回了空内容。");
    return text;
  }
  
  async function rebuildStoryOutline(onProgress = null) {
    const records = state.chapters.slice().sort((a, b) => a.number - b.number);
    if (!records.length) return "";
    const batches = [];
    let current = [];
    let size = 0;
    for (const chapter of records) {
      const body = String(chapter.content || "").trim().slice(0, 18000);
      if (current.length && size + body.length > 42000) { batches.push(current); current = []; size = 0; }
      current.push(`【第 ${chapter.number} 章】\n${body}`);
      size += body.length;
    }
    if (current.length) batches.push(current);
    let rolling = "";
    const total = batches.length;
    onProgress?.({ current: 0, total, message: `共 ${total} 批，准备开始整理…` });
    for (let index = 0; index < batches.length; index += 1) {
      const batch = batches[index];
      onProgress?.({ current: index, total, message: `正在整理第 ${index + 1}/${total} 批…` });
      const prompt = `${rolling ? `【已有后台大纲】\n${rolling}\n\n` : ""}【新增章节】\n${batch.join("\n\n")}\n\n请整理成供后续写作使用的高密度大纲。每个章节通常只用 2-3 句话概括，控制在约 100 字；只有重要人物关系变化、关键伏笔、未解决冲突或角色状态变化，可以额外补充 1-2 句。保留必要的一致性事实，但删除过程性描写、氛围铺陈和长篇剧情复述。输出简洁分条，不要解释。`;
      rolling = await requestOutlineUpdate(prompt, 2200);
      onProgress?.({ current: index + 1, total, message: index + 1 === total ? "正在汇总最终大纲…" : `已完成 ${index + 1}/${total} 批…` });
    }
    return rolling.trim();
  }
  
  async function ensureStoryOutline(options = {}) {
    if (!state.chapters.length) return true;
    if (state.story.outline) return true;
    try {
      renderOutlineStatus();
      $("#outlineStatus").textContent = "正在同步…";
      $("#outlineStatus").classList.add("is-stale");
      const reportProgress = (progress) => {
        options.onProgress?.(progress);
        if (progress.total) $("#outlineStatus").textContent = `同步 ${progress.current}/${progress.total}`;
      };
      const outline = await rebuildStoryOutline(reportProgress);
      state.story.outline = outline;
      state.story.outlineFingerprint = storyOutlineFingerprint();
      state.story.outlineStale = false;
      state.story.outlineManual = false;
      persistActiveStory();
      renderOutlineStatus();
      return true;
    } catch (error) {
      state.story.outlineStale = true;
      persistActiveStory();
      renderOutlineStatus();
      options.onError?.(error.message);
      toast(`后台大纲同步失败，本次仍会使用已有资料继续：${error.message}`, "warning", 6200);
      return false;
    }
  }
  
  async function updateStoryOutlineAfterChapter(record, options = {}) {
    const storyId = record.storyId || state.story.id;
    const story = findStoryById(storyId) || state.story;
    const previous = String(story.outline || "").trim();
    const revision = Boolean(options.revision);
    const chapterText = String(record.content || "").trim().slice(0, 32000);
    const prompt = `【第 ${record.number} 章${revision ? "修订版" : "新章节"}】\n${chapterText}\n\n用 2-3 句话概括这一章，通常控制在 50-100 字；只有重要人物关系变化、关键伏笔、未解决冲突或角色状态变化，可以额外补充 1-2 句，最多约 150 字。不要复述旧大纲，不要写过程性描写或剧情散文。`;
    const addition = (await requestOutlineUpdate(prompt, 450)).trim();
    if (!addition) throw new Error("大纲模型没有返回本章要点。");
    const label = `【第 ${record.number} 章${revision ? "修订" : "新增"}要点】`;
    story.outline = `${previous ? `${previous}\n\n` : ""}${label}\n${addition}`.trim();
    story.outlineFingerprint = state.story.id === story.id ? storyOutlineFingerprint() : story.outlineFingerprint || "";
    story.outlineStale = false;
    story.updatedAt = Date.now();
    persistStoryObject(story);
    if (state.story.id === story.id) renderOutlineStatus();
  }
  
  function queueStoryOutlineUpdate(record, options = {}) {
    const storyId = record.storyId || state.story.id;
    const story = findStoryById(storyId) || state.story;
    story.outlineStale = true;
    persistStoryObject(story);
    if (state.story.id === story.id) renderOutlineStatus();
    const run = (state.outlineUpdateQueue || Promise.resolve()).then(() => updateStoryOutlineAfterChapter(record, options));
    const queued = run.catch((error) => {
      const failedStory = findStoryById(storyId);
      if (!failedStory) return;
      failedStory.outlineStale = true;
      persistStoryObject(failedStory);
      if (state.story.id === failedStory.id) renderOutlineStatus();
      toast(`新章节已保存，但大纲增量更新失败：${error.message}`, "warning", 6200);
    }).finally(() => {
      if (state.outlineUpdateQueue === queued) state.outlineUpdateQueue = null;
    });
    state.outlineUpdateQueue = queued;
    return queued;
  }
  function buildChapterContext(excludeId = "") {
    let remaining = 50000;
    const parts = [];
    for (const chapter of state.chapters.slice(-4)) {
      if (chapter.id === excludeId) continue;
      if (remaining <= 0) break;
      const body = String(chapter.content || "").trim().slice(0, Math.min(remaining, 18000));
      if (!body) continue;
      parts.push(`【第 ${chapter.number} 章】\n${body}`);
      remaining -= body.length;
    }
    return parts.join("\n\n");
  }
  
  function buildChapterRequest(mode, options = {}) {
    const current = getActiveChapter();
    if (mode === "rewrite" && !current) throw new Error("还没有可重写的章节。");
    const instruction = mode === "rewrite" ? String(options.instruction || "").trim() : $("#writerPrompt").value.trim();
    if (mode === "next" && !state.chapters.length && !instruction) throw new Error("先写下第一章要求，滴嘟才知道故事从哪里开始。");
    const lastNumber = state.chapters[state.chapters.length - 1]?.number || 0;
    const nextNumber = mode === "rewrite" ? current.number : lastNumber + 1;
    const backendInstructions = String(state.story.instructions || "").trim();
    const context = buildChapterContext(mode === "rewrite" ? current.id : "");
    const refs = referenceTextForPrompt();
    const task = mode === "rewrite" ? `重写第 ${nextNumber} 章` : `生成第 ${nextNumber} 章`;
    const taskContent = mode === "rewrite"
      ? `\n【本章原稿】\n${String(current.content || "").trim().slice(0, 40000)}\n\n【重写要求】\n${instruction || "保留核心剧情和人物关系，重写本章，使节奏、细节、对白和画面感更好。"}`
      : `\n【本章要求】\n${instruction || "自然承接前文，推进下一章剧情，并在结尾留下让人想继续看的钩子。"}`;
    const userText = `【作品名】${$("#manuscriptTitle").value.trim() || "未命名故事"}\n【任务】${task}\n\n【后台写作要求｜最高优先级】\n${backendInstructions || "没有额外后台要求。"}\n\n【后台关键大纲｜一致性依据】\n${state.story.outline || "（尚未建立，请以最近章节原文为准。）"}\n\n【前文参考】\n${context || "（这是故事开头，暂无前文。）"}\n${taskContent}\n${refs ? `\n【参考资料】\n${refs}` : ""}\n\n【输出要求】只输出本章正文。不要输出“第 N 章”标题，不要解释创作过程，不要写作者总结或 Markdown 代码块。`;
    const userContent = state.writerImages.length ? [{ type: "text", text: userText }, ...state.writerImages.map((image) => ({ type: "image_url", image_url: { url: image.dataUrl } }))] : userText;
    return {
      mode, number: nextNumber, current, instruction,
      messages: [
        { role: "system", content: "你是滴嘟创作屋的中文小说作者。你负责直接完成整章正文，而不是提供建议或大纲。严格遵守后台写作要求、前文事实、人物关系和本章要求，保持叙事连贯。只输出简体中文小说正文。" },
        { role: "user", content: userContent }
      ]
    };
  }
  
  function setChapterBusy(busy, mode = "next") {
    state.writerBusy = busy;
    state.writerMode = mode;
    const nextButton = $("#writerSendButton");
    const rewriteButton = $("#rewriteChapterButton");
    for (const button of [nextButton, rewriteButton]) {
      if (!button) continue;
      if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
    }
    if (!busy) {
      for (const button of [nextButton, rewriteButton]) {
        if (!button) continue;
        button.disabled = false;
        if (button.dataset.originalHtml) { button.innerHTML = button.dataset.originalHtml; delete button.dataset.originalHtml; }
      }
      return;
    }
    if (nextButton) {
      nextButton.disabled = mode !== "next";
      nextButton.innerHTML = mode === "next" ? `<span>停一下</span>${icon("icon-close")}` : nextButton.dataset.originalHtml;
    }
    if (rewriteButton) {
      rewriteButton.disabled = mode !== "rewrite";
      rewriteButton.innerHTML = mode === "rewrite" ? `${icon("icon-close")}停一下` : rewriteButton.dataset.originalHtml;
    }
  }
  
  async function runChapterGeneration(mode = "next", options = {}) {
    if (!$("#chapterEditor").hidden) { toast("请先保存或取消当前章节编辑。", "warning"); return; }

    if (state.writerBusy) {
      if (state.writerMode === mode) state.writerAbort?.abort();
      return;
    }
    if (!hasApiBase() || !state.settings.textModel) {
      toast("先配置 API 和文本模型，再让滴嘟写章。", "warning", 4500);
      openSettings();
      return;
    }
    let request = null;
    state.writerAbort = new AbortController();
    setChapterBusy(true, mode);
    let result = "";
    let finishReason = "";
    try {
      if (state.chapters.length) {
        $("#chapterLiveState").textContent = "正在同步后台大纲…";
        await ensureStoryOutline();
      }
      request = buildChapterRequest(mode, options);
      renderChapterReader({ streaming: true, mode, number: request.number, text: "", forceFollow: true });
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: state.writerAbort.signal,
        body: JSON.stringify({
          baseUrl: state.settings.baseUrl, apiKey: state.settings.apiKey, authType: state.settings.authType,
          extraHeaders: state.settings.extraHeaders, model: state.settings.textModel,
          messages: request.messages, temperature: 0.88,
          maxTokens: Math.min(16000, (Number($("#writerLength").value) || 3000) + reasoningTokenReserve(state.settings.textModel)), stream: true
        })
      });
      if (!response.ok) {
        const raw = await response.text();
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { parsed = null; }
        throw new Error(extractApiError(parsed, raw) || `HTTP ${response.status}`);
      }
      await consumeChatStream(response, (delta) => {
        result += delta;
        renderChapterReader({ streaming: true, mode, number: request.number, text: result });
      }, (meta) => {
        if (meta.reasoning && !result) $("#chapterLiveState").textContent = "模型正在思考，稍等一下…";
        if (meta.finishReason) finishReason = String(meta.finishReason).toLowerCase();
      });
      if (!result.trim()) {
        throw new Error(/length|max/.test(finishReason)
          ? "模型把输出长度用在了思考内容上，没有留下正文。请切换到长章，或换用非推理模型。"
          : "模型返回了空内容，请换一个模型或缩短参考资料后重试。");
      }
      const now = Date.now();
      const record = mode === "rewrite"
        ? { ...request.current, storyId: request.current.storyId || state.story.id, content: result.trim(), prompt: request.instruction || request.current.prompt || "重写本章", updatedAt: now }
        : { id: uid("chapter"), storyId: state.story.id, number: request.number, title: `第 ${request.number} 章`, content: result.trim(), prompt: request.instruction || "自动续写", createdAt: now, updatedAt: now };
      await chapterDbPut(record);
      state.story.activeChapterId = record.id;
      persistActiveStory();
      await loadStoryChapters({ preserveReaderScroll: true });
      queueStoryOutlineUpdate(record, { revision: mode === "rewrite" });
      const truncated = /length|max/.test(finishReason);
      if (truncated) {
        $("#writerLength").value = "4500";
        toast(`模型达到输出上限，第 ${record.number} 章可能被截断。已把本章长度调到“长章”，可以点“重写此章”补全。`, "warning", 9500);
      } else {
        if (mode === "next") $("#writerPrompt").value = "";
        toast(mode === "rewrite" ? `第 ${record.number} 章已重写并保存，后台大纲正在增量更新。` : `第 ${record.number} 章已自动生成并保存，后台大纲正在增量更新。`, "success", 4200);
      }
    } catch (error) {
      renderChapterReader({ preserveReaderScroll: true });
      if (error.name === "AbortError") toast("已经停下，本章不会保存半成品。", "warning", 4000);
      else toast(`写章失败：${error.message}`, "error", 7000);
    } finally {
      state.writerAbort = null;
      setChapterBusy(false, mode);
    }
  }
  
  function renderWriterReferences() {
    const fileList = $("#writerFileRefs");
    const imageList = $("#writerImageRefs");
    fileList.innerHTML = state.writerFiles.map((file) => `<span class="file-chip" title="${escapeHTML(file.name)}"><span>${escapeHTML(file.name)} · ${formatNumber(file.text.length)} 字</span><button type="button" data-remove-writer-file="${escapeHTML(file.id)}" aria-label="移除 ${escapeHTML(file.name)}">${icon("icon-close")}</button></span>`).join("");
    imageList.innerHTML = state.writerImages.map((image) => `<span class="image-chip" title="${escapeHTML(image.name)}"><img src="${escapeHTML(image.dataUrl)}" alt="${escapeHTML(image.name)}" /><button type="button" data-remove-writer-image="${escapeHTML(image.id)}" aria-label="移除 ${escapeHTML(image.name)}">${icon("icon-close")}</button></span>`).join("");
    $("#writerReferenceEmpty").hidden = state.writerFiles.length + state.writerImages.length > 0;
  }
  
  function persistWriterFiles() {
    const trimmed = state.writerFiles.map((file) => ({ ...file, text: file.text.slice(0, 60000) }));
    state.story.referenceFiles = trimmed;
    persistActiveStory();
  }
  
  async function extractFile(file) {
    if (!file) throw new Error("没有选择文件。");
    if (file.size > 14 * 1024 * 1024) throw new Error(`${file.name} 超过 14MB，请先拆分。`);
    const data = await fileToBase64(file);
    const result = await postJSON("/api/extract", { name: file.name, type: file.type, data });
    const text = String(result?.text || "").trim();
    if (!text) throw new Error(`${file.name} 里没有可读取的文字。`);
    return { text, meta: result };
  }
  
  async function addWriterFiles(files) {
    const incoming = Array.from(files || []);
    if (!incoming.length) return;
    const room = Math.max(0, 5 - state.writerFiles.length);
    if (!room) { toast("参考资料最多放 5 份，先移除一份吧。", "warning"); return; }
    state.writerReferenceBusy = true;
    try {
      for (const file of incoming.slice(0, room)) {
        try {
          toast(`正在读取 ${file.name}…`, "success", 1800);
          const { text } = await extractFile(file);
          state.writerFiles.push({ id: uid("file"), name: file.name, text: text.slice(0, 120000) });
        } catch (error) {
          toast(`读取 ${file.name} 失败：${error.message}`, "error", 5500);
        }
      }
      renderWriterReferences();
      persistWriterFiles();
    } finally {
      state.writerReferenceBusy = false;
    }
  }
  
  async function compressImage(file, maxDimension = 1600, quality = 0.86) {
    const sourceUrl = URL.createObjectURL(file);
    try {
      let bitmap;
      try { bitmap = await createImageBitmap(file); }
      catch {
        bitmap = await new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = () => reject(new Error("浏览器无法读取这张图片。"));
          image.src = sourceUrl;
        });
      }
      const width = bitmap.width || bitmap.naturalWidth;
      const height = bitmap.height || bitmap.naturalHeight;
      const scale = Math.min(1, maxDimension / Math.max(width, height));
      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const context = canvas.getContext("2d", { alpha: false });
      context.fillStyle = "#fffdf7";
      context.fillRect(0, 0, targetWidth, targetHeight);
      context.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
      bitmap.close?.();
      const dataUrl = canvas.toDataURL("image/jpeg", quality);
      return { dataUrl, mime: "image/jpeg", width: targetWidth, height: targetHeight };
    } finally { URL.revokeObjectURL(sourceUrl); }
  }
  
  function isSupportedImageFile(file) { return /^image\/(png|jpeg|webp)$/i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name || ""); }
  
  async function addWriterImages(files) {
    const incoming = Array.from(files || []).filter(isSupportedImageFile);
    if (!incoming.length) { toast("请选择 png、jpg 或 webp 图片。", "warning"); return; }
    const room = Math.max(0, 3 - state.writerImages.length);
    if (!room) { toast("氛围参考图最多 3 张。", "warning"); return; }
    state.writerReferenceBusy = true;
    try {
      for (const file of incoming.slice(0, room)) {
        try {
          if (file.size > 18 * 1024 * 1024) throw new Error("图片超过 18MB。");
          const compressed = await compressImage(file, 1400, 0.82);
          state.writerImages.push({ id: uid("wimg"), name: file.name, ...compressed });
        } catch (error) { toast(`处理 ${file.name} 失败：${error.message}`, "error"); }
      }
      rememberActiveWriterImages();
      renderWriterReferences();
    } finally {
      state.writerReferenceBusy = false;
    }
  }
  
  function removeWriterFile(id) {
    state.writerFiles = state.writerFiles.filter((file) => file.id !== id);
    renderWriterReferences();
    persistWriterFiles();
  }
  
  function removeWriterImage(id) {
    state.writerImages = state.writerImages.filter((image) => image.id !== id);
    rememberActiveWriterImages();
    renderWriterReferences();
  }
  
  function referenceTextForPrompt() {
    if (!state.writerFiles.length) return "";
    let remaining = 48000;
    const parts = [];
    for (const [index, file] of state.writerFiles.entries()) {
      if (remaining <= 0) break;
      const excerpt = file.text.slice(0, Math.min(remaining, 20000));
      if (!excerpt) continue;
      parts.push(`--- 参考文件 ${index + 1}：${file.name} ---\n${excerpt}`);
      remaining -= excerpt.length;
    }
    return parts.join("\n\n");
  }
  
  function collectImageFields() {
    const fields = {};
    for (const [key, id] of Object.entries(IMAGE_FIELD_IDS)) fields[key] = $(`#${id}`)?.value || "";
    fields.compositionSelections = [...state.compositionSelections];
    return fields;
  }
  
  function applyImageFields(fields = {}) {
    for (const [key, id] of Object.entries(IMAGE_FIELD_IDS)) {
      const element = $(`#${id}`);
      if (element && fields[key] !== undefined) element.value = fields[key];
    }
    state.compositionSelections = new Set(fields.compositionSelections || []);
    $$("#compositionChips .choice-chip").forEach((chip) => chip.classList.toggle("is-active", state.compositionSelections.has(chip.dataset.value)));
    updatePromptPreview();
  }
  
  function renderImageReferences(kind) {
    const host = $(`#${kind}Refs`);
    if (!host) return;
    host.innerHTML = state.imageRefs[kind].map((image) => `<span class="ref-thumb"><img src="${escapeHTML(image.dataUrl)}" alt="${escapeHTML(image.name)}" /><button type="button" data-remove-image-ref="${escapeHTML(kind)}" data-id="${escapeHTML(image.id)}" aria-label="移除 ${escapeHTML(image.name)}">${icon("icon-close")}</button></span>`).join("");
  }
  
  async function addImageReferences(kind, files) {
    const rawFiles = Array.from(files || []);
    const valid = rawFiles.filter(isSupportedImageFile);
    if (!valid.length) { toast("请选择 png、jpg 或 webp 图片。", "warning"); return; }
    const room = Math.max(0, 4 - state.imageRefs[kind].length);
    if (!room) { toast(`${IMAGE_REF_LABELS[kind]}最多 4 张，先移除一张吧。`, "warning"); return; }
    for (const file of valid.slice(0, room)) {
      try {
        if (file.size > 20 * 1024 * 1024) throw new Error("图片超过 20MB。");
        const compressed = await compressImage(file, 1800, 0.88);
        state.imageRefs[kind].push({ id: uid("ref"), name: file.name, mime: compressed.mime, dataUrl: compressed.dataUrl, width: compressed.width, height: compressed.height });
      } catch (error) { toast(`处理 ${file.name} 失败：${error.message}`, "error"); }
    }
    renderImageReferences(kind);
    updatePromptPreview();
  }
  
  function removeImageReference(kind, id) {
    if (!state.imageRefs[kind]) return;
    state.imageRefs[kind] = state.imageRefs[kind].filter((image) => image.id !== id);
    renderImageReferences(kind);
    updatePromptPreview();
  }
  
  function allImageReferences() { return ["character", "scene", "style"].flatMap((kind) => state.imageRefs[kind].map((image) => ({ ...image, kind }))); }
  
  function buildImagePrompt() {
    const fields = collectImageFields();
    const refs = allImageReferences();
    const lines = [];
    let index = 1;
    if (state.imageRefs.character.length) {
      const end = index + state.imageRefs.character.length - 1;
      lines.push(`【人物参考】图${index}${end > index ? `-${end}` : ""} 是人物参考图。请优先保持角色脸部特征、发型、服装与身份一致性。`);
      index = end + 1;
    }
    if (state.imageRefs.scene.length) {
      const end = index + state.imageRefs.scene.length - 1;
      lines.push(`【场景参考】图${index}${end > index ? `-${end}` : ""} 是场景参考图。请参考空间结构、主要陈设、天气与整体氛围。`);
      index = end + 1;
    }
    if (state.imageRefs.style.length) {
      const end = index + state.imageRefs.style.length - 1;
      lines.push(`【风格参考】图${index}${end > index ? `-${end}` : ""} 是风格参考图。请参考笔触、配色、材质与画面质感，不要照搬其中的人物或场景。`);
    }
    if (fields.character.trim()) lines.push(`【人物与外观】${fields.character.trim()}`);
    if (fields.action.trim()) lines.push(`【动作与表情】${fields.action.trim()}`);
    if (fields.scene.trim()) lines.push(`【场景】${fields.scene.trim()}`);
    const composition = [fields.composition.trim(), [...state.compositionSelections].join("，"), fields.shot, fields.angle, fields.lens].filter(Boolean).join("，");
    if (composition) lines.push(`【构图与镜头】${composition}`);
    if (fields.lighting) lines.push(`【光线】${fields.lighting}`);
    if (fields.style) lines.push(`【画风】${fields.style}`);
    if (fields.extra.trim()) lines.push(`【补充说明】${fields.extra.trim()}`);
    lines.push("【画面要求】生成一张完整、独立、构图清晰的插画。不要把多张参考图拼贴成一张；主体边缘自然，透视统一，细节干净，人物比例与手部结构正确。画面中不要出现水印、签名、边框或无关文字。");
    if (fields.negative.trim()) lines.push(`【避免出现】${fields.negative.trim()}`);
    const hasContent = Boolean(refs.length || fields.character.trim() || fields.scene.trim() || fields.action.trim() || fields.composition.trim() || fields.extra.trim() || fields.style);
    return { prompt: lines.join("\n"), fields, refs, hasContent };
  }
  
  function updatePromptPreview() {
    const preview = $("#finalImagePrompt");
    if (!preview) return;
    const built = buildImagePrompt();
    preview.textContent = built.prompt || "填写画面信息后，这里会实时显示拼好的提示词。";
    updateGenerateHint(built);
  }
  
  function updateGenerateHint(built = null) {
    const hint = $("#generateHint");
    if (!hint) return;
    const refs = built?.refs || allImageReferences();
    const size = $("#imageSize")?.value || "1024x1024";
    if (!state.settings.imageModel) hint.textContent = "先在 API 小屋设置生图模型";
    else if (refs.length) hint.textContent = `${refs.length} 张参考图 · ${size}`;
    else hint.textContent = `纯文字生图 · ${size}`;
  }
  
  function setImageBusy(busy) {
    state.imageBusy = busy;
    const button = $("#generateImageButton");
    if (!button) return;
    if (busy) {
      button.dataset.originalHtml = button.innerHTML;
      button.classList.add("is-loading");
      button.disabled = false;
      button.innerHTML = `<span class="generate-ink">${icon("icon-refresh")}</span><span><b>正在画</b><small>再点一下可以停下</small></span>`;
    } else {
      button.classList.remove("is-loading");
      button.disabled = false;
      if (button.dataset.originalHtml) { button.innerHTML = button.dataset.originalHtml; delete button.dataset.originalHtml; }
    }
  }
  
  function setImagePreviewState(name) {
    $("#imageEmpty").hidden = name !== "empty";
    $("#imageLoading").hidden = name !== "loading";
    $("#imageError").hidden = name !== "error";
    $("#imageResults").hidden = name !== "results";
  }
  
  function startImageLoading() {
    const messages = [
      ["正在铺底色…", "正在整理人物、场景和风格参考。"],
      ["正在对齐人物…", "让参考图里的脸和衣服保持一致。"],
      ["正在摆好构图…", "把动作、镜头和画面重心放到该在的位置。"],
      ["正在补光影…", "最后加一点空气、颜色和情绪。"],
      ["正在收细节…", "模型还在画，复杂画面需要多等一会儿。"]
    ];
    let index = 0;
    clearInterval(state.loadingTimer);
    const apply = () => {
      $("#imageLoadingTitle").textContent = messages[index][0];
      $("#imageLoadingNote").textContent = messages[index][1];
      index = Math.min(index + 1, messages.length - 1);
    };
    apply();
    state.loadingTimer = window.setInterval(apply, 5200);
    setImagePreviewState("loading");
  }
  
  function showImageError(message) {
    clearInterval(state.loadingTimer);
    $("#imageErrorMessage").textContent = message;
    setImagePreviewState("error");
  }
  
  async function imageResultToDataUrl(item) {
    if (item.dataUrl) return item.dataUrl;
    if (item.b64_json || item.b64) {
      const mime = item.mime || "image/png";
      return `data:${mime};base64,${item.b64_json || item.b64}`;
    }
    if (item.url) {
      try {
        const response = await fetch("/api/image-proxy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: item.url }) });
        if (response.ok) {
          const blob = await response.blob();
          return await blobToDataUrl(blob);
        }
      } catch (error) { console.warn("Image URL proxy failed", error); }
      return item.url;
    }
    return "";
  }
  
  async function generateImage(forcedRequest = null) {
    if (state.imageBusy) { state.imageAbort?.abort(); return; }
    if (!hasApiBase() || !state.settings.imageModel) {
      toast("先配置 API 和生图模型，再开始画。", "warning", 4500);
      openSettings();
      return;
    }
    const built = buildImagePrompt();
    if (!built.hasContent) { toast("先告诉滴嘟画面里有什么，或上传一张参考图。", "warning"); return; }
    const request = forcedRequest || {
      baseUrl: state.settings.baseUrl, apiKey: state.settings.apiKey, authType: state.settings.authType,
      extraHeaders: state.settings.extraHeaders, model: state.settings.imageModel,
      prompt: built.prompt, size: $("#imageSize").value, n: Number($("#imageCount").value) || 1,
      mode: state.settings.imageMode,
      references: built.refs.map((image) => ({ name: image.name, mime: image.mime, data: image.dataUrl.split(",")[1] || "", kind: image.kind })),
      fields: built.fields
    };
    state.lastImageRequest = request;
    state.imageAbort = new AbortController();
    setImageBusy(true);
    startImageLoading();
    $("#resultMeta").textContent = "正在等模型回应";
    try {
      const response = await fetch("/api/images", { method: "POST", headers: { "Content-Type": "application/json" }, signal: state.imageAbort.signal, body: JSON.stringify(request) });
      const raw = await response.text();
      let data = null;
      try { data = JSON.parse(raw); } catch { data = null; }
      if (!response.ok || data?.error) throw new Error(extractApiError(data, raw) || `HTTP ${response.status}`);
      const images = Array.isArray(data?.images) ? data.images : [];
      if (!images.length) throw new Error("接口返回成功，但没有找到图片数据。");
      const prepared = [];
      for (const [index, image] of images.entries()) {
        const dataUrl = await imageResultToDataUrl(image);
        if (!dataUrl) continue;
        prepared.push({ id: uid("image"), dataUrl, revisedPrompt: image.revised_prompt || image.revisedPrompt || "", index, prompt: request.prompt });
      }
      if (!prepared.length) throw new Error("图片数据无法读取，可能是上游返回了不支持的格式。");
      clearInterval(state.loadingTimer);
      state.imageResults = prepared;
      renderImageResults(prepared);
      setImagePreviewState("results");
      $("#resultMeta").textContent = `${prepared.length} 张 · ${data.mode === "edits" ? "参考图编辑" : "文字生图"} · ${formatDate(Date.now())}`;
      for (const item of prepared) saveCreationRecord(item, request).catch((error) => console.warn("Gallery save failed", error));
      toast(`画好啦，${prepared.length} 张作品已收进作品架。`, "success");
      if (window.innerWidth <= 1160) $("#imageResults").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (error) {
      clearInterval(state.loadingTimer);
      if (error.name === "AbortError") showImageError("已经停下这次生成。可以调整参数后再点一次。");
      else {
        showImageError(error.message || "未知错误。");
        toast(`生图失败：${error.message}`, "error", 6800);
      }
    } finally {
      state.imageAbort = null;
      setImageBusy(false);
    }
  }
  
  function renderImageResults(results) {
    const host = $("#imageResults");
    host.classList.toggle("multi", results.length > 1);
    host.innerHTML = results.map((item, index) => `<article class="result-card" data-result-index="${index}"><img src="${escapeHTML(item.dataUrl)}" alt="生成结果 ${index + 1}" /><span class="result-caption">${escapeHTML(item.revisedPrompt || "点开可以看得更大")}</span><div class="result-overlay"><div class="result-actions"><button type="button" data-image-action="preview" data-index="${index}" title="预览" aria-label="预览">${icon("icon-expand")}</button><button type="button" data-image-action="download" data-index="${index}" title="下载" aria-label="下载">${icon("icon-download")}</button><button type="button" data-image-action="copy-prompt" data-index="${index}" title="复制提示词" aria-label="复制提示词">${icon("icon-copy")}</button></div><div class="result-ref-actions"><button type="button" data-image-action="ref-character" data-index="${index}">设为人物参考</button><button type="button" data-image-action="ref-scene" data-index="${index}">设为场景参考</button></div></div></article>`).join("");
  }
  let gallerySaveTimer = null;
  let galleryClearTimer = null;
  function openCreationDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("duduStudioDB", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("creations")) db.createObjectStore("creations", { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("作品库无法打开。"));
    });
  }
  
  async function dbPut(record) {
    const db = await openCreationDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("creations", "readwrite");
      tx.objectStore("creations").put(record);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }
  
  async function dbGetAll() {
    const db = await openCreationDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("creations", "readonly");
      const request = tx.objectStore("creations").getAll();
      request.onsuccess = () => { db.close(); resolve(request.result || []); };
      request.onerror = () => { db.close(); reject(request.error); };
    });
  }
  
  async function dbDelete(id) {
    const db = await openCreationDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("creations", "readwrite");
      tx.objectStore("creations").delete(id);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }
  
  async function dbClear() {
    const db = await openCreationDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("creations", "readwrite");
      tx.objectStore("creations").clear();
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }
  let chapterDbPromise = null;
  function openChapterDB() {
    if (chapterDbPromise) return chapterDbPromise;
    chapterDbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open("duduStudioChapters", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("chapters")) db.createObjectStore("chapters", { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { chapterDbPromise = null; reject(request.error || new Error("章节库无法打开。")); };
    });
    return chapterDbPromise;
  }
  
  async function chapterDbPut(record) {
    const db = await openChapterDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("chapters", "readwrite");
      tx.objectStore("chapters").put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  
  async function chapterDbGetAll() {
    const db = await openChapterDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("chapters", "readonly");
      const request = tx.objectStore("chapters").getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  }
  
  async function chapterDbDelete(id) {
    const db = await openChapterDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("chapters", "readwrite");
      tx.objectStore("chapters").delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  
  async function chapterDbClear() {
    const db = await openChapterDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("chapters", "readwrite");
      tx.objectStore("chapters").clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  
  async function saveCreationRecord(item, request) {
    let blob;
    if (item.dataUrl.startsWith("data:")) blob = dataUrlToBlob(item.dataUrl);
    else {
      const response = await fetch("/api/image-proxy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: item.dataUrl }) });
      if (!response.ok) throw new Error("作品图片无法下载到本地作品架。");
      blob = await response.blob();
    }
    const taskTitle = String(request.fields?.character || request.fields?.scene || request.prompt || "未命名画面").replace(/\n/g, " ").slice(0, 36);
    const record = {
      id: item.id, blob, title: taskTitle || "未命名画面", prompt: request.prompt,
      revisedPrompt: item.revisedPrompt || "", fields: request.fields || {},
      request: { model: request.model, size: request.size, count: request.n, mode: request.mode },
      createdAt: Date.now()
    };
    await dbPut(record);
    clearTimeout(gallerySaveTimer);
    gallerySaveTimer = window.setTimeout(loadGallery, 180);
  }
  
  async function loadGallery() {
    try {
      const records = await dbGetAll();
      for (const item of state.gallery) if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
      state.gallery = records.sort((a, b) => b.createdAt - a.createdAt).map((record) => ({ ...record, objectUrl: URL.createObjectURL(record.blob) }));
      renderGallery();
    } catch (error) {
      console.error(error);
      if ($("#galleryBody")) $("#galleryBody").innerHTML = `<div class="gallery-empty"><h3>作品库暂时打不开</h3><p>${escapeHTML(error.message)}</p></div>`;
    }
  }
  
  function switchGalleryTab(tab) {
    state.galleryTab = tab;
    $$("[data-gallery-tab]").forEach((button) => {
      const active = button.dataset.galleryTab === tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    });
    renderGallery();
  }
  
  function renderGallery() {
    if ($("#galleryCount")) $("#galleryCount").textContent = String(state.gallery.length);
    if ($("#clearGalleryButton")) $("#clearGalleryButton").disabled = !state.gallery.length;
    const body = $("#galleryBody");
    const empty = $("#galleryEmpty");
    if (!body) return;
    if (state.galleryTab === "manuscripts") {
      empty.hidden = true;
      const title = escapeHTML(state.story.title || "未命名故事");
      const latest = state.chapters[state.chapters.length - 1];
      const bodyText = String(latest?.content || "").trim();
      const totalChars = state.chapters.reduce((sum, chapter) => sum + String(chapter.content || "").replace(/\s/g, "").length, 0);
      const preview = escapeHTML(bodyText.slice(0, 420) || "还没有生成章节。回到 AI 写作台，给滴嘟一个本章要求吧。").replace(/\n/g, "<br>");
      body.innerHTML = `<article class="manuscript-card"><div class="manuscript-cover"><small>DUDU STUDIO · AI SERIAL NOVEL</small><b>${title}</b></div><div class="manuscript-preview"><h3>${title}</h3><p>${preview}</p><div class="manuscript-meta"><span>${state.chapters.length} 章</span><span>${formatNumber(totalChars)} 字</span><span>${latest ? `最新：第 ${latest.number} 章` : "等待第一章"}</span><span>${latest ? `更新于 ${formatDate(latest.updatedAt)}` : ""}</span></div><button type="button" class="soft-button" data-gallery-action="open-manuscript">${icon("icon-write")}回到 AI 写作台</button></div></article>`;
      return;
    }
    if (!state.gallery.length) { body.innerHTML = ""; empty.hidden = false; return; }
    empty.hidden = true;
    body.innerHTML = `<div class="gallery-grid">${state.gallery.map((item) => `<article class="gallery-card" data-gallery-id="${escapeHTML(item.id)}"><button class="gallery-image-button" type="button" data-gallery-action="preview" data-id="${escapeHTML(item.id)}" aria-label="预览 ${escapeHTML(item.title)}"><img src="${escapeHTML(item.objectUrl)}" alt="${escapeHTML(item.title)}" /></button><div class="gallery-card-info"><div><b>${escapeHTML(item.title)}</b><small>${formatDate(item.createdAt)} · ${escapeHTML(item.request?.model || "生图模型")}</small></div><div class="gallery-actions"><button type="button" data-gallery-action="reuse" data-id="${escapeHTML(item.id)}" title="重新载入参数" aria-label="重新载入参数">${icon("icon-edit")}</button><button type="button" data-gallery-action="download" data-id="${escapeHTML(item.id)}" title="下载" aria-label="下载">${icon("icon-download")}</button><button type="button" data-gallery-action="delete" data-id="${escapeHTML(item.id)}" title="删除" aria-label="删除">${icon("icon-trash")}</button></div></div></article>`).join("")}</div>`;
  }
  
  function findGalleryItem(id) { return state.gallery.find((item) => item.id === id); }
  
  function openLightbox(url, title = "作品预览", filename = "dudu-artwork.png") {
    state.lightbox = { url, filename };
    $("#lightboxTitle").textContent = title;
    $("#lightboxImage").src = url;
    $("#lightboxDialog").showModal();
  }
  
  function downloadCurrentLightbox() {
    if (!state.lightbox?.url) return;
    const link = document.createElement("a");
    link.href = state.lightbox.url;
    link.download = state.lightbox.filename;
    link.target = "_blank";
    link.click();
  }
  
  function reuseGalleryItem(id) {
    const item = findGalleryItem(id);
    if (!item) return;
    applyImageFields(item.fields || {});
    setView("image");
    toast("参数已经载入绘图工作台；参考图需要重新选择。", "success", 4800);
  }
  
  async function clearGallery() {
    const button = $("#clearGalleryButton");
    if (!state.gallery.length) return;
    if (!state.galleryClearArmed) {
      state.galleryClearArmed = true;
      button.innerHTML = `${icon("icon-trash")}再点一次确认`;
      clearTimeout(galleryClearTimer);
      galleryClearTimer = window.setTimeout(() => {
        state.galleryClearArmed = false;
        if (button) button.innerHTML = `${icon("icon-trash")}清空作品架`;
      }, 3200);
      return;
    }
    clearTimeout(galleryClearTimer);
    state.galleryClearArmed = false;
    try {
      await dbClear();
      await loadGallery();
      button.innerHTML = `${icon("icon-trash")}清空作品架`;
      toast("作品架已经清空。", "success");
    } catch (error) { toast(`清空失败：${error.message}`, "error"); }
  }
  
  async function deleteGalleryItem(id) {
    const item = findGalleryItem(id);
    if (!item) return;
    if (!window.confirm(`从作品架删除「${item.title}」？`)) return;
    try { await dbDelete(id); await loadGallery(); toast("已经从作品架删除。", "success"); }
    catch (error) { toast(`删除失败：${error.message}`, "error"); }
  }
  
  function setView(view, updateHash = true) {
    if (!VIEW_META[view]) view = "writer";
    state.activeView = view;
    $$("[data-view-panel]").forEach((panel) => {
      const active = panel.dataset.viewPanel === view;
      panel.hidden = !active;
      panel.classList.toggle("is-active", active);
    });
    $$("[data-view]").forEach((button) => button.classList.toggle("is-active", button.dataset.view === view));
    const meta = VIEW_META[view];
    $("#viewTitle").textContent = meta.title;
    $("#viewSubtitle").textContent = meta.subtitle;
    $("#topbarIcon").innerHTML = icon(meta.icon);
    $("#topbarIcon").className = `topbar-icon tone-${meta.tone}`;
    if (view === "image") updatePromptPreview();
    if (view === "gallery") renderGallery();
    $(".view-host")?.scrollTo({ top: 0, behavior: "smooth" });
    if (updateHash && location.hash !== `#${view}`) history.replaceState(null, "", `#${view}`);
  }
  
  function mimeFromDataUrl(dataUrl) {
    return String(dataUrl).match(/^data:([^;,]+)/)?.[1] || "image/jpeg";
  }
  
  async function addResultAsReference(kind, item) {
    if (state.imageRefs[kind].length >= 4) { toast(`${IMAGE_REF_LABELS[kind]}最多 4 张。`, "warning"); return; }
    const dataUrl = await imageResultToDataUrl(item);
    if (!dataUrl) { toast("这张图片暂时无法读取。", "error"); return; }
    state.imageRefs[kind].push({ id: uid("ref"), name: `生成图-${Date.now()}.png`, dataUrl, mime: mimeFromDataUrl(dataUrl) });
    renderImageReferences(kind);
    updatePromptPreview();
    toast(`已经设为${IMAGE_REF_LABELS[kind]}。`, "success");
  }
  
  async function handleImageResultAction(action, index) {
    const item = state.imageResults?.[index];
    if (!item) return;
    if (action === "preview") openLightbox(item.dataUrl, "生成结果", `dudu-artwork-${index + 1}.png`);
    if (action === "download") {
      const link = document.createElement("a");
      link.href = item.dataUrl;
      link.download = `dudu-artwork-${index + 1}.png`;
      link.click();
    }
    if (action === "copy-prompt" && await copyText(item.prompt || "")) toast("提示词已经复制。", "success");
    if (action === "ref-character") await addResultAsReference("character", item);
    if (action === "ref-scene") await addResultAsReference("scene", item);
  }
  
  function bindSettingsEvents() {
    for (const selector of ["#topApiButton", "#sidebarApiButton", "#mobileSettingsButton"]) $(selector)?.addEventListener("click", openSettings);
    $("#closeSettingsButton").addEventListener("click", closeSettings);
    $("#clearSettingsButton").addEventListener("click", clearApiSettings);
    $("#cancelSettingsButton").addEventListener("click", closeSettings);
    $("#saveSettingsButton").addEventListener("click", saveSettingsFromForm);
    $("#fetchModelsButton").addEventListener("click", fetchModels);
    $("#testApiButton").addEventListener("click", testApiConnection);
    $("#apiBaseUrl").addEventListener("input", updateEndpointPreview);
    $("#modelSearch").addEventListener("input", () => renderModelBrowser());
    $("#modelBrowserList").addEventListener("click", (event) => {
      const button = event.target.closest("[data-model-target]");
      if (button) chooseModel(button.dataset.modelTarget, button.dataset.modelValue);
    });
    $("#textModel").addEventListener("input", syncModelSelection);
    $("#imageModel").addEventListener("input", syncModelSelection);
    $("#toggleApiKeyButton").addEventListener("click", () => {
      const input = $("#apiKey");
      const reveal = input.type === "password";
      input.type = reveal ? "text" : "password";
      $("#toggleApiKeyButton").innerHTML = icon(reveal ? "icon-eye-off" : "icon-eye");
      $("#toggleApiKeyButton").setAttribute("aria-label", reveal ? "隐藏 API Key" : "显示 API Key");
    });
    $("#settingsDialog").addEventListener("click", (event) => { if (event.target === $("#settingsDialog")) closeSettings(); });
    $("#lightboxDialog").addEventListener("click", (event) => { if (event.target === $("#lightboxDialog")) $("#lightboxDialog").close(); });
  }
  
  function bindStoryEvents() {
    $("#manuscriptTitle").addEventListener("input", () => {
      state.story.title = $("#manuscriptTitle").value.trim() || "未命名故事";
      scheduleStorySave();
    });
    $("#editChapterButton").addEventListener("click", startChapterEdit);
    $("#deleteChapterButton").addEventListener("click", deleteActiveChapter);
    $("#cancelChapterEditButton").addEventListener("click", cancelChapterEdit);
    $("#saveChapterEditButton").addEventListener("click", saveChapterEdit);
    $("#outlineStatus").addEventListener("click", openStoryOutlineDialog);
    $("#openStoryLibraryButton").addEventListener("click", openStoryLibraryDialog);
    $("#newStoryButton").addEventListener("click", newStory);
    $("#exportStoryButton").addEventListener("click", exportAllChapters);
    $("#exportWordButton").addEventListener("click", exportAllChaptersToWord);
    for (const selector of ["#openInstructionButton", "#consoleInstructionButton", "#openInstructionInlineButton"]) $(selector)?.addEventListener("click", openStoryInstructionDialog);
    $("#closeStoryInstructionButton").addEventListener("click", closeStoryInstructionDialog);
    $("#cancelStoryInstructionButton").addEventListener("click", closeStoryInstructionDialog);
    $("#saveStoryInstructionButton").addEventListener("click", saveStoryInstructions);
    $("#storyInstructionDialog").addEventListener("click", (event) => { if (event.target === $("#storyInstructionDialog")) closeStoryInstructionDialog(); });
    $("#closeRewriteRequestButton").addEventListener("click", closeRewriteRequestDialog);
    $("#cancelRewriteRequestButton").addEventListener("click", closeRewriteRequestDialog);
    $("#confirmRewriteButton").addEventListener("click", confirmRewriteRequest);
    $("#rewriteInstructions").addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); confirmRewriteRequest(); }
    });
    $("#rewriteRequestDialog").addEventListener("click", (event) => { if (event.target === $("#rewriteRequestDialog")) closeRewriteRequestDialog(); });
    $("#closeStoryOutlineButton").addEventListener("click", closeStoryOutlineDialog);
    $("#cancelStoryOutlineButton").addEventListener("click", closeStoryOutlineDialog);
    $("#saveStoryOutlineButton").addEventListener("click", saveStoryOutlineEdits);
    $("#rebuildOutlineButton").addEventListener("click", rebuildOutlineManually);
    $("#closeStoryLibraryButton").addEventListener("click", closeStoryLibraryDialog);
    $("#cancelStoryLibraryButton").addEventListener("click", closeStoryLibraryDialog);
    const storyLibraryDialog = $("#storyLibraryDialog");
    storyLibraryDialog.addEventListener("pointerdown", (event) => {
      storyLibraryDialog.dataset.backdropPressed = String(event.target === storyLibraryDialog);
    });
    storyLibraryDialog.addEventListener("click", (event) => {
      if (event.target === storyLibraryDialog && storyLibraryDialog.dataset.backdropPressed === "true") closeStoryLibraryDialog();
      storyLibraryDialog.dataset.backdropPressed = "false";
    });
    $("#newStoryFromLibraryButton").addEventListener("click", async () => { await newStory(); closeStoryLibraryDialog(); });
    $("#storyLibraryList").addEventListener("click", (event) => {
      const deleteButton = event.target.closest("[data-delete-story-id]");
      if (deleteButton) {
        event.stopPropagation();
        deleteStory(deleteButton.dataset.deleteStoryId);
        return;
      }
      const button = event.target.closest("[data-story-id]");
      if (button) switchStory(button.dataset.storyId);
    });
    $("#storyOutlineEditor").addEventListener("input", updateOutlineDialogMeta);
    const outlineDialog = $("#storyOutlineDialog");
    outlineDialog.addEventListener("pointerdown", (event) => {
      outlineDialog.dataset.backdropPressed = String(event.target === outlineDialog);
    });
    outlineDialog.addEventListener("click", (event) => {
      if (event.target === outlineDialog && outlineDialog.dataset.backdropPressed === "true") closeStoryOutlineDialog();
      outlineDialog.dataset.backdropPressed = "false";
    });
    outlineDialog.addEventListener("cancel", (event) => {
      const dirty = $("#storyOutlineEditor").value.trim() !== String(state.story.outline || "").trim();
      if (dirty) {
        event.preventDefault();
        toast("大纲还有未保存修改。请点“保存大纲”或“取消”后再关闭。", "warning", 5200);
      }
    });
    $("#chapterReader").addEventListener("scroll", () => {
      const reader = $("#chapterReader");
      const nearBottom = reader.scrollHeight - reader.scrollTop - reader.clientHeight < 80;
      reader.dataset.follow = nearBottom ? "true" : "false";
    });
    $("#chapterList").addEventListener("click", (event) => {
      const button = event.target.closest("[data-chapter-id]");
      if (button) selectChapter(button.dataset.chapterId);
    });
    document.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveStoryConfig(true);
      }
    });
  }
  
  function bindWriterEvents() {
    $("#addWriterFileButton").addEventListener("click", () => $("#writerFileInput").click());
    $("#addWriterImageButton").addEventListener("click", () => $("#writerImageInput").click());
    $("#writerFileInput").addEventListener("change", async (event) => {
      const files = Array.from(event.target.files || []);
      event.target.value = "";
      await addWriterFiles(files);
    });
    $("#writerImageInput").addEventListener("change", async (event) => {
      const files = Array.from(event.target.files || []);
      event.target.value = "";
      await addWriterImages(files);
    });
    $("#writerSendButton").addEventListener("click", () => runChapterGeneration("next"));
    $("#rewriteChapterButton").addEventListener("click", openRewriteRequestDialog);
    $("#writerPrompt").addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); runChapterGeneration("next"); }
    });
    $("#writerFileRefs").addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove-writer-file]");
      if (button) removeWriterFile(button.dataset.removeWriterFile);
    });
    $("#writerImageRefs").addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove-writer-image]");
      if (button) removeWriterImage(button.dataset.removeWriterImage);
    });
  }
  function bindImageEvents() {
    const inputs = { character: $("#characterImageInput"), scene: $("#sceneImageInput"), style: $("#styleImageInput") };
    $$(".reference-drop").forEach((drop) => {
      const kind = drop.dataset.refKind;
      drop.addEventListener("click", (event) => {
        if (event.target.closest("[data-remove-image-ref]")) return;
        inputs[kind]?.click();
      });
      drop.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); inputs[kind]?.click(); }
      });
      drop.addEventListener("dragover", (event) => { event.preventDefault(); drop.classList.add("is-dragging"); });
      drop.addEventListener("dragleave", () => drop.classList.remove("is-dragging"));
      drop.addEventListener("drop", async (event) => {
        event.preventDefault();
        drop.classList.remove("is-dragging");
        await addImageReferences(kind, event.dataTransfer.files);
      });
    });
    for (const [kind, input] of Object.entries(inputs)) {
      input.addEventListener("change", async (event) => {
        const files = Array.from(event.target.files || []);
        event.target.value = "";
        await addImageReferences(kind, files);
      });
    }
    document.addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove-image-ref]");
      if (button) removeImageReference(button.dataset.removeImageRef, button.dataset.id);
    });
    $("#compositionChips").addEventListener("click", (event) => {
      const chip = event.target.closest(".choice-chip");
      if (!chip) return;
      const value = chip.dataset.value;
      if (state.compositionSelections.has(value)) state.compositionSelections.delete(value);
      else state.compositionSelections.add(value);
      chip.classList.toggle("is-active", state.compositionSelections.has(value));
      updatePromptPreview();
    });
    $("#imageForm").addEventListener("input", updatePromptPreview);
    $("#imageForm").addEventListener("change", updatePromptPreview);
    $("#generateImageButton").addEventListener("click", () => generateImage());
    $("#retryImageButton").addEventListener("click", () => generateImage(state.lastImageRequest));
    $("#copyImagePromptButton").addEventListener("click", async () => {
      if (await copyText(buildImagePrompt().prompt)) toast("最终提示词已经复制。", "success");
    });
    $("#imageResults").addEventListener("click", (event) => {
      const button = event.target.closest("[data-image-action]");
      if (!button) return;
      handleImageResultAction(button.dataset.imageAction, Number(button.dataset.index));
    });
  }
  
  function bindGalleryEvents() {
    $$("[data-gallery-tab]").forEach((button) => button.addEventListener("click", () => switchGalleryTab(button.dataset.galleryTab)));
    $("#clearGalleryButton").addEventListener("click", clearGallery);
    $("#refreshGalleryButton").addEventListener("click", async () => { await loadGallery(); toast("作品架已经刷新。", "success"); });
    $("#galleryBody").addEventListener("click", async (event) => {
      const button = event.target.closest("[data-gallery-action]");
      if (!button) return;
      const action = button.dataset.galleryAction;
      const id = button.dataset.id;
      if (action === "open-manuscript") { setView("writer"); return; }
      const item = findGalleryItem(id);
      if (!item) return;
      if (action === "preview") openLightbox(item.objectUrl, item.title, sanitizeFilename(item.title, "png"));
      if (action === "download") {
        const link = document.createElement("a");
        link.href = item.objectUrl;
        link.download = sanitizeFilename(item.title, "png");
        link.click();
      }
      if (action === "reuse") await reuseGalleryItem(id);
      if (action === "delete") await deleteGalleryItem(id);
    });
    $("#closeLightboxButton").addEventListener("click", () => $("#lightboxDialog").close());
    $("#downloadLightboxButton").addEventListener("click", downloadCurrentLightbox);
  }
  
  function bindNavigationEvents() {
    document.addEventListener("click", (event) => {
      const button = event.target.closest("[data-view]");
      if (button) setView(button.dataset.view);
    });
    window.addEventListener("hashchange", () => setView(location.hash.slice(1) || "writer", false));
    $("#mascotButton").addEventListener("click", () => {
      state.tipIndex = (state.tipIndex + 1) % MASCOT_TIPS.length;
      $("#mascotTip").textContent = MASCOT_TIPS[state.tipIndex];
    });
  }
  
  async function init() {
    initializeStoryLibrary();
    state.writerFiles = Array.isArray(state.writerFiles) ? state.writerFiles.filter((file) => file && file.id && file.text).slice(0, 5) : [];
    state.story.referenceFiles = state.writerFiles.map((file) => ({ ...file }));
    state.manuscript.title = state.manuscript.title || "未命名故事";
    state.manuscript.body = state.manuscript.body || "";
    state.manuscript.updatedAt = state.manuscript.updatedAt || Date.now();
    state.story.title = state.story.title || state.manuscript.title || "未命名故事";
    state.story.instructions = state.story.instructions || "";
    loadWriterImagesForActiveStory();
    fillSettingsForm();
    populateModelDatalists(state.models);
    renderModelBrowser("");
    bindSettingsEvents();
    bindStoryEvents();
    bindWriterEvents();
    bindImageEvents();
    bindGalleryEvents();
    bindNavigationEvents();
    updateApiIndicators();
    updatePromptPreview();
    renderInstructionSummary();
    await loadStoryChapters();
    const initialView = location.hash.slice(1);
    setView(VIEW_META[initialView] ? initialView : "writer", false);
    loadGallery();
    window.addEventListener("beforeunload", () => saveStoryConfig());
  }
  init().catch((error) => {
    console.error(error);
    toast(`创作屋初始化失败：${error.message}`, "error", 7000);
  });
})();















