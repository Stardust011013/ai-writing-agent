const state = {
  literature: [],
  outputs: [],
  customHistory: [],
  pending: [],
  models: {},
  mineru: null,
  conversionJob: null,
  conversionPollTimer: null,
  expandedDocuments: new Set(),
  previewSelection: null,
  nextCustomHistoryName: "未命名自行输入文献 1",
  systemPromptTokens: 0,
  selected: new Set(JSON.parse(localStorage.getItem("mohai-selected") || "[]")),
};

const els = {
  literatureList: document.querySelector("#literature-list"),
  outputList: document.querySelector("#output-list"),
  modelSelect: document.querySelector("#model-select"),
  wordRange: document.querySelector("#word-count-range"),
  wordInput: document.querySelector("#word-count-input"),
  prompt: document.querySelector("#writing-prompt"),
  toast: document.querySelector("#toast"),
  convertModal: document.querySelector("#convert-modal"),
  conversionSetup: document.querySelector("#conversion-setup"),
  conversionProgress: document.querySelector("#conversion-progress-view"),
  conversionFileList: document.querySelector("#conversion-file-list"),
  startConversion: document.querySelector("#start-conversion"),
  previewLayer: document.querySelector("#preview-layer"),
  previewContent: document.querySelector("#preview-content"),
  historyModal: document.querySelector("#history-modal"),
  writeResultModal: document.querySelector("#write-result-modal"),
};

const formatter = new Intl.NumberFormat("zh-CN");

function formatTokens(value) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return formatter.format(value);
}

function estimateTextTokens(text) {
  const cjk = (text.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || []).length;
  return Math.round(cjk * 1.0 + Math.max(0, text.length - cjk) * 0.35);
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.add("show");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => els.toast.classList.remove("show"), 3200);
}

function persistSelection() {
  localStorage.setItem("mohai-selected", JSON.stringify([...state.selected]));
}

function emptyState(title, copy) {
  return `<div class="empty-state"><div><strong>${title}</strong><span>${copy}</span></div></div>`;
}

function sectionId(file, index) {
  return `${file.id}#${file.section_schema || "legacy"}-section-${index}`;
}

function historyItems() {
  return [...state.outputs, ...state.customHistory];
}

function renderSourceCard(file, kind) {
  const selected = state.selected.has(file.id);
  const partiallySelected = (file.sections || []).some((_, index) => state.selected.has(sectionId(file, index)));
  const expanded = state.expandedDocuments.has(file.id);
  const hasSections = Boolean(file.sections?.length);
  const rawSectionCount = file.raw_section_count ?? file.sections?.length ?? 0;
  const cleanupCount = file.removed_heading_count || 0;
  const sections = (file.sections || []).map((section, index) => {
    const id = sectionId(file, index);
    return `
      <label class="section-row" style="padding-left:${Math.max(0, section.level - 1) * 7}px">
        <input class="mini-check" type="checkbox" data-select-id="${escapeHtml(id)}" data-document-id="${escapeHtml(file.id)}" data-section-index="${index}" ${state.selected.has(id) ? "checked" : ""}>
        <span>${escapeHtml(section.title)}</span><em>${formatTokens(section.tokens)} tk${section.merged_count > 1 ? ` · ${section.merged_count} 节` : ""}</em>
      </label>`;
  }).join("");

  return `
    <article class="source-card ${kind === "output" ? "output-card" : ""} ${selected || partiallySelected ? "selected" : ""}" data-file-id="${escapeHtml(file.id)}" data-search="${escapeHtml(`${file.name} ${(file.sections || []).map(s => s.title).join(" ")}`.toLowerCase())}">
      <div class="source-main">
        <span class="file-badge">${file.custom ? "TXT" : "MD"}</span>
        <div class="source-name">
          <strong title="${escapeHtml(file.filename)}">${escapeHtml(file.name)}</strong>
          <span>${file.custom ? "自行输入 · 仅本次" : "全文"} · ${formatTokens(file.tokens)} tokens${hasSections ? ` · ${file.sections.length} 个智能章节` : ""}</span>
        </div>
        <label class="switch" title="选择全文">
          <input type="checkbox" data-select-id="${escapeHtml(file.id)}" ${selected ? "checked" : ""} aria-label="将 ${escapeHtml(file.name)} 全文加入上下文">
          <i></i>
        </label>
        ${file.custom ? '<span class="source-expand-placeholder"></span>' : `<button class="source-expand ${expanded ? "expanded" : ""}" type="button" data-expand-id="${escapeHtml(file.id)}" aria-expanded="${expanded}" aria-label="${expanded ? "收起" : "展开"} ${escapeHtml(file.name)} 的章节"><i>⌄</i></button>`}
      </div>
      ${expanded ? `<div class="section-list">${sections ? `<span class="section-hint">原始 ${rawSectionCount} 个标题 → ${file.sections.length} 个智能章节${cleanupCount ? `；已移除 ${cleanupCount} 个目录/重复页眉` : ""}。选择章节将替代全文。</span>${sections}` : `<span class="section-hint">该文献没有识别到 Markdown 章节标题，仅支持选择全文。</span>`}</div>` : ""}
    </article>`;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>'"]/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;",
  })[char]);
}

function renderLists() {
  els.literatureList.innerHTML = state.literature.length
    ? state.literature.map(file => renderSourceCard(file, "literature")).join("")
    : emptyState("暂无 Markdown 文献", "将转换完成的 .md 文件放入 literature_database/md_version");
  const histories = historyItems();
  els.outputList.innerHTML = histories.length
    ? histories.map(file => renderSourceCard(file, "output")).join("")
    : emptyState("暂无历史输出", "模型生成的 Markdown 将暂存到 output 文件夹");
  document.querySelector("#literature-count").textContent = state.literature.length;
  document.querySelector("#output-count").textContent = histories.length;
  document.querySelector("#pending-count").textContent = state.pending.filter(file => file.status === "pending_conversion").length;
  updateSummary();
}

function selectedTokenTotal() {
  let total = 0;
  [...state.literature, ...historyItems()].forEach(file => {
    if (state.selected.has(file.id)) {
      total += file.tokens;
      return;
    }
    (file.sections || []).forEach((section, index) => {
      if (state.selected.has(sectionId(file, index))) total += section.tokens;
    });
  });
  return total;
}

function updateSummary() {
  const model = state.models[els.modelSelect.value] || Object.values(state.models)[0];
  if (!model) return;
  const contextTokens = selectedTokenTotal();
  const promptTokens = estimateTextTokens(els.prompt.value);
  const systemPromptTokens = state.systemPromptTokens || 0;
  const selectedCount = state.selected.size;
  const envelopeReserveTokens = Math.ceil((contextTokens + promptTokens) * 0.03) + 64 + selectedCount * 48;
  const expectedCharacters = Number(els.wordInput.value) || 0;
  const outputTokens = expectedCharacters ? Math.max(256, Math.round(expectedCharacters * 0.65)) : 0;
  const inputTokens = contextTokens + promptTokens + systemPromptTokens + envelopeReserveTokens;
  const totalContextTokens = inputTokens + outputTokens;
  const longContextPricing = model.long_context_threshold && inputTokens > model.long_context_threshold;
  const inputPrice = model.input_price * (longContextPricing ? model.long_input_multiplier : 1);
  const outputPrice = model.output_price * (longContextPricing ? model.long_output_multiplier : 1);
  const cost = ((inputTokens * inputPrice) + (outputTokens * outputPrice)) / 1_000_000;
  const referenceCount = [...state.selected].filter(id => id.startsWith("literature:")).length;
  const historyCount = [...state.selected].filter(id => id.startsWith("output:") || id.startsWith("custom-history:")).length;
  const rawRatio = totalContextTokens / model.context_window * 100;
  const ratio = Math.min(100, rawRatio);
  const remainingPercent = Math.max(0, 100 - rawRatio);
  const fitsContext = totalContextTokens < model.context_window;

  document.querySelector("#selection-count").textContent = `文献 ${referenceCount} · 历史 ${historyCount}`;
  document.querySelector("#context-token-total").textContent = `${formatTokens(totalContextTokens)} / ${formatTokens(model.context_window)} tokens`;
  document.querySelector("#context-meter").style.width = `${ratio}%`;
  document.querySelector("#context-note").textContent = `输入 ${formatTokens(inputTokens)} + 预期输出 ${formatTokens(outputTokens)} tokens · 已包含系统 Prompt ${formatTokens(systemPromptTokens)} 与结构化封装预留 ${formatTokens(envelopeReserveTokens)} tokens${selectedCount ? " · 文献与历史输出将分区发送" : ""}`;
  const contextWarning = document.querySelector("#context-warning");
  contextWarning.classList.remove("warning-yellow", "warning-orange", "warning-red");
  if (remainingPercent <= 15) {
    const severity = remainingPercent <= 5 ? "warning-red" : (remainingPercent <= 10 ? "warning-orange" : "warning-yellow");
    contextWarning.classList.add(severity);
    const remainingLabel = remainingPercent < 0.05 ? "0" : remainingPercent.toFixed(1);
    contextWarning.textContent = `当前所选之上下文配额（即输入+输出token额度）仅有${remainingLabel}%剩余。过度消耗上下文额度可能会导致信息可靠性下降。`;
    contextWarning.hidden = false;
  } else {
    contextWarning.hidden = true;
    contextWarning.textContent = "";
  }
  document.querySelector("#input-tokens").textContent = formatter.format(inputTokens);
  document.querySelector("#output-tokens").textContent = formatter.format(outputTokens);
  document.querySelector("#estimated-cost").innerHTML = `${model.symbol}${cost.toFixed(cost < 0.01 ? 4 : 2)} <small>${model.currency}</small>`;
  document.querySelector("#pricing-detail").textContent = `输入 ${model.symbol}${inputPrice}/1M · 输出 ${model.symbol}${outputPrice}/1M${longContextPricing ? "（已应用长上下文费率）" : ""}；输入预估已计系统 Prompt，未计缓存优惠。实际账单以供应商为准。`;
  document.querySelector("#prompt-count").textContent = `${formatter.format(els.prompt.value.length)} 字符`;

  const hasPrompt = els.prompt.value.trim().length > 0;
  const ready = hasPrompt && fitsContext;
  document.querySelector("#readiness-text").textContent = !hasPrompt
    ? "填写 Prompt 后即可开始"
    : (fitsContext ? "写作参数已就绪" : "上下文已达到模型限额，请减少资料或预期输出字数");
  document.querySelector(".readiness").classList.toggle("ready", ready);
  document.querySelector("#write-button").disabled = !ready;
}

function renderModels() {
  const groups = Object.entries(state.models).reduce((result, entry) => {
    const [key, model] = entry;
    (result[model.provider] ||= []).push([key, model]);
    return result;
  }, {});
  els.modelSelect.innerHTML = Object.entries(groups).map(([provider, models]) =>
    `<optgroup label="${escapeHtml(provider)}">${models.map(([key, model]) =>
      `<option value="${escapeHtml(key)}">${escapeHtml(model.model)}</option>`
    ).join("")}</optgroup>`
  ).join("");
  let savedModel = localStorage.getItem("mohai-model");
  if (savedModel === "chatgpt") savedModel = "chatgpt_terra";
  if (savedModel && state.models[savedModel]) els.modelSelect.value = savedModel;
  updateModelMeta();
}

function updateModelMeta() {
  const model = state.models[els.modelSelect.value];
  if (!model) return;
  document.querySelector("#model-monogram").textContent = model.provider.slice(0, 1).toUpperCase();
  document.querySelector("#model-meta").textContent = `${formatTokens(model.context_window)} 上下文 · ${model.currency} 计费 · 接口 ${model.model_id}`;
  document.querySelector("#model-policy-warning").hidden = !["deepseek", "kimi"].includes(els.modelSelect.value);
  localStorage.setItem("mohai-model", els.modelSelect.value);
  updateSummary();
}

function handleSelection(input) {
  const id = input.dataset.selectId;
  const isSection = input.dataset.sectionIndex !== undefined;
  if (isSection) {
    const documentId = input.dataset.documentId;
    const sectionIndex = Number(input.dataset.sectionIndex);
    state.selected.delete(documentId);
    if (input.checked) {
      state.selected.add(id);
      openPreview(documentId, sectionIndex);
    } else {
      state.selected.delete(id);
      if (state.previewSelection?.documentId === documentId && state.previewSelection?.section === sectionIndex) closePreview();
    }
  } else {
    const file = [...state.literature, ...historyItems()].find(item => item.id === id);
    if (input.checked) {
      state.selected.add(id);
      (file?.sections || []).forEach((_, index) => state.selected.delete(sectionId(file, index)));
      openPreview(id, null);
    } else {
      state.selected.delete(id);
      if (state.previewSelection?.documentId === id && state.previewSelection?.section === null) closePreview();
    }
  }
  persistSelection();
  renderLists();
}

function toggleAll(items) {
  const everySelected = items.length && items.every(file => state.selected.has(file.id));
  items.forEach(file => {
    if (everySelected) state.selected.delete(file.id); else state.selected.add(file.id);
    (file.sections || []).forEach((_, index) => state.selected.delete(sectionId(file, index)));
  });
  persistSelection();
  renderLists();
}

function filterList(input, list) {
  const term = input.value.trim().toLowerCase();
  list.querySelectorAll(".source-card").forEach(card => {
    card.hidden = term && !card.dataset.search.includes(term);
  });
}

async function openPreview(documentId, section = null) {
  const selectionKey = `${documentId}::${section === null ? "full" : section}`;
  state.previewSelection = { documentId, section, key: selectionKey };
  els.previewLayer.hidden = false;
  document.querySelector("#preview-title").textContent = section === null ? "全文预览" : "章节预览";
  document.querySelector("#preview-kind").textContent = section === null ? "全文" : "章节";
  document.querySelector("#preview-document-name").textContent = "正在读取…";
  document.querySelector("#preview-stats").textContent = "";
  document.querySelector("#preview-loading").hidden = false;
  els.previewContent.hidden = true;
  document.querySelector("#preview-truncated").hidden = true;
  const customItem = state.customHistory.find(item => item.id === documentId);
  if (customItem) {
    document.querySelector("#preview-title").textContent = customItem.name;
    document.querySelector("#preview-kind").textContent = "自行输入";
    document.querySelector("#preview-document-name").textContent = customItem.name;
    document.querySelector("#preview-stats").textContent = `${formatter.format(customItem.content.length)} 字符 · ${formatTokens(customItem.tokens)} tokens`;
    els.previewContent.textContent = customItem.content.slice(0, 30_000);
    els.previewContent.hidden = false;
    document.querySelector("#preview-loading").hidden = true;
    document.querySelector("#preview-truncated").hidden = customItem.content.length <= 30_000;
    return;
  }
  try {
    const params = new URLSearchParams({ document_id: documentId });
    if (section !== null) params.set("section", String(section));
    const response = await fetch(`/api/preview?${params}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "内容读取失败");
    if (state.previewSelection?.key !== selectionKey) return;
    document.querySelector("#preview-title").textContent = data.title;
    document.querySelector("#preview-kind").textContent = data.section === null ? "全文" : `H${data.level} 章节`;
    document.querySelector("#preview-document-name").textContent = data.filename;
    document.querySelector("#preview-stats").textContent = `${formatter.format(data.total_characters)} 字符 · ${formatTokens(data.tokens)} tokens`;
    els.previewContent.textContent = data.content;
    els.previewContent.hidden = false;
    document.querySelector("#preview-loading").hidden = true;
    document.querySelector("#preview-truncated").hidden = !data.truncated;
  } catch (error) {
    if (state.previewSelection?.key !== selectionKey) return;
    document.querySelector("#preview-loading").hidden = true;
    els.previewContent.textContent = `无法显示预览：${error.message}`;
    els.previewContent.hidden = false;
  }
}

function closePreview() {
  els.previewLayer.hidden = true;
  state.previewSelection = null;
}

async function loadWorkspace() {
  try {
    const response = await fetch("/api/workspace");
    if (!response.ok) throw new Error("workspace unavailable");
    const data = await response.json();
    Object.assign(state, data);
    state.nextCustomHistoryName = data.next_custom_history_name || state.nextCustomHistoryName;
    state.systemPromptTokens = data.system_prompt_tokens || 0;
    const validIds = new Set();
    [...state.literature, ...historyItems()].forEach(file => {
      validIds.add(file.id);
      (file.sections || []).forEach((_, index) => validIds.add(sectionId(file, index)));
    });
    state.selected = new Set([...state.selected].filter(id => validIds.has(id)));
    [...state.literature, ...historyItems()].forEach(file => {
      if (state.selected.has(file.id)) {
        (file.sections || []).forEach((_, index) => state.selected.delete(sectionId(file, index)));
      }
    });
    state.expandedDocuments = new Set([...state.expandedDocuments].filter(id => validIds.has(id)));
    persistSelection();
    renderModels();
    renderLists();
    const allFiles = state.literature.length + state.outputs.length + state.pending.length;
    document.querySelector("#workspace-count").textContent = `${allFiles} 个文件`;
    document.querySelector("#storage-progress").style.width = `${Math.min(100, allFiles * 4)}%`;
    if (!els.convertModal.hidden && !state.conversionJob) renderConversionFiles();
  } catch (error) {
    els.literatureList.innerHTML = emptyState("无法读取工作区", "请确认 Python 服务正在运行，然后刷新页面");
    showToast("工作区读取失败，请检查本地服务。");
  }
}

function formatFileSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function renderConversionFiles() {
  if (!state.pending.length) {
    els.conversionFileList.innerHTML = emptyState("没有待处理源文件", "请先将 PDF、图片或 Office 文档放入 other_versions");
    els.startConversion.disabled = true;
    return;
  }
  const statusCopy = {
    pending_conversion: "待转换",
    converted: "已转换",
    unsupported: "不支持",
  };
  els.conversionFileList.innerHTML = state.pending.map(file => `
    <label class="conversion-file-row">
      <input type="checkbox" data-convert-path="${escapeHtml(file.path)}"
        ${file.status === "pending_conversion" && file.supported ? "checked" : ""}
        ${file.supported ? "" : "disabled"}>
      <span class="file-badge">${escapeHtml(file.extension.slice(0, 4))}</span>
      <span class="conversion-file-copy">
        <strong title="${escapeHtml(file.filename)}">${escapeHtml(file.filename)}</strong>
        <span>${formatFileSize(file.size)}${file.output ? ` · ${escapeHtml(file.output)}` : ""}</span>
      </span>
      <em class="file-state ${file.status}">${statusCopy[file.status] || file.status}</em>
    </label>`).join("");
  updateConversionStartButton();
}

function selectedConversionPaths() {
  return [...els.conversionFileList.querySelectorAll("[data-convert-path]:checked")].map(input => input.dataset.convertPath);
}

function updateConversionStartButton() {
  els.startConversion.disabled = !state.mineru?.available || selectedConversionPaths().length === 0;
}

function renderMineruStatus(result) {
  state.mineru = result;
  const container = document.querySelector("#mineru-status");
  container.classList.remove("checking", "unavailable");
  if (!result.available) container.classList.add("unavailable");
  container.querySelector("strong").textContent = result.available
    ? `MinerU ${result.version || ""} 已就绪`.trim()
    : "MinerU 尚未就绪";
  container.querySelector("span").textContent = result.available
    ? "转换将在本机后台执行，完成后自动进入 Markdown 文献库"
    : `${result.message || "无法启动 MinerU"}${result.detail ? ` · ${result.detail}` : ""}`;
  updateConversionStartButton();
}

async function refreshMineruStatus(force = false) {
  const container = document.querySelector("#mineru-status");
  container.classList.add("checking");
  container.classList.remove("unavailable");
  container.querySelector("strong").textContent = "正在检查 MinerU…";
  container.querySelector("span").textContent = "确认本地解析环境是否可用";
  try {
    const response = await fetch(`/api/mineru/status${force ? "?refresh=1" : ""}`);
    renderMineruStatus(await response.json());
  } catch (error) {
    renderMineruStatus({ available: false, message: "无法连接本地服务。" });
  }
}

function jobStatusCopy(status) {
  return ({
    queued: "等待 MinerU",
    running: "正在转换",
    completed: "全部完成",
    partial: "部分完成",
    failed: "转换失败",
  })[status] || status;
}

function renderConversionJob(job) {
  const previousStatus = state.conversionJob?.status;
  state.conversionJob = job;
  els.conversionSetup.hidden = true;
  els.conversionProgress.hidden = false;
  document.querySelector("#job-status-label").textContent = jobStatusCopy(job.status);
  document.querySelector("#job-progress-label").textContent = `${job.completed} / ${job.total}`;
  const progress = job.total ? job.completed / job.total * 100 : 0;
  document.querySelector("#job-progress-bar").style.width = `${job.status === "running" && progress === 0 ? 4 : progress}%`;
  document.querySelector("#job-current-file").textContent = job.current_file
    ? `正在处理：${job.current_file}`
    : (job.status === "queued" ? "等待后台执行…" : `成功 ${job.succeeded} 个，失败 ${job.failed} 个`);
  document.querySelector("#conversion-job-files").innerHTML = job.files.map(file => {
    const icon = file.status === "completed" ? "✓" : (file.status === "failed" ? "!" : (file.status === "running" ? "↻" : "·"));
    return `<div class="job-file-row ${file.status}">
      <i class="job-file-icon">${icon}</i>
      <div><strong>${escapeHtml(file.name)}</strong><span>${escapeHtml(file.message || "")}</span></div>
      <em>${file.status === "completed" ? "完成" : file.status === "failed" ? "失败" : "处理中"}</em>
    </div>`;
  }).join("");
  const log = document.querySelector("#conversion-log");
  log.textContent = job.logs?.length ? job.logs.join("\n") : "等待 MinerU 输出…";
  log.scrollTop = log.scrollHeight;

  const terminal = ["completed", "partial", "failed"].includes(job.status);
  document.querySelector("#new-conversion").hidden = !terminal;
  document.querySelector("#conversion-result-copy").textContent = terminal
    ? (job.status === "completed" ? "Markdown 已归档并加入可用文献。" : "请展开日志查看失败原因；成功项目已正常归档。")
    : "转换期间可以关闭窗口，任务会继续运行。";

  if (terminal) {
    clearTimeout(state.conversionPollTimer);
    localStorage.removeItem("mohai-conversion-job");
    if (!previousStatus || !["completed", "partial", "failed"].includes(previousStatus)) {
      loadWorkspace().then(() => renderConversionFiles());
      showToast(job.status === "completed" ? "MinerU 转换完成，文献库已更新。" : "MinerU 任务结束，请查看转换结果。");
    }
  }
}

async function pollConversionJob(jobId) {
  clearTimeout(state.conversionPollTimer);
  try {
    const response = await fetch(`/api/convert/${encodeURIComponent(jobId)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "任务状态读取失败");
    renderConversionJob(data.job);
    if (!["completed", "partial", "failed"].includes(data.job.status)) {
      state.conversionPollTimer = setTimeout(() => pollConversionJob(jobId), 1200);
    }
  } catch (error) {
    showToast(error.message);
  }
}

async function openConversionModal() {
  els.convertModal.hidden = false;
  document.body.classList.add("modal-open");
  state.conversionJob = null;
  els.conversionSetup.hidden = false;
  els.conversionProgress.hidden = true;
  renderConversionFiles();
  refreshMineruStatus();
  try {
    const response = await fetch("/api/convert/latest");
    const data = await response.json();
    if (data.job && ["queued", "running"].includes(data.job.status)) {
      renderConversionJob(data.job);
      localStorage.setItem("mohai-conversion-job", data.job.id);
      pollConversionJob(data.job.id);
    }
  } catch (error) {
    // The setup view remains usable even if no prior task can be restored.
  }
}

function closeConversionModal() {
  els.convertModal.hidden = true;
  syncModalLock();
}

function syncModalLock() {
  const modalOpen = [els.convertModal, els.historyModal, els.writeResultModal].some(modal => modal && !modal.hidden);
  document.body.classList.toggle("modal-open", modalOpen);
}

function openHistoryModal() {
  document.querySelector("#history-entry-step").hidden = false;
  document.querySelector("#history-save-step").hidden = true;
  document.querySelector("#history-content").value = "";
  document.querySelector("#history-name").value = state.nextCustomHistoryName;
  els.historyModal.hidden = false;
  syncModalLock();
  document.querySelector("#history-content").focus();
}

function closeHistoryModal() {
  els.historyModal.hidden = true;
  syncModalLock();
}

function customHistoryFromForm() {
  const content = document.querySelector("#history-content").value.trim();
  const name = document.querySelector("#history-name").value.trim();
  return { content, name };
}

function addOneTimeHistory() {
  const { content, name } = customHistoryFromForm();
  if (!content) return showToast("请先填写历史文本内容。");
  const displayName = name || state.nextCustomHistoryName;
  const id = `custom-history:${globalThis.crypto?.randomUUID?.() || Date.now()}`;
  const item = {
    id,
    name: displayName,
    filename: displayName,
    content,
    tokens: estimateTextTokens(content),
    sections: [],
    status: "ready",
    custom: true,
  };
  state.customHistory.push(item);
  state.selected.add(id);
  persistSelection();
  closeHistoryModal();
  renderLists();
  openPreview(id, null);
  showToast(`${displayName} 已加入本次历史上下文，未写入磁盘。`);
}

async function saveHistoryFromForm() {
  const { content, name } = customHistoryFromForm();
  if (!content) return showToast("请先填写历史文本内容。");
  if (!name) return showToast("保存历史文本前必须填写名称。");
  const button = document.querySelector("#save-history");
  button.disabled = true;
  try {
    const response = await fetch("/api/history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, content }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "历史文本保存失败");
    state.nextCustomHistoryName = data.next_custom_history_name || state.nextCustomHistoryName;
    state.selected.add(data.document_id);
    closeHistoryModal();
    await loadWorkspace();
    openPreview(data.document_id, null);
    showToast(data.message);
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
}

function closeWriteResult() {
  els.writeResultModal.hidden = true;
  syncModalLock();
}

document.addEventListener("change", event => {
  if (event.target.matches("[data-select-id]")) handleSelection(event.target);
  if (event.target.matches("[data-convert-path]")) updateConversionStartButton();
});

document.addEventListener("click", event => {
  const expandButton = event.target.closest("[data-expand-id]");
  if (!expandButton) return;
  const documentId = expandButton.dataset.expandId;
  if (state.expandedDocuments.has(documentId)) state.expandedDocuments.delete(documentId);
  else state.expandedDocuments.add(documentId);
  renderLists();
});

document.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", () => {
  document.querySelectorAll(".tab").forEach(item => item.classList.toggle("active", item === tab));
  document.querySelectorAll(".tab-panel").forEach(panel => panel.classList.toggle("active", panel.dataset.panel === tab.dataset.tab));
}));

document.querySelectorAll("[data-scroll-to]").forEach(button => button.addEventListener("click", () => {
  document.querySelector(`#${button.dataset.scrollTo}`)?.scrollIntoView({ behavior: "smooth" });
}));

document.querySelector("#select-all-literature").addEventListener("click", () => toggleAll(state.literature));
document.querySelector("#select-all-outputs").addEventListener("click", () => toggleAll(historyItems()));
document.querySelector("#literature-search").addEventListener("input", event => filterList(event.target, els.literatureList));
document.querySelector("#output-search").addEventListener("input", event => filterList(event.target, els.outputList));

els.modelSelect.addEventListener("change", updateModelMeta);
els.prompt.addEventListener("input", () => {
  localStorage.setItem("mohai-prompt", els.prompt.value);
  updateSummary();
});

function setWordCount(value) {
  const bounded = Math.min(50000, Math.max(0, Math.round((Number(value) || 0) / 1000) * 1000));
  els.wordRange.value = bounded;
  els.wordInput.value = bounded;
  localStorage.setItem("mohai-word-count", bounded);
  updateSummary();
}

els.wordRange.addEventListener("input", event => setWordCount(event.target.value));
els.wordInput.addEventListener("change", event => setWordCount(event.target.value));

const templates = {
  outline: "\n\n结构要求：先给出摘要与关键词，正文使用清晰的多级标题，最后总结主要结论与研究展望。",
  citation: "\n\n引用要求：仅引用所选文献；关键论断后标注来源，无法从文献确认的信息请明确说明。",
  tone: "\n\n语言要求：保持严谨、客观、连贯的学术书面语，避免空泛表达与重复论述。",
};

document.querySelectorAll("[data-prompt-template]").forEach(button => button.addEventListener("click", () => {
  els.prompt.value = `${els.prompt.value.trimEnd()}${templates[button.dataset.promptTemplate]}`.trimStart();
  els.prompt.dispatchEvent(new Event("input"));
  els.prompt.focus();
}));

document.querySelector("#convert-button").addEventListener("click", openConversionModal);
document.querySelector("#add-history-text").addEventListener("click", openHistoryModal);
document.querySelector("#close-preview").addEventListener("click", closePreview);
document.querySelector("#close-convert-modal").addEventListener("click", closeConversionModal);
document.querySelector("#close-history-modal").addEventListener("click", closeHistoryModal);
document.querySelector("#continue-history").addEventListener("click", () => {
  const content = document.querySelector("#history-content").value.trim();
  if (!content) return showToast("请先填写历史文本内容。");
  document.querySelector("#history-entry-step").hidden = true;
  document.querySelector("#history-save-step").hidden = false;
  document.querySelector("#history-name").focus();
});
document.querySelector("#use-history-once").addEventListener("click", addOneTimeHistory);
document.querySelector("#save-history").addEventListener("click", saveHistoryFromForm);
document.querySelector("#close-write-result").addEventListener("click", closeWriteResult);
document.querySelector("#finish-write-result").addEventListener("click", closeWriteResult);
document.querySelector("#refresh-mineru-status").addEventListener("click", () => refreshMineruStatus(true));
els.convertModal.addEventListener("click", event => {
  if (event.target === els.convertModal) closeConversionModal();
});
els.historyModal.addEventListener("click", event => {
  if (event.target === els.historyModal) closeHistoryModal();
});
els.writeResultModal.addEventListener("click", event => {
  if (event.target === els.writeResultModal) closeWriteResult();
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  if (!els.writeResultModal.hidden) closeWriteResult();
  else if (!els.historyModal.hidden) closeHistoryModal();
  else if (!els.convertModal.hidden) closeConversionModal();
  else if (!els.previewLayer.hidden) closePreview();
});

document.querySelector("#select-all-pending").addEventListener("click", () => {
  const inputs = [...els.conversionFileList.querySelectorAll("[data-convert-path]")].filter(input => {
    const file = state.pending.find(item => item.path === input.dataset.convertPath);
    return !input.disabled && file?.status === "pending_conversion";
  });
  const allSelected = inputs.length && inputs.every(input => input.checked);
  inputs.forEach(input => { input.checked = !allSelected; });
  updateConversionStartButton();
});

els.startConversion.addEventListener("click", async () => {
  const files = selectedConversionPaths();
  if (!files.length) return showToast("请至少选择一个待转换文件。");
  els.startConversion.disabled = true;
  try {
    const response = await fetch("/api/convert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        files,
        backend: document.querySelector("#mineru-backend").value,
        method: document.querySelector("#mineru-method").value,
        language: document.querySelector("#mineru-language").value,
      }),
    });
    const data = await response.json();
    if (!response.ok) {
      if (response.status === 503) renderMineruStatus(data);
      throw new Error(data.message || "无法创建转换任务。");
    }
    localStorage.setItem("mohai-conversion-job", data.job.id);
    renderConversionJob(data.job);
    pollConversionJob(data.job.id);
  } catch (error) {
    showToast(error.message);
    updateConversionStartButton();
  }
});

document.querySelector("#toggle-conversion-log").addEventListener("click", event => {
  const log = document.querySelector("#conversion-log");
  log.hidden = !log.hidden;
  event.currentTarget.textContent = log.hidden ? "展开日志" : "收起日志";
});

document.querySelector("#new-conversion").addEventListener("click", async () => {
  state.conversionJob = null;
  els.conversionProgress.hidden = true;
  els.conversionSetup.hidden = false;
  await loadWorkspace();
  renderConversionFiles();
  updateConversionStartButton();
});

document.querySelector("#write-button").addEventListener("click", async () => {
  const button = document.querySelector("#write-button");
  const label = button.querySelector("span");
  button.disabled = true;
  label.textContent = "正在写作…";
  try {
    const response = await fetch("/api/write", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: els.modelSelect.value,
        prompt: els.prompt.value,
        expected_characters: Number(els.wordInput.value),
        context: [...state.selected],
        custom_history: state.customHistory
          .filter(item => state.selected.has(item.id))
          .map(({ id, name, content }) => ({ id, name, content })),
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "写作请求失败");
    document.querySelector("#actual-cost").textContent = data.actual_cost.formatted;
    document.querySelector("#actual-usage").textContent = `输入 ${formatter.format(data.usage.input_tokens)} · 缓存命中 ${formatter.format(data.usage.cached_input_tokens)} · 输出 ${formatter.format(data.usage.output_tokens)} tokens`;
    document.querySelector("#result-filename").textContent = data.output.filename;
    document.querySelector("#write-result-content").textContent = data.content;
    els.writeResultModal.hidden = false;
    syncModalLock();
    await loadWorkspace();
    showToast(data.message);
  } catch (error) {
    showToast(error.message);
  } finally {
    label.textContent = "开始写作";
    updateSummary();
  }
});

const savedPrompt = localStorage.getItem("mohai-prompt");
if (savedPrompt) els.prompt.value = savedPrompt;
setWordCount(localStorage.getItem("mohai-word-count") || 10000);
loadWorkspace();
