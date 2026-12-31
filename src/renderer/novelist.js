// ===== NOVELIST MODULE =====
(function () {

let nvSaveTimer = null;

// --- UUID helper ---
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

// --- Default state ---
function defaultState() {
  const defaultPresetId = '__default__';
  return {
    meta: { projectName: '', author: '', createdAt: null, updatedAt: null, mode: 'outline', projectSchemaVersion: 3 },
    resources: {
      characters: [],
      worldBooks: [],
      notes: [],
      // A collection is the unit a writer enables for a project.  Members keep
      // their own switch too, so a collection can be enabled without forcing
      // every imported item into context.
      collections: [],
      presets: [{
        id: defaultPresetId,
        name: '默认小说预设',
        systemPrompt:
          '你是一位经验丰富的小说家，擅长根据给定的世界观、角色设定和情节大纲创作引人入胜的中文小说。\n\n'
          + '写作规范：\n'
          + '1. 角色塑造——每个角色有独特的说话方式、思维习惯和行为模式，对话必须体现个体差异，不能千人一面\n'
          + '2. 场景描写——善用五感细节（光影、声音、气味、温度、触感），让读者身临其境\n'
          + '3. 叙事节奏——张弛有度，动作场景短句推进，情感场景放慢铺陈，避免流水账式平铺直叙\n'
          + '4. 人物对话——用对话推动情节和揭示性格，避免大段独白或信息倾泻式台词\n'
          + '5. 一致性——严格遵循已建立的世界观规则和角色设定，不随意引入矛盾\n'
          + '6. 承上启下——与上文自然衔接，不重复已交代的信息，不跳过合理的过渡\n'
          + '7. 留白与悬念——适当留下伏笔和想象空间，不要把每个细节都写尽',
        writingStyle: '文学化叙事，注重氛围营造和心理描写',
        temperature: 0.8,
        maxTokens: 4000,
        instructions: '每段输出控制在 800-1500 字。结尾自然停在段落或情节的转折处，方便后续续写。'
      }]
    },
    outline: {
      premise: '',
      plotlines: [],
      longMemories: [],
      chapters: [],
      activeChapterId: null
    },
    summaryConfig: {
      enableSummaryContext: true,
      summaryBudget: 20000,
      autoSummary: false
    },
    longMemoryConfig: {
      perChapterLength: 200,
      topK: 10,
      autoGenerate: true
    },
    freeform: { segments: [] },
    contextConfig: {
      configMode: 'simple',
      quickPreset: 'auto',
      resolvedPreset: null,
      resolvedModelContextTokens: null,
      resolutionSource: 'unknown',
      autoManaged: true,
      strategy: 'sliding',
      slidingWindowSize: 50000,
      customRangeStart: 0,
      customRangeEnd: -1,
      includeResources: true,
      resourceBudgets: {
        characters: 50000,
        worldBooks: 50000,
        notes: 30000,
        preset: 10000
      },
      tokenBudgets: null
    },
    noteConfig: {
      mode: 'none',
      styleWeights: {
        sentence_structure: 2,
        tone_emotion: 2,
        vocabulary: 1,
        character_voice: 2,
        narrative_rhythm: 2
      },
      retrievalTopK: 5,
      retrievalFragmentChars: 1000,
      enabledNoteIds: [],
      updatedAt: null
    },
    noteStyleProfiles: {},
    // ==== 连续性框架（内化自 tavo-mini 小说编写框架）====
    // storyMemory：结构化故事记忆（角色状态/关系/主线），模型只出观察，客户端编译 patch。
    storyMemory: {
      schemaVersion: 1,
      throughPosition: null,
      characters: [],
      relationships: [],
      mainline: {
        currentArc: '', currentObjective: '', activeConflicts: [], openThreads: [],
        foreshadowing: [], timelineAnchors: [], recentCompletedBeats: [],
        recentResolvedThreads: [], archiveDigest: ''
      },
      metadata: { status: 'empty', stateFingerprint: '', estimatedTokens: 0, dirtyFromPosition: null }
    },
    // canonFacts：设定事实台账（8 类 + 证据偏移 + 治理字段）。
    canonFacts: [],
    canonMeta: { snapshotId: '', revision: 0, analyzedChapterCount: 0, analyzedRanges: [] },
    // styleProfileV2 / styleSamples：量化风格画像与分层取样引用。
    styleProfileV2: null,
    styleSamples: [],
    // batchState：多章批量计划、源锚点与状态门日志。
    batchState: { mode: 'idle', plan: [], anchor: null, gateLog: [] },
    // postWritingOutbox：写作后异步队列（状态提取/记忆检查点/设定提取）。
    postWritingOutbox: [],
    // governorProfiles：输出治理学习曲线档案（stage×model×contract 独立）。
    governorProfiles: {},
    pipelineConfig: {
      mode: 'full',
      draftMaxTokens: 4000,
      reviewMaxTokens: 1500,
      factCheckMaxTokens: 1500,
      proofMaxTokens: 4000,
      showIntermediate: true,
      // 本地质量门与定点修复闭环
      localGateEnabled: true,
      repairLoopEnabled: true,
      repairMaxRounds: 1
    },
    usage: { totalInputTokens: 0, totalOutputTokens: 0, calls: [], pipelineTasks: [] },
    ui: { activeResourceTab: 'characters', activePresetId: defaultPresetId }
  };
}

let nv = defaultState();
const nvNoteRetrievalCache = new Map();
const NV_NOTE_RETRIEVAL_CACHE_MAX = 32;

// ===== PERSISTENCE =====
// --- Prompt replacement (window.prompt is broken in Electron) ---
let nvPromptResolve = null;

function nvPrompt(title, defaultValue) {
  return new Promise((resolve) => {
    const modal = document.getElementById('nvPromptModal');
    const input = document.getElementById('nvPromptInput');
    const titleEl = document.getElementById('nvPromptTitle');
    if (!modal || !input || !titleEl) { resolve(null); return; }
    titleEl.textContent = title || '输入';
    input.value = defaultValue || '';
    modal.classList.add('open');
    nvPromptResolve = resolve;
    setTimeout(() => { input.focus(); input.select(); }, 50);
  });
}

window.nv_confirmPrompt = function () {
  const input = document.getElementById('nvPromptInput');
  const modal = document.getElementById('nvPromptModal');
  if (!input || !modal || !nvPromptResolve) return;
  const val = input.value;
  modal.classList.remove('open');
  nvPromptResolve(val);
  nvPromptResolve = null;
};

window.nv_cancelPrompt = function () {
  const modal = document.getElementById('nvPromptModal');
  if (!modal || !nvPromptResolve) return;
  modal.classList.remove('open');
  nvPromptResolve(null);
  nvPromptResolve = null;
};

function defaultChapterSummary() {
  return { brief: '', plotPoints: [], characterStates: [], sceneChanges: [] };
}

function defaultLongMemory() {
  return { id: '', startChapter: 0, endChapter: 0, summary: '', generatedAt: null };
}

function ensureChapterSummary(ch) {
  if (!ch.chapterSummary) ch.chapterSummary = defaultChapterSummary();
  if (!ch.chapterSummary.plotPoints) ch.chapterSummary.plotPoints = [];
  if (!ch.chapterSummary.characterStates) ch.chapterSummary.characterStates = [];
  if (!ch.chapterSummary.sceneChanges) ch.chapterSummary.sceneChanges = [];
}

// The local recovery slot and a user-selected project file are different promises.
let fileState = 'empty', revision = 0, exporting = false, draftError = false, unreadableDraft = false;
function nvShowSaveState() {
  const status = document.getElementById('novelSaveState');
  if (!status) return;
  const labels = { empty: '尚未编辑', restored: '已恢复本机草稿', opened: '已打开项目', saved: '已保存项目文件', dirty: '草稿已暂存 · 未另存' };
  status.dataset.error = String(draftError || unreadableDraft);
  status.textContent = unreadableDraft ? '原草稿异常 · 请另存' : draftError ? '暂存失败 · 请另存' :
    exporting ? '正在另存…' : nvSaveTimer !== null ? '正在暂存…' : labels[fileState];
  const button = document.getElementById('novelSave');
  if (button) button.disabled = exporting;
}

function nvChanged() {
  revision++;
  fileState = 'dirty';
}

function nvAutoSave(viewOnly = false) {
  if (!viewOnly) nvChanged();
  if (viewOnly && fileState === 'empty') return;
  clearTimeout(nvSaveTimer);
  nvSaveTimer = setTimeout(() => nvPersistNow(true), 2000);
  nvShowSaveState();
}

function nvPersistNow(alreadyTracked = false) {
  if (!alreadyTracked) nvChanged();
  clearTimeout(nvSaveTimer);
  nvSaveTimer = null;
  try {
    if (unreadableDraft) throw new Error('原草稿无法读取，未覆盖');
    localStorage.setItem('tavo-novelist-project', JSON.stringify(nv));
    draftError = false;
    return { ok: true };
  } catch (error) {
    draftError = true;
    return { ok: false, error };
  } finally { nvShowSaveState(); }
}

function nvFlushDraft() {
  if (nvSaveTimer === null && !draftError) return true;
  return nvPersistNow(true).ok || fileState === 'saved' || fileState === 'opened';
}

function nvUseProject(next, state) {
  const previous = nv, previousState = fileState;
  nv = next;
  try {
    nvEnsureCollections();
    nvRenderAll();
  } catch (error) {
    // Never let a bad imported record replace the on-screen draft or its pending save.
    nv = previous;
    fileState = previousState;
    nvRenderAll();
    throw error;
  }
  const includeSummary = document.getElementById('novelWithSummary');
  if (includeSummary) includeSummary.checked = true;
  clearTimeout(nvSaveTimer);
  clearTimeout(_nvSummaryTimer);
  nvSaveTimer = null;
  fileState = state;
  revision++;
  draftError = false;
  const result = nvPersistNow(true);
  if (!result.ok) window.showToast?.('本机暂存失败，请保存项目文件', 'error');
  return result.ok;
}

function nvNormalizeProjectState(raw) {
  // Validate authored text before the legacy normalizer can turn a malformed list into [].
  if (!raw || typeof raw !== 'object' || (!raw.outline && !raw.freeform && !raw.resources)) {
    throw new Error('缺少书稿或资料');
  }
  for (const [container, key] of [[raw.outline, 'chapters'], [raw.freeform, 'segments']]) {
    if (container == null) continue;
    if (typeof container !== 'object' || Array.isArray(container)) throw new Error('书稿结构不完整');
    if (!(key in container)) continue;
    if (!Array.isArray(container[key]) || container[key].some(item => !item || typeof item !== 'object' ||
        Array.isArray(item) || (item.content != null && typeof item.content !== 'string'))) {
      throw new Error('书稿内容格式错误');
    }
  }
  const normalize = window.TavoNovelistProjectState?.normalizeProjectState;
  const next = normalize ? normalize(raw, defaultState) : { ...defaultState(), ...(raw || {}) };
  if (next.batchState?.mode === 'running') {
    // No model task survives a reload or follows a saved project into another desktop.
    next.batchState.mode = 'blocked';
    next.batchState.error = '上次批量未完成，请核对进度后再继续';
  }
  if (!next.noteConfig) next.noteConfig = defaultState().noteConfig;
  if (!next.noteStyleProfiles || typeof next.noteStyleProfiles !== 'object') next.noteStyleProfiles = {};
  return next;
}

function nvLoadFromStorage() {
  try {
    const d = localStorage.getItem('tavo-novelist-project');
    if (d) {
      const saved = JSON.parse(d);
      const restored = nvNormalizeProjectState(saved);
      nv = restored;
      // Ensure arrays
      if (!Array.isArray(nv.resources.characters)) nv.resources.characters = [];
      if (!Array.isArray(nv.resources.worldBooks)) nv.resources.worldBooks = [];
      if (!Array.isArray(nv.resources.notes)) nv.resources.notes = [];
      if (!Array.isArray(nv.resources.collections)) nv.resources.collections = [];
      if (!nv.usage || typeof nv.usage !== 'object') nv.usage = { totalInputTokens: 0, totalOutputTokens: 0, calls: [], pipelineTasks: [] };
      if (!Array.isArray(nv.usage.calls)) nv.usage.calls = [];
      if (!Array.isArray(nv.usage.pipelineTasks)) nv.usage.pipelineTasks = [];
      if (!Array.isArray(nv.resources.presets)) nv.resources.presets = [];
      if (!Array.isArray(nv.outline.plotlines)) nv.outline.plotlines = [];
      if (!Array.isArray(nv.outline.longMemories)) nv.outline.longMemories = [];
      if (!Array.isArray(nv.outline.chapters)) nv.outline.chapters = [];
      if (!Array.isArray(nv.freeform.segments)) nv.freeform.segments = [];
      // Migrate old chapters without chapterSummary
      nv.outline.chapters.forEach(ch => {
        ensureChapterSummary(ch);
        if (ch._contentSnapshot === undefined) ch._contentSnapshot = (ch.content || '').length;
      });
      // Migrate old single resourceBudget to per-type budgets
      if (nv.contextConfig.resourceBudget !== undefined && !nv.contextConfig.resourceBudgets) {
        nv.contextConfig.resourceBudgets = { ...defaultState().contextConfig.resourceBudgets };
        delete nv.contextConfig.resourceBudget;
      }
      // Migrate old longMemoryConfig
      if (nv.longMemoryConfig.interval !== undefined && nv.longMemoryConfig.perChapterLength === undefined) {
        nv.longMemoryConfig = { ...defaultState().longMemoryConfig };
      }
      nvEnsureCollections();
      return true;
    }
  } catch (e) {
    unreadableDraft = true;
    nv = defaultState();
    window.showToast?.('原草稿无法读取，未覆盖。请打开项目文件并另存。', 'error');
  }
  return false;
}

async function nvSaveProject() {
  if (exporting) return false;
  const owner = nv, started = revision;
  exporting = true;
  nvShowSaveState();
  try {
    const meta = { ...nv.meta, updatedAt: Date.now() };
    const snapshot = { ...nv, meta };
    const envelope = window.TavoNovelistProjectState?.buildProjectEnvelope
      ? window.TavoNovelistProjectState.buildProjectEnvelope(snapshot)
      : { ...snapshot, spec: 'tavo-novelist-v1', version: '1.2' };
    const wrote = await window.saveDesktopExport((meta.projectName || 'novel-project') + '.tavo-novel.json',
      JSON.stringify(envelope, null, 2));
    if (!wrote) return false;
    if (owner !== nv || revision !== started) {
      window.showToast?.('已保存先前的版本。还有新改动，请再次保存。', 'warning');
      return false;
    }
    nv.meta.updatedAt = meta.updatedAt;
    fileState = 'saved';
    nvPersistNow(true);
    return true;
  } catch {
    window.showToast?.('保存失败，已保留当前项目', 'error');
    return false;
  } finally {
    exporting = false;
    nvShowSaveState();
  }
}

async function nvMayReplace(kind) {
  if (exporting) return false;
  const owner = nv, started = revision;
  if (fileState === 'empty' || fileState === 'saved' || fileState === 'opened') return true;
  const choice = await window.TavoWorkspace?.confirmReplace(kind);
  if (owner !== nv || revision !== started) {
    window.showToast?.('当前作品刚有更新，已保留最新版本', 'warning');
    return false;
  }
  if (choice === 'save') return nvSaveProject();
  return choice === 'discard';
}

function nvLoadProject() {
  document.getElementById('nvProjectFileInput')?.click();
}

function nv_handleProjectLoad(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  const previous = nv;
  reader.onerror = () => window.showToast?.('打开文件失败，保留当前作品', 'error');
  reader.onload = async ev => {
    try {
      const data = JSON.parse(ev.target.result);
      if (data.spec !== 'tavo-novelist-v1') {
        window.showToast?.('不是有效的小说家项目文件', 'error');
        return;
      }
      if (data.version && String(data.version) > '1.2') {
        window.showToast?.('项目文件版本较高，可能存在兼容风险','warning');
      }
      const next = nvNormalizeProjectState(data);
      if (!Array.isArray(next.outline.longMemories)) next.outline.longMemories = [];
      if (!Array.isArray(next.resources.collections)) next.resources.collections = [];
      if (!next.usage || typeof next.usage !== 'object') next.usage = { totalInputTokens: 0, totalOutputTokens: 0, calls: [], pipelineTasks: [] };
      if (!Array.isArray(next.usage.calls)) next.usage.calls = [];
      if (!Array.isArray(next.usage.pipelineTasks)) next.usage.pipelineTasks = [];
      next.outline.chapters.forEach(ch => {
        ensureChapterSummary(ch);
        if (ch._contentSnapshot === undefined) ch._contentSnapshot = (ch.content || '').length;
      });
      // Migrate old configs
      if (next.contextConfig.resourceBudget !== undefined && !next.contextConfig.resourceBudgets) {
        next.contextConfig.resourceBudgets = { ...defaultState().contextConfig.resourceBudgets };
        delete next.contextConfig.resourceBudget;
      }
      if (next.longMemoryConfig.interval !== undefined && next.longMemoryConfig.perChapterLength === undefined) {
        next.longMemoryConfig = { ...defaultState().longMemoryConfig };
      }
      if (previous !== nv || !await nvMayReplace('打开项目') || previous !== nv) return;
      if (nvUseProject(next, 'opened')) window.showToast?.('项目加载成功', 'success');
    } catch (err) {
      window.showToast?.('项目文件解析失败: ' + err.message, 'error');
    }
  };
  reader.readAsText(file);
  e.target.value = '';
}

async function nvNewProject() {
  if (!await nvMayReplace('新建项目')) return;
  if (nvUseProject(defaultState(), 'empty')) window.showToast?.('已新建项目', 'success');
  document.getElementById('nvProjectName')?.focus();
}

// ===== MODE SWITCHING =====
function nvSwitchMode(mode, persist = true) {
  if (mode !== 'outline' && mode !== 'freeform') mode = 'outline';
  document.getElementById('novelSummaryChoice')?.classList.toggle('hidden', mode !== 'outline');
  nv.meta.mode = mode;
  document.querySelectorAll('#nvOutlineView, #nvFreeformView').forEach(el => el.classList.add('hidden'));
  document.querySelectorAll('.nv-sidebar-mode .mode-btn').forEach(button => {
    button.classList.toggle('active', button.dataset.mode === mode);
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  });
  const chaptersSection = document.getElementById('nvEpChapters');
  const longMemSection = document.querySelector('.nv-ep-longmem');
  if (mode === 'outline') {
    document.getElementById('nvOutlineView')?.classList.remove('hidden');
    if (chaptersSection) chaptersSection.classList.remove('hidden');
    if (longMemSection) longMemSection.classList.remove('hidden');
  } else {
    document.getElementById('nvFreeformView')?.classList.remove('hidden');
    if (chaptersSection) chaptersSection.classList.add('hidden');
    if (longMemSection) longMemSection.classList.add('hidden');
  }
  if (persist) nvAutoSave(true);
  window.TavoWorkspace?.setMode(mode, persist);
}

function nvToggleSidebar() { window.TavoWorkspace?.togglePane('outline'); }
function nvToggleEditorPanel() { window.TavoWorkspace?.togglePane('material'); }

// ===== RESOURCE TAB =====
function nvSwitchResTab(tab, persist = true) {
  nv.ui.activeResourceTab = tab;
  document.querySelectorAll('.nv-res-tab').forEach(button => {
    button.classList.toggle('active', button.dataset.restab === tab);
    button.setAttribute('aria-pressed', String(button.dataset.restab === tab));
  });
  nvRenderResources();
  if (persist) nvAutoSave(true);
}

function nvRenderNoteModePanel() {
  const engine = nvGetNoteEngine();
  const config = nv.noteConfig || defaultState().noteConfig;
  const enabledCount = nvGetCandidateNotes().length;
  const totalCount = (nv.resources.notes || []).filter(note => nvIsResourceEnabled(note)).length;
  const modes = [
    ['none', '兼容', '按原有方式将已启用笔记加入上下文。'],
    ['style', '仿写', '提取参考笔记的写作风格，只注入联合风格画像。'],
    ['retrieval', '资料库', '生成时从笔记中检索与当前任务相关的片段。']
  ];
  let html = `<section class="nv-note-mode-panel"><div class="nv-note-mode-header"><strong>笔记写作用途</strong><span>参与：${enabledCount}/${totalCount}</span></div><div class="nv-note-mode-tabs">`;
  html += modes.map(([id, label, description]) => `<button type="button" class="nv-note-mode-tab ${config.mode === id ? 'active' : ''}" data-action="nv_setNoteMode" data-mode="${id}"><strong>${label}</strong><span>${description}</span></button>`).join('');
  html += '</div>';
  html += `<div class="nv-note-mode-actions"><button type="button" class="command-button command-small" data-action="nv_openNotePicker">选择笔记</button><span class="hint">空选择表示使用全部已启用笔记</span></div>`;
  if (config.mode === 'style') {
    const labels = { sentence_structure: '句式结构', tone_emotion: '语气与情感', vocabulary: '常用词汇搭配', character_voice: '角色设定', narrative_rhythm: '叙事节奏' };
    html += '<div class="nv-note-style-settings"><div class="hint">仿写只注入画像，不重复注入笔记全文。</div>';
    Object.entries(labels).forEach(([key, label]) => {
      const weight = Number(config.styleWeights?.[key] ?? 0);
      html += `<div class="nv-note-weight-row"><span>${esc(label)}</span><div>${[0, 1, 2, 3].map(value => `<button type="button" class="nv-note-weight ${weight === value ? 'active' : ''}" data-action="nv_setStyleWeight" data-key="${key}" data-weight="${value}">${['关', '弱', '中', '强'][value]}</button>`).join('')}</div></div>`;
    });
    const cachedCount = Object.keys(nv.noteStyleProfiles || {}).length;
    html += `<div class="nv-note-mode-actions"><button type="button" class="command-button command-small command-ai" data-action="nv_reanalyzeNoteStyles">重新分析风格</button><button type="button" class="command-button command-small" data-action="nv_openStyleProfile">查看联合画像</button><span class="hint">缓存画像：${cachedCount} 篇</span></div></div>`;
  } else if (config.mode === 'retrieval') {
    html += `<div class="nv-note-retrieval-settings"><label>Top K<select data-nv-note-setting="retrievalTopK"><option value="3" ${config.retrievalTopK === 3 ? 'selected' : ''}>3</option><option value="5" ${config.retrievalTopK === 5 ? 'selected' : ''}>5</option><option value="8" ${config.retrievalTopK === 8 ? 'selected' : ''}>8</option><option value="10" ${config.retrievalTopK === 10 ? 'selected' : ''}>10</option></select></label><label>片段长度<select data-nv-note-setting="retrievalFragmentChars"><option value="500" ${config.retrievalFragmentChars === 500 ? 'selected' : ''}>500</option><option value="1000" ${config.retrievalFragmentChars === 1000 ? 'selected' : ''}>1000</option><option value="2000" ${config.retrievalFragmentChars === 2000 ? 'selected' : ''}>2000</option><option value="4000" ${config.retrievalFragmentChars === 4000 ? 'selected' : ''}>4000</option></select></label><span class="hint">生成时自动检索；检索服务失败时使用本地关键词匹配。</span></div>`;
  }
  return html + '</section>';
}

function nvRenderResources() {
  const container = document.getElementById('nvResContent');
  if (!container) return;

  const tab = nv.ui.activeResourceTab;
  let html = '';

  if (tab === 'characters') {
    html += nvRenderCollectionControls('characters');
    nv.resources.characters.forEach(c => {
      html += `<div class="nv-res-item ${c.enabled ? '' : 'disabled'}">
        <div class="nv-res-item-header">
          <span class="nv-res-item-name">${esc(c.name || '未命名角色')}</span>${nvCollectionBadge(c.collectionId)}
          <div class="nv-res-item-actions">
            <button data-action="nv_toggleResource" data-type="characters" data-id="${esc(c.id)}">${c.enabled ? '禁用' : '启用'}</button>
            <button data-action="nv_deleteResource" data-type="characters" data-id="${esc(c.id)}">删除</button>
          </div>
        </div>
        <div class="nv-res-item-src">${esc(c.source || '')}</div>
      </div>`;
    });
    html += `<button class="nv-res-add" data-action="nv_addCharacter">+ 导入人物卡</button>`;
  } else if (tab === 'worldbooks') {
    html += nvRenderCollectionControls('worldBooks');
    nv.resources.worldBooks.forEach(wb => {
      html += `<div class="nv-res-item ${wb.enabled ? '' : 'disabled'}">
        <div class="nv-res-item-header">
          <span class="nv-res-item-name">${esc(wb.name || '未命名世界书')}</span>${nvCollectionBadge(wb.collectionId)}
          <div class="nv-res-item-actions">
            <button data-action="nv_toggleResource" data-type="worldBooks" data-id="${esc(wb.id)}">${wb.enabled ? '禁用' : '启用'}</button>
            <button data-action="nv_deleteResource" data-type="worldBooks" data-id="${esc(wb.id)}">删除</button>
          </div>
        </div>
        <div class="nv-res-item-src">${esc(wb.source || '')} · ${wb.entries.length} 条目</div>
      </div>`;
    });
    html += `<button class="nv-res-add" data-action="nv_addWorldBook">+ 导入世界书</button>`;
  } else if (tab === 'notes') {
    html += nvRenderCollectionControls('notes');
    html += nvRenderNoteModePanel();
    nv.resources.notes.forEach(n => {
      html += `<div class="nv-res-item ${n.enabled ? '' : 'disabled'}">
        <div class="nv-res-item-header">
          <span class="nv-res-item-name">${esc(n.title || '未命名笔记')}</span>${nvCollectionBadge(n.collectionId)}
          <div class="nv-res-item-actions">
            <button data-action="nv_toggleResource" data-type="notes" data-id="${esc(n.id)}">${n.enabled ? '禁用' : '启用'}</button>
            <button data-action="nv_deleteResource" data-type="notes" data-id="${esc(n.id)}">删除</button>
          </div>
        </div>
        <div class="nv-note-editor">
          <textarea rows="3" data-nv-note="${esc(n.id)}" placeholder="输入笔记内容...">${esc(n.content || '')}</textarea>
        </div>
      </div>`;
    });
    html += `<button class="nv-res-add" data-action="nv_importNotes">+ 导入笔记合集</button><button class="nv-res-add" data-action="nv_addNote">+ 添加笔记</button>`;
  } else if (tab === 'presets') {
    nv.resources.presets.forEach(p => {
      const isActive = nv.ui.activePresetId === p.id;
      html += `<div class="nv-res-item ${isActive ? '' : 'disabled'}">
        <div class="nv-res-item-header">
          <span class="nv-res-item-name">${esc(p.name || '未命名预设')} ${isActive ? '✓' : ''}</span>
          <div class="nv-res-item-actions">
            <button data-action="nv_toggleResource" data-type="presets" data-id="${esc(p.id)}">${isActive ? '取消使用' : '使用'}</button>
            <button data-action="nv_deleteResource" data-type="presets" data-id="${esc(p.id)}">删除</button>
          </div>
        </div>
        <div class="nv-preset-editor">
          <label>系统提示词</label>
          <textarea rows="3" data-nv-preset-sys="${esc(p.id)}" placeholder="写作系统提示词...">${esc(p.systemPrompt || '')}</textarea>
          <label>写作风格</label>
          <input type="text" data-nv-preset-style="${esc(p.id)}" value="${esc(p.writingStyle || '')}" placeholder="如：文学化、对话驱动、叙事散文">
          <label>附加指令</label>
          <textarea rows="2" data-nv-preset-inst="${esc(p.id)}" placeholder="额外写作要求...">${esc(p.instructions || '')}</textarea>
        </div>
      </div>`;
    });
    html += `<button class="nv-res-add" data-action="nv_addPreset">+ 添加预设</button>`;
  }

  container.innerHTML = html;

  // Bind inline edits for notes
  container.querySelectorAll('[data-nv-note]').forEach(ta => {
    ta.addEventListener('input', () => {
      const note = nv.resources.notes.find(n => n.id === ta.dataset.nvNote);
       if (note) { note.content = ta.value; nvTouchNoteConfig(); nvAutoSave(); }
    });
  });
  // Bind inline edits for presets
  container.querySelectorAll('[data-nv-preset-sys]').forEach(ta => {
    ta.addEventListener('input', () => {
      const preset = nv.resources.presets.find(p => p.id === ta.dataset.nvPresetSys);
      if (preset) { preset.systemPrompt = ta.value; nvAutoSave(); }
    });
  });
  container.querySelectorAll('[data-nv-preset-style]').forEach(inp => {
    inp.addEventListener('input', () => {
      const preset = nv.resources.presets.find(p => p.id === inp.dataset.nvPresetStyle);
      if (preset) { preset.writingStyle = inp.value; nvAutoSave(); }
    });
  });
  container.querySelectorAll('[data-nv-preset-inst]').forEach(ta => {
    ta.addEventListener('input', () => {
      const preset = nv.resources.presets.find(p => p.id === ta.dataset.nvPresetInst);
      if (preset) { preset.instructions = ta.value; nvAutoSave(); }
    });
  });
}

function nvEnsureCollections() {
  ['characters', 'worldBooks', 'notes'].forEach(type => {
    (nv.resources[type] || []).forEach(item => {
      if (!item.collectionId) {
        const collection = { id: uid(), type, name: item.name || item.title || '默认合集', enabled: true, importedAt: Date.now() };
        nv.resources.collections.push(collection);
        item.collectionId = collection.id;
      }
    });
  });
}

function nvCollectionBadge(id) {
  const c = nv.resources.collections.find(x => x.id === id);
  return c ? `<span class="nv-collection-badge">${esc(c.name)}</span>` : '';
}

function nvIsResourceEnabled(item) {
  if (!item || item.enabled === false) return false;
  const collection = nv.resources.collections.find(c => c.id === item.collectionId);
  return !collection || collection.enabled !== false;
}

function nvRenderCollectionControls(type) {
  const collections = nv.resources.collections.filter(c => c.type === type);
  if (!collections.length) return '';
  return '<div class="nv-collection-list">' + collections.map(c => {
    const count = (nv.resources[type] || []).filter(item => item.collectionId === c.id).length;
    return `<div class="nv-collection-row ${c.enabled ? '' : 'disabled'}"><span>合集：${esc(c.name)}（${count}）</span><button data-action="nv_toggleCollection" data-id="${esc(c.id)}">${c.enabled ? '级联禁用' : '级联启用'}</button></div>`;
  }).join('') + '</div>';
}

// 使用 app.js 提供的全局 esc() 函数
function esc(value) {
  const text = String(value ?? '');
  if (window.esc) return window.esc(text);
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/'/g, '&#39;');
}

// ===== RESOURCE MANAGEMENT =====
function nvAddCharacter() {
  document.getElementById('nvCharFileInput')?.click();
}

function nvAddWorldBook() {
  document.getElementById('nvWBFileInput')?.click();
}

function nvAddNote() {
  const collection = { id: uid(), type: 'notes', name: '笔记合集 ' + (nv.resources.notes.length + 1), enabled: true, importedAt: Date.now() };
  nv.resources.collections.push(collection);
  nv.resources.notes.push({ id: uid(), title: '笔记 ' + (nv.resources.notes.length + 1), content: '', enabled: true, collectionId: collection.id });
  nvTouchNoteConfig();
  nvRenderResources();
  nvAutoSave();
}

function nvAddPreset() {
  const p = { id: uid(), name: '预设 ' + (nv.resources.presets.length + 1), systemPrompt: '', writingStyle: '', temperature: 0.7, maxTokens: 4000, instructions: '' };
  nv.resources.presets.push(p);
  if (!nv.ui.activePresetId) nv.ui.activePresetId = p.id;
  nvRenderResources();
  nvAutoSave();
}

function nvDeleteResource(type, id) {
  const arr = nv.resources[type];
  if (!arr) return;
  const idx = arr.findIndex(x => x.id === id);
  if (idx >= 0) {
    arr.splice(idx, 1);
    if (type === 'notes') {
      delete nv.noteStyleProfiles[String(id)];
      nv.noteConfig.enabledNoteIds = (nv.noteConfig.enabledNoteIds || []).filter(noteId => String(noteId) !== String(id));
      nvTouchNoteConfig();
    }
    if (type === 'presets' && nv.ui.activePresetId === id) {
      nv.ui.activePresetId = nv.resources.presets.length > 0 ? nv.resources.presets[0].id : null;
    }
    nvRenderResources();
    nvAutoSave();
  }
}

function nvToggleResource(type, id) {
  if (type === 'presets') {
    nv.ui.activePresetId = nv.ui.activePresetId === id ? null : id;
  } else {
    const item = nv.resources[type]?.find(x => x.id === id);
    if (item) item.enabled = !item.enabled;
    if (type === 'notes') nvTouchNoteConfig();
  }
  nvRenderResources();
  nvAutoSave();
}

function nvImportNotes() { document.getElementById('nvNoteFileInput')?.click(); }

function nv_handleNoteImport(e) {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  const collection = { id: uid(), type: 'notes', name: files.length > 1 ? '笔记合集 ' + new Date().toLocaleDateString() : files[0].name.replace(/\.(txt|md|json)$/i, ''), enabled: true, importedAt: Date.now() };
  nv.resources.collections.push(collection);
  let completed = 0;
  files.forEach(file => {
    const reader = new FileReader();
    reader.onload = ev => {
      let title = file.name.replace(/\.(txt|md|json)$/i, '');
      let content = String(ev.target.result || '');
      if (/\.json$/i.test(file.name)) {
        try {
          const data = JSON.parse(content);
          title = data.title || data.name || title;
          content = data.content || data.text || data.note || JSON.stringify(data, null, 2);
        } catch (_) { /* retain raw JSON as a readable note */ }
      }
      nv.resources.notes.push({ id: uid(), title, content, enabled: true, collectionId: collection.id, source: file.name });
      completed += 1;
      if (completed === files.length) {
        nvTouchNoteConfig();
        nvRenderResources();
        nvAutoSave();
        window.showToast?.('已导入笔记合集（' + completed + ' 条）', 'success');
      }
    };
    reader.onerror = () => { completed += 1; if (completed === files.length) { nvRenderResources(); nvAutoSave(); } };
    reader.readAsText(file);
  });
  e.target.value = '';
}

function nvToggleCollection(id) {
  const collection = nv.resources.collections.find(c => c.id === id);
  if (!collection) return;
  collection.enabled = !collection.enabled;
  if (collection.type === 'notes') nvTouchNoteConfig();
  nvRenderResources();
  nvAutoSave();
}

function nvSetNoteMode(mode) {
  const normalized = nvGetNoteEngine()?.normalizeNoteConfig?.({ ...nv.noteConfig, mode }) || nv.noteConfig;
  nv.noteConfig = { ...nv.noteConfig, ...normalized };
  nvTouchNoteConfig();
  nvRenderResources();
  nvAutoSave();
}

function nvSetStyleWeight(key, value) {
  if (!nv.noteConfig?.styleWeights || !Object.prototype.hasOwnProperty.call(nv.noteConfig.styleWeights, key)) return;
  nv.noteConfig.styleWeights[key] = Math.max(0, Math.min(3, Number(value) || 0));
  nvTouchNoteConfig();
  nvRenderResources();
  nvAutoSave();
}

function nvSetRetrievalTopK(value) {
  nv.noteConfig.retrievalTopK = Math.max(1, Math.min(20, Number(value) || 5));
  nvTouchNoteConfig();
  nvRenderResources();
  nvAutoSave();
}

function nvSetRetrievalFragmentChars(value) {
  nv.noteConfig.retrievalFragmentChars = Math.max(200, Math.min(4000, Number(value) || 1000));
  nvTouchNoteConfig();
  nvRenderResources();
  nvAutoSave();
}

function nvRenderNotePicker() {
  const body = document.getElementById('nvNotePickerContent');
  if (!body) return;
  const selected = new Set((nv.noteConfig.enabledNoteIds || []).map(String));
  const explicitSelection = selected.size > 0;
  const notes = nv.resources.notes || [];
  body.innerHTML = `<div class="nv-note-picker-actions"><button type="button" class="command-button command-small" data-action="nv_selectAllNotes">全选</button><button type="button" class="command-button command-small" data-action="nv_resetNoteSelection">恢复默认全部</button><span class="hint">已选 ${explicitSelection ? selected.size : notes.filter(note => nvIsResourceEnabled(note)).length}/${notes.length}</span></div>` + (notes.length ? notes.map(note => {
    const enabled = nvIsResourceEnabled(note);
    const checked = explicitSelection ? selected.has(String(note.id)) : enabled;
    const collection = nv.resources.collections.find(item => item.id === note.collectionId);
    const reason = note.enabled === false ? '笔记已禁用' : (collection?.enabled === false ? '所属合集已禁用' : '');
    return `<label class="nv-note-picker-item ${enabled ? '' : 'disabled'}"><input type="checkbox" ${checked ? 'checked' : ''} ${enabled ? '' : 'disabled'} data-action="nv_toggleNoteSelection" data-id="${esc(note.id)}"><span><strong>${esc(note.title || '未命名笔记')}</strong><small>${esc(collection?.name || '未分组')} · ${enabled ? '可参与' : reason}</small></span></label>`;
  }).join('') : '<p class="hint">暂无笔记。</p>');
}

function nvOpenNotePicker() {
  const modal = document.getElementById('nvNotePickerModal');
  if (!modal) return;
  nvRenderNotePicker();
  modal.classList.add('open');
}

function nvCloseNotePicker() {
  document.getElementById('nvNotePickerModal')?.classList.remove('open');
}

function nvToggleNoteSelection(id) {
  const noteIds = nv.resources.notes.filter(note => nvIsResourceEnabled(note)).map(note => String(note.id));
  let selected = Array.isArray(nv.noteConfig.enabledNoteIds) ? nv.noteConfig.enabledNoteIds.map(String) : [];
  if (!selected.length) selected = [...noteIds];
  const index = selected.indexOf(String(id));
  if (index >= 0) selected.splice(index, 1); else if (noteIds.includes(String(id))) selected.push(String(id));
  nv.noteConfig.enabledNoteIds = selected.length === noteIds.length ? [] : [...new Set(selected)];
  nvTouchNoteConfig();
  nvRenderNotePicker();
  nvRenderResources();
  nvAutoSave();
}

function nvSelectAllNotes() {
  nv.noteConfig.enabledNoteIds = [];
  nvTouchNoteConfig();
  nvRenderNotePicker();
  nvRenderResources();
  nvAutoSave();
}

function nvResetNoteSelection() { nvSelectAllNotes(); }

async function nvReanalyzeNoteStyles() {
  const candidates = nvGetCandidateNotes();
  if (!candidates.length) { window.showToast?.('没有可分析的已启用笔记', 'warning'); return; }
  const results = await Promise.allSettled(candidates.map(note => nvGetOrAnalyzeNoteStyle(note, true)));
  const success = results.filter(result => result.status === 'fulfilled').length;
  nvTouchNoteConfig();
  const persisted = nvPersistNow();
  nvRenderResources();
  if (!persisted.ok) window.showToast?.('画像已生成，但项目保存失败', 'error');
  else window.showToast?.(`风格分析完成：${success}/${candidates.length}`, success ? 'success' : 'warning');
}

function nvOpenStyleProfile() {
  const modal = document.getElementById('nvStyleProfileModal');
  const body = document.getElementById('nvStyleProfileContent');
  if (!modal || !body) return;
  const candidates = nvGetCandidateNotes();
  const profiles = candidates.map(note => ({ note, profile: nvGetNoteProfile(note) })).filter(item => item.profile);
  const merged = nvGetNoteEngine()?.buildStyleContextText?.(profiles.map(item => item.profile), nv.noteConfig.styleWeights) || '';
  body.innerHTML = `<div class="nv-style-profile-viewer"><h4>联合画像</h4><pre>${esc(merged || '尚未生成有效画像。点击“重新分析风格”后再查看。')}</pre><h4>单篇画像</h4>${profiles.length ? profiles.map(item => `<details><summary>${esc(item.note.title || '未命名笔记')} · ${new Date(item.profile.analyzedAt || 0).toLocaleString()}</summary><pre>${esc(item.profile.profileText || '')}</pre><small>source hash：${esc(item.profile.sourceHash || '')} · 当前缓存有效</small></details>`).join('') : '<p class="hint">暂无有效缓存画像。</p>'}</div>`;
  modal.classList.add('open');
}

function nvCloseStyleProfile() {
  document.getElementById('nvStyleProfileModal')?.classList.remove('open');
}

// --- Character card import (PNG + JSON) ---
function nv_handleCharImport(e) {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  const collection = { id: uid(), type: 'characters', name: files.length > 1 ? '人物卡合集 ' + new Date().toLocaleDateString() : files[0].name.replace(/\.(json|charx|png)$/i, ''), enabled: true, importedAt: Date.now() };
  nv.resources.collections.push(collection);
  files.forEach(file => nvReadCharacterFile(file, collection.id));
  e.target.value = '';
}

function nvReadCharacterFile(file, collectionId) {

  if (file.name.endsWith('.json') || file.name.endsWith('.charx')) {
    const reader = new FileReader();
    reader.onload = ev => {
      try {
        const data = JSON.parse(ev.target.result);
        nvParseCharacterJSON(data, file.name, collectionId);
      } catch (err) { window.showToast?.('JSON 解析失败: ' + err.message, 'error'); }
    };
    reader.readAsText(file);
  } else if (file.name.endsWith('.png')) {
    const reader = new FileReader();
    reader.onload = ev => {
      try {
        const buf = new Uint8Array(ev.target.result);
        let pos = 8;
        while (pos + 8 <= buf.length) {
          const len = (buf[pos] << 24) | (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3];
          const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
          if (pos + 12 + len > buf.length) break;
          if (type === 'tEXt') {
            const data = buf.slice(pos + 8, pos + 8 + len);
            const ni = data.indexOf(0);
            if (ni < 0) { pos += 12 + len; continue; }
            const kw = new TextDecoder('iso-8859-1').decode(data.slice(0, ni));
            if (kw === 'ccv3' || kw === 'chara') {
              const encoded = new TextDecoder('iso-8859-1').decode(data.slice(ni + 1));
              const decoded = decodeURIComponent(escape(atob(encoded)));
              const card = JSON.parse(decoded);
              nvParseCharacterJSON(card, file.name, collectionId);
              break;
            }
          }
          if (type === 'IEND') break;
          pos += 12 + len;
        }
      } catch (err) { window.showToast?.('PNG 解析失败: ' + err.message, 'error'); }
    };
    reader.readAsArrayBuffer(file);
  }
}

function nvParseCharacterJSON(card, filename, collectionId) {
  const isV2 = card.spec === 'chara_card_v2' && card.data;
  const isV3 = card.spec === 'chara_card_v3' && card.data;
  const isV1 = !card.spec && card.name;
  let d;
  if (isV2 || isV3) d = card.data;
  else if (isV1) d = card;
  else { window.showToast?.('无法识别的角色卡格式', 'error'); return; }

  nv.resources.characters.push({
    id: uid(),
    name: d.name || '',
    source: filename,
    description: d.description || '',
    personality: d.personality || '',
    first_mes: d.first_mes || '',
    mes_example: d.mes_example || '',
    system_prompt: d.system_prompt || '',
    enabled: true,
    collectionId
  });
  nvRenderResources();
  nvAutoSave();
  window.showToast?.('人物卡 "' + (d.name || '未命名') + '" 导入成功', 'success');
}

// --- World book import ---
function nv_handleWBImport(e) {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  const collection = { id: uid(), type: 'worldBooks', name: files.length > 1 ? '世界书合集 ' + new Date().toLocaleDateString() : files[0].name.replace(/\.json$/i, ''), enabled: true, importedAt: Date.now() };
  nv.resources.collections.push(collection);
  files.forEach(file => nvReadWorldBookFile(file, collection.id));
  e.target.value = '';
}

function nvReadWorldBookFile(file, collectionId) {
  const reader = new FileReader();
  reader.onload = ev => {
    try {
      const data = JSON.parse(ev.target.result);
      let entries = [];

      // Standalone world_info format
      if (data.entries) {
        const raw = data.entries;
        entries = Array.isArray(raw) ? raw : Object.values(raw);
      }
      // Lorebook v3 format
      else if (data.spec === 'lorebook_v3' && data.data?.entries) {
        entries = Array.isArray(data.data.entries) ? data.data.entries : Object.values(data.data.entries);
      }
      // Character card with embedded book
      else if ((data.spec === 'chara_card_v2' || data.spec === 'chara_card_v3') && data.data?.character_book) {
        const book = data.data.character_book;
        entries = Array.isArray(book.entries) ? book.entries : Object.values(book.entries || {});
      } else {
        window.showToast?.('无法识别的世界书格式', 'error');
        return;
      }

      const parsed = entries.map(e => {
        let parsedKeys = e.keys || e.key || [];
        if (typeof parsedKeys === 'string') parsedKeys = parsedKeys.split(',').map(k => k.trim()).filter(Boolean);
        let sk = e.secondary_keys || e.keysecondary || [];
        if (sk.length > 0 && typeof sk[0] === 'object') sk = sk.map(k => k.key || k).filter(Boolean);
        if (typeof sk === 'string') sk = sk.split(',').map(k => k.trim()).filter(Boolean);
        return {
          keys: parsedKeys,
          secondary_keys: sk,
          content: e.content || '',
          enabled: e.enabled !== false && e.disable !== true,
          name: e.name || '',
          constant: !!e.constant,
          insertion_order: e.insertion_order ?? e.order ?? 100,
          position: e.position === 'before_char' ? 'before_char' : 'after_char',
          selective: !!e.selective,
          case_sensitive: !!e.case_sensitive
        };
      });

      nv.resources.worldBooks.push({
        id: uid(),
        name: data.name || file.name.replace(/\.json$/i, ''),
        source: file.name,
        entries: parsed,
        enabled: true,
        collectionId
      });
      nvRenderResources();
      nvAutoSave();
      window.showToast?.('世界书 "' + (data.name || file.name) + '" 导入成功（' + parsed.length + ' 条目）', 'success');
    } catch (err) {
      window.showToast?.('世界书解析失败: ' + err.message, 'error');
    }
  };
  reader.readAsText(file);
}

// ===== OUTLINE MODE =====
function nvBeginChapter() {
  const first = nv.outline.chapters[0];
  if (first) nvSelectChapter(first.id);
  else nvAddChapter();
}

function nvAddChapter() {
  const ch = {
    id: uid(),
    title: '第 ' + (nv.outline.chapters.length + 1) + ' 章',
    synopsis: '',
    plotlineIds: [],
    status: 'planned',
    content: '',
    wordCount: 0,
    chapterSummary: defaultChapterSummary(),
    _contentSnapshot: 0
  };
  nv.outline.chapters.push(ch);
  nv.outline.activeChapterId = ch.id;
  nvRenderChapterList();
  nvRenderChapterEditor();
  nvAutoSave();
  window.TavoWorkspace?.focusText();
}

function nvSelectChapter(id) {
  if (!nv.outline.chapters.some(ch => ch.id === id)) return;
  nv.outline.activeChapterId = id;
  nvRenderChapterList();
  nvRenderChapterEditor();
  nvAutoSave(true);
  window.TavoWorkspace?.focusText();
}

function nvDeleteChapter(id) {
  if (!confirm('确定删除此章节？')) return;
  const idx = nv.outline.chapters.findIndex(c => c.id === id);
  if (idx >= 0) {
    nv.outline.chapters.splice(idx, 1);
    nvForgetChapterProjections(id, idx);
    if (nv.outline.activeChapterId === id) {
      nv.outline.activeChapterId = nv.outline.chapters.length > 0 ? nv.outline.chapters[0].id : null;
    }
    nvRenderChapterList();
    nvRenderChapterEditor();
    nvAutoSave();
  }
}

function nvRenderChapterList() {
  const container = document.getElementById('nvChapterList');
  if (!container) return;
  let html = '';
  nv.outline.chapters.forEach((ch, i) => {
    const isActive = ch.id === nv.outline.activeChapterId;
    const s = ch.chapterSummary;
    const hasSummary = s && (s.brief || s.plotPoints.length > 0 || s.characterStates.length > 0 || s.sceneChanges.length > 0);
    const isStale = hasSummary && _nvIsSummaryStale(ch);
    html += `<div class="nv-chapter-item ${isActive ? 'active' : ''}">
      <button type="button" class="nv-chapter-item-title" data-action="nv_selectChapter" data-id="${esc(ch.id)}"
              aria-current="${isActive ? 'true' : 'false'}" title="${esc(ch.title || '')}">${esc(ch.title || '第 ' + (i + 1) + ' 章')}</button>
      <div class="nv-chapter-item-actions">
        <button type="button" data-action="nv_generateSummary" data-id="${esc(ch.id)}" title="生成摘要" aria-label="生成摘要" class="nv-summary-gen-btn">✎</button>
        <button type="button" data-action="nv_toggleSummary" data-id="${esc(ch.id)}" title="展开或折叠摘要" aria-label="展开或折叠摘要" aria-expanded="false" class="nv-summary-toggle-btn">▾</button>
        <button type="button" data-action="nv_deleteChapter" data-id="${esc(ch.id)}" title="删除本章" aria-label="删除本章">×</button>
      </div>
    </div>
    <div class="nv-summary-panel hidden" id="nvSummary_${esc(ch.id)}">
      ${isStale ? '<div class="nv-summary-stale-hint">内容已变更，建议更新摘要</div>' : ''}
      ${hasSummary ? `
      <div class="nv-summary-section">
        <div class="nv-summary-label">简述</div>
        <div class="nv-summary-editable" contenteditable="true" data-summary-field="brief" data-id="${esc(ch.id)}">${esc(s.brief || '')}</div>
      </div>
      <div class="nv-summary-section">
        <div class="nv-summary-label">情节要点</div>
        <div class="nv-summary-editable" contenteditable="true" data-summary-field="plotPoints" data-id="${esc(ch.id)}">${esc(s.plotPoints.join('\n'))}</div>
        <div class="nv-summary-hint">每行一个要点</div>
      </div>
      <div class="nv-summary-section">
        <div class="nv-summary-label">人物状态</div>
        <div class="nv-summary-editable" contenteditable="true" data-summary-field="characterStates" data-id="${esc(ch.id)}">${esc(s.characterStates.join('\n'))}</div>
        <div class="nv-summary-hint">每行一个变化</div>
      </div>
      <div class="nv-summary-section">
        <div class="nv-summary-label">场景变化</div>
        <div class="nv-summary-editable" contenteditable="true" data-summary-field="sceneChanges" data-id="${esc(ch.id)}">${esc(s.sceneChanges.join('\n'))}</div>
        <div class="nv-summary-hint">每行一个变化</div>
      </div>` : '<div class="nv-summary-empty">用「生成摘要」提取本章要点。</div>'}
    </div>
    <div class="nv-chapter-synopsis-row ${isActive ? '' : 'hidden'}" id="nvSynopsisRow_${esc(ch.id)}">
      <div class="nv-summary-label">概要</div>
      <textarea class="nv-synopsis-inline" data-nv-inline-synopsis="${esc(ch.id)}" rows="3" aria-label="章节概要" placeholder="章节概要...">${esc(ch.synopsis || '')}</textarea>
    </div>`;
  });
  if (!html) html = '<p class="book-rail-note">你的章节会列在这里。</p>';
  container.innerHTML = html;

  // Bind contenteditable changes
  container.querySelectorAll('.nv-summary-editable').forEach(el => {
    el.addEventListener('input', () => {
      const ch = nv.outline.chapters.find(c => c.id === el.dataset.id);
      if (!ch) return;
      const field = el.dataset.summaryField;
      const text = el.innerText || '';
      if (field === 'brief') {
        ch.chapterSummary.brief = text;
      } else {
        ch.chapterSummary[field] = text.split('\n').map(s => s.trim()).filter(Boolean);
      }
      nvAutoSave();
    });
    // Prevent click from selecting chapter
    el.addEventListener('click', e => e.stopPropagation());
  });

  // Bind inline synopsis textareas
  container.querySelectorAll('[data-nv-inline-synopsis]').forEach(ta => {
    ta.addEventListener('input', () => {
      const ch = nv.outline.chapters.find(c => c.id === ta.dataset.nvInlineSynopsis);
      if (ch) { ch.synopsis = ta.value; nvAutoSave(); }
    });
    ta.addEventListener('click', e => e.stopPropagation());
  });
}

function nvToggleSummary(chapterId) {
  const panel = document.getElementById('nvSummary_' + chapterId);
  if (panel) {
    panel.classList.toggle('hidden');
    const btn = Array.from(document.querySelectorAll('[data-action="nv_toggleSummary"]')).find(el => el.dataset.id === chapterId);
    if (btn) {
      btn.setAttribute('aria-expanded', String(!panel.classList.contains('hidden')));
      btn.textContent = panel.classList.contains('hidden') ? '▾' : '▴';
    }
  }
}

function nvRenderStoryOverview() {
  const container = document.getElementById('nvStoryOverview');
  if (!container) return;
  const content = document.getElementById('nvStoryOverviewContent');
  if (!content) return;

  let html = '';
  nv.outline.chapters.forEach((ch, i) => {
    const s = ch.chapterSummary;
    const hasSummary = s && s.brief;
    html += `<button type="button" class="nv-overview-item" data-action="nv_selectChapter" data-id="${esc(ch.id)}">
      <span class="nv-overview-chapter">第${i + 1}章</span>
      <span class="nv-overview-title">${esc(ch.title || '')}</span>
      ${hasSummary ? '<span class="nv-overview-sep">—</span><span class="nv-overview-brief">' + esc(s.brief) + '</span>' : '<span class="nv-overview-empty">未生成摘要</span>'}
    </button>`;
  });
  if (!html) html = '<div style="color:var(--text-tertiary);font-size:11px;padding:4px 0">暂无章节</div>';
  content.innerHTML = html;
}


// ===== TYPOGRAPHY =====
const NV_TYPOGRAPHY_KEY = 'tavo-novelist-typography';
const NV_READING_THEMES = Object.freeze({
  light: Object.freeze({
    label: '浅色',
    canvas: '#F5F1EB',
    surface: '#FFFCF7',
    text: '#1F4A48',
    muted: '#536B65',
    border: '#D8C5A9',
    selection: '#EFE2D0',
    placeholder: '#7D8D86',
    accent: '#C9A87C'
  }),
  dark: Object.freeze({
    label: '深色',
    canvas: '#173735',
    surface: '#1F4A48',
    text: '#F5F1EB',
    muted: '#E2ECE8',
    border: '#C9A87C',
    selection: '#536B65',
    placeholder: '#D8C5A9',
    accent: '#C9A87C'
  })
});
const NV_READING_THEME_IDS = new Set(Object.keys(NV_READING_THEMES));

function nvLoadTypography() {
  try {
    const d = localStorage.getItem(NV_TYPOGRAPHY_KEY);
    return d ? JSON.parse(d) : {};
  } catch (e) { return {}; }
}

function nvSaveTypography(settings) {
  try { localStorage.setItem(NV_TYPOGRAPHY_KEY, JSON.stringify(settings)); } catch (e) {}
}

function nvResolveReadingTheme(settings) {
  if (NV_READING_THEME_IDS.has(settings.theme)) return settings.theme;
  if (settings.backgroundColor === '#1F4A48') return 'dark';
  if (settings.backgroundColor === '#F5F1EB' || !settings.backgroundColor) return 'light';
  return 'custom';
}

function nvApplyReadingTheme(settings, contentEl) {
  const editor = document.querySelector('.nv-chapter-editor');
  if (!editor || !contentEl) return 'light';
  const themeRoots = [document.getElementById('nvWorkspace'), editor].filter(Boolean);

  const themeId = nvResolveReadingTheme(settings);
  const theme = NV_READING_THEMES[themeId];
  const values = theme || {
    canvas: settings.backgroundColor || '',
    surface: settings.backgroundColor || '',
    text: settings.backgroundColor === '#1F4A48' ? '#F5F1EB' : '#1F4A48',
    muted: '',
    border: '#C9A87C',
    selection: '#EFE2D0',
    placeholder: '#7D8D86',
    accent: '#C9A87C'
  };

  themeRoots.forEach(root => {
    Object.entries(values).forEach(([key, value]) => {
      root.style.setProperty('--nv-reader-' + key, value);
    });
    root.dataset.readingTheme = themeId;
  });
  contentEl.style.backgroundColor = 'var(--nv-reader-surface)';
  contentEl.style.color = 'var(--nv-reader-text)';
  contentEl.style.borderColor = 'var(--nv-reader-border)';
  contentEl.style.caretColor = 'var(--nv-reader-text)';

  document.querySelectorAll('[data-action="nv_typoTheme"]').forEach(button => {
    const active = button.dataset.theme === themeId;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll('[data-action="nv_typoBg"]').forEach(button => {
    const active = themeId === 'custom' && button.dataset.bg === settings.backgroundColor;
    button.classList.toggle('active', active);
  });
  return themeId;
}

function nvApplyTypography() {
  const el = document.getElementById('nvChapterContent');
  if (!el) return;
  const s = nvLoadTypography();
  if (s.fontFamily) el.style.fontFamily = s.fontFamily;
  else el.style.fontFamily = '';
  if (s.fontSize) el.style.fontSize = s.fontSize + 'px';
  else el.style.fontSize = '';
  if (s.lineHeight) el.style.lineHeight = s.lineHeight;
  else el.style.lineHeight = '';
  if (s.letterSpacing) el.style.letterSpacing = s.letterSpacing + 'px';
  else el.style.letterSpacing = '';
  nvApplyReadingTheme(s, el);
  // Sync toolbar selects
  const fontSel = document.getElementById('nvTypoFont');
  const sizeSel = document.getElementById('nvTypoSize');
  const lhSel = document.getElementById('nvTypoLineHeight');
  const lsSel = document.getElementById('nvTypoLetterSpacing');
  if (fontSel && s.fontFamily) fontSel.value = s.fontFamily;
  if (sizeSel && s.fontSize) sizeSel.value = s.fontSize;
  if (lhSel && s.lineHeight) lhSel.value = s.lineHeight;
  if (lsSel && s.letterSpacing) lsSel.value = s.letterSpacing;
}

function nvChangeTypography(prop, value) {
  const s = nvLoadTypography();
  if (prop === 'theme') {
    if (NV_READING_THEME_IDS.has(value)) {
      s.theme = value;
      s.backgroundColor = '';
    }
  } else if (prop === 'backgroundColor') {
    s.backgroundColor = value || '';
    s.theme = '';
  } else {
    s[prop] = value || '';
  }
  nvSaveTypography(s);
  nvApplyTypography();
}

// ===== TF-IDF VECTOR STORE FOR LONG MEMORY =====
const NV_STOP_WORDS = new Set([
  '的','了','是','在','我','有','和','就','不','人','都','一','上','也','很','到','说','要','去','你',
  '会','着','没有','看','好','自己','这','他','她','它','们','那','被','从','把','让','给','对','又','能',
  '还','但','已','只','而','与','或','可','为','因','所','等','之','中','更','没','什么','不是','可以','这个',
  '那个','一个','虽然','因为','所以','如果','那么','就是','已经','可能','应该','需要','知道','时候','怎么',
  '什么','这样','那样','这里','那里','过来','出去','起来','下来','上去','出来','下去','回来','过去','过来'
]);

const _tfidf = {
  tokenize(text) {
    return (text || '').toLowerCase()
      .replace(/[^一-鿿\w\s]/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .split(/\s+/)
      .filter(t => t.length >= 2 && !NV_STOP_WORDS.has(t));
  },

  buildIdf(docs) {
    const df = new Map();
    const n = docs.length;
    docs.forEach(text => {
      const seen = new Set(this.tokenize(text));
      seen.forEach(term => { df.set(term, (df.get(term) || 0) + 1); });
    });
    const idf = new Map();
    df.forEach((freq, term) => { idf.set(term, Math.log((n + 1) / (freq + 1)) + 1); });
    return idf;
  },

  vectorize(text, idfMap) {
    const tokens = this.tokenize(text);
    const tf = new Map();
    tokens.forEach(t => { tf.set(t, (tf.get(t) || 0) + 1); });
    const maxTf = Math.max(1, ...tf.values());
    const vec = new Map();
    tf.forEach((freq, term) => {
      const idf = idfMap.get(term) || 1;
      vec.set(term, (freq / maxTf) * idf);
    });
    return vec;
  },

  cosineSim(va, vb) {
    let dot = 0, na = 0, nb = 0;
    va.forEach((v, k) => {
      na += v * v;
      if (vb.has(k)) dot += v * vb.get(k);
    });
    vb.forEach(v => { nb += v * v; });
    const denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom > 0 ? dot / denom : 0;
  },

  buildIndex() {
    const chapters = nv.outline.chapters;
    const docs = [];
    const indices = [];
    chapters.forEach((ch, i) => {
      if (ch.memorySummary) {
        docs.push(ch.memorySummary);
        indices.push(i);
      }
    });
    if (docs.length === 0) { nv._memoryIndex = null; return; }
    const idfMap = this.buildIdf(docs);
    const vectors = docs.map(d => this.vectorize(d, idfMap));
    nv._memoryIndex = { indices, vectors, idfMap };
  },

  query(contextText, topK) {
    if (!nv._memoryIndex) return [];
    const { indices, vectors, idfMap } = nv._memoryIndex;
    const qVec = this.vectorize(contextText, idfMap);
    const scored = indices.map((idx, i) => ({
      chapterIdx: idx,
      summary: nv.outline.chapters[idx].memorySummary,
      similarity: this.cosineSim(qVec, vectors[i])
    }));
    scored.sort((a, b) => b.similarity - a.similarity);
    return scored.slice(0, topK);
  }
};

// ===== LONG MEMORY (TF-IDF based) =====

function nvBuildLongMemoryContext(targetPosition) {
  const chapters = nv.outline.chapters;
  const activeIdx = nvTargetPosition(targetPosition);
  if (activeIdx <= 0) return '';

  // Build query from current context
  let queryText = '';
  const activeCh = chapters[activeIdx];
  if (activeCh?.synopsis) queryText += activeCh.synopsis + '\n';
  if (activeCh?.content) queryText += activeCh.content.substring(0, 500) + '\n';
  nv.resources.characters.filter(c => c.enabled).forEach(c => { queryText += c.name + ' '; });

  if (!queryText.trim()) return '';

  // Ensure index is built
  if (!nv._memoryIndex) _tfidf.buildIndex();
  if (!nv._memoryIndex) return '';

  const topK = nv.longMemoryConfig.topK || 10;
  const results = _tfidf.query(queryText, topK);
  const filtered = results.filter(r => r.chapterIdx < activeIdx);
  if (filtered.length === 0) return '';

  return filtered.map(r => {
    const ch = chapters[r.chapterIdx];
    return '第' + (r.chapterIdx + 1) + '章「' + ch.title + '」摘要：' + ch.memorySummary;
  }).join('\n');
}

async function nvGenerateChapterSummary(chapterId) {
  const ch = nv.outline.chapters.find(c => c.id === chapterId);
  if (!ch || !ch.content || ch.content.length < 50) return;
  const sourceText = ch.content, owner = nv;

  const config = nv.longMemoryConfig;
  const targetLen = config.perChapterLength || 200;

  const messages = [
    { role: 'system', content: '你是一个小说编辑助手。请生成一段简洁的小说情节摘要。' },
    { role: 'user', content: '请用' + targetLen + '字总结以下章节的核心情节、人物变化和关键事件，保留重要的人名、地名、物品名。\n\n' + ch.content }
  ];

  try {
    const result = await nvCallLLM(messages, Math.max(targetLen * 2, 500), '章节摘要');
    if (!result || owner !== nv || !nv.outline.chapters.includes(ch) || sourceText !== ch.content) return;

    ch.memorySummary = result.trim();
    nvAutoSave();
    _tfidf.buildIndex();
    nvRenderLongMemories();
    window.showToast?.('记忆摘要已生成：' + ch.title, 'success');
  } catch (e) {
    window.showToast?.('记忆摘要生成失败: ' + e.message, 'error');
  }
}

function nvRenderLongMemories() {
  const container = document.getElementById('nvLongMemoryList');
  if (!container) return;

  const chapters = nv.outline.chapters;
  const withSummary = chapters.map((ch, i) => ({ ch, idx: i })).filter(x => x.ch.memorySummary);

  let html = '';
  if (withSummary.length === 0) {
    html = '<div class="nv-longmem-empty">暂无记忆摘要（应用编辑后自动生成）</div>';
  } else {
    withSummary.forEach(({ ch, idx }) => {
      html += '<div class="nv-longmem-item">'
        + '<div class="nv-longmem-header">'
        + '<span class="nv-longmem-range">第' + (idx + 1) + '章「' + esc(ch.title) + '」</span>'
        + '<div class="nv-longmem-actions">'
        + '<button data-action="nv_deleteLongMemory" data-idx="' + idx + '" title="删除">✕</button>'
        + '</div></div>'
        + '<div class="nv-longmem-summary">' + esc(ch.memorySummary || '（空）') + '</div>'
        + '</div>';
    });
  }
  container.innerHTML = html;
}

function nvDeleteLongMemory(idx) {
  const ch = nv.outline.chapters[idx];
  if (ch) {
    delete ch.memorySummary;
    _tfidf.buildIndex();
    nvRenderLongMemories();
    nvAutoSave();
  }
}

async function nvGenerateAllLongMemories() {
  const chapters = nv.outline.chapters;
  let count = 0;
  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    if (ch.content && ch.content.length >= 50 && !ch.memorySummary) {
      await nvGenerateChapterSummary(ch.id);
      count++;
    }
  }
  window.showToast?.('已生成 ' + count + ' 个记忆摘要', 'success');
}

function nvRenderChapterEditor() {
  const emptyEl = document.getElementById('nvEditorEmpty');
  const activeEl = document.getElementById('nvEditorActive');
  const ch = nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);

  if (!ch) {
    const begin = document.getElementById('novelStart');
    const heading = document.getElementById('novelStartTitle');
    if (begin) begin.textContent = nv.outline.chapters.length ? '打开第一章' : '创建第一章';
    if (heading) heading.textContent = nv.outline.chapters.length ? '选择一章，继续动笔' : '从第一章开始';
    const add = document.getElementById('addBookChapter');
    add?.classList.toggle('hidden', !nv.outline.chapters.length);
    emptyEl?.classList.remove('hidden');
    activeEl?.classList.add('hidden');
    return;
  }

  document.getElementById('addBookChapter')?.classList.remove('hidden');
  emptyEl?.classList.add('hidden');
  activeEl?.classList.remove('hidden');

  const titleEl = document.getElementById('nvChapterTitle');
  const contentEl = document.getElementById('nvChapterContent');
  const wordCountEl = document.getElementById('nvWordCount');

  if (titleEl) titleEl.value = ch.title || '';
  if (contentEl) contentEl.value = ch.content || '';
  if (wordCountEl) wordCountEl.textContent = (ch.content || '').length + ' 字';

  nvRenderChapterStatus(ch);
}

function nvRenderChapterStatus(ch) {
  const button = document.getElementById('nvMarkFinal');
  if (button) button.disabled = ch.status === 'final' || !ch.content?.trim();
  const statusEl = document.getElementById('nvChapterStatus');
  if (statusEl) {
    const labels = { planned: '计划', draft: '草稿', revised: '修订', final: '定稿' };
    statusEl.textContent = labels[ch.status] || '计划';
    statusEl.className = 'nv-status-badge ' + ch.status;
  }
}

// ===== FREEFORM MODE =====
function nvRenderFreeform() {
  const container = document.getElementById('nvFreeformContent');
  if (!container) return;

  let html = '';
  if (nv.freeform.segments.length === 0) {
    html = '<div class="book-free-begin"><h2>先写一段，不必列大纲</h2><p>在下方输入正文后点「加入正文」，或给 AI 一句续写提示。</p></div>';
  }

  nv.freeform.segments.forEach((seg, i) => {
    const typeLabel = { seed: '起始', generated: 'AI 生成', user: '用户', steer: '引导' }[seg.type] || '文本';
    html += `<div class="nv-segment ${esc(['seed', 'generated', 'user', 'steer'].includes(seg.type) ? seg.type : 'text')}">
      <div class="nv-segment-label">${esc(typeLabel)}</div>
      <div class="nv-segment-text">${esc(seg.content || '')}</div>
      <div class="nv-segment-actions">
        <button data-action="nv_editSegment" data-idx="${i}">编辑</button>
        <button data-action="nv_deleteSegment" data-idx="${i}">删除</button>
      </div>
    </div>`;
  });

  container.innerHTML = html;
}

async function nvFreeformAddUser() {
  const input = document.getElementById('nvSteerInput');
  const text = input?.value || await nvPrompt('输入正文：');
  if (!text?.trim()) return;
  if (input) input.value = '';
  delete nv.ui.freeformDraft;
  nv.freeform.segments.push({ id: uid(), type: 'user', content: text, wordCount: text.length });
  nvRenderFreeform();
  nvAutoSave();
  const container = document.getElementById('nvFreeformContent');
  if (container) container.scrollTop = container.scrollHeight;
  input?.focus();
}

// ===== WORLD INFO MATCHING (SillyTavern-aligned) =====
function nvMatchWorldInfoEntries(targetPosition, wbBudget = Number.MAX_SAFE_INTEGER) {
  const config = nv.contextConfig;
  if (!config.includeResources) return { beforeChar: '', afterChar: '' };

  // Build scan text: character names + synopsis + current content + previous content + freeform
  let scanText = '';
  nv.resources.characters.filter(c => nvIsResourceEnabled(c)).forEach(c => { scanText += c.name + ' '; });
  const activeCh = nv.outline.chapters[nvTargetPosition(targetPosition)];
  if (activeCh?.synopsis) scanText += '\n' + activeCh.synopsis;
  if (activeCh?.content) scanText += '\n' + activeCh.content;
  const prevContent = nvGetPreviousContent({ targetPosition });
  if (prevContent) scanText += '\n' + prevContent;
  if (nv.meta.mode !== 'outline') {
    nv.freeform.segments.forEach(seg => { scanText += '\n' + (seg.content || ''); });
  }
  const scanLower = scanText.toLowerCase();

  // Collect and classify entries
  const constantEntries = [];
  const matchedEntries = [];

  nv.resources.worldBooks.filter(wb => nvIsResourceEnabled(wb)).forEach(wb => {
    wb.entries.forEach(e => {
      if (e.enabled === false) return;

      if (e.constant) {
        constantEntries.push(e);
        return;
      }

      // Keyword matching
      const keys = e.keys;
      if (!Array.isArray(keys) || keys.length === 0) return;

      const caseSensitive = e.case_sensitive || false;
      const scanSource = caseSensitive ? scanText : scanLower;

      const primaryMatch = keys.some(k => {
        const kw = (k || '').trim();
        if (!kw) return false;
        const target = caseSensitive ? kw : kw.toLowerCase();
        return scanSource.includes(target);
      });
      if (!primaryMatch) return;

      // Selective logic: secondary keys must also match
      if (e.selective && Array.isArray(e.secondary_keys) && e.secondary_keys.length > 0) {
        const secondaryMatch = e.secondary_keys.some(k => {
          const kw = (k || '').trim();
          if (!kw) return false;
          const target = caseSensitive ? kw : kw.toLowerCase();
          return scanSource.includes(target);
        });
        if (!secondaryMatch) return;
      }

      matchedEntries.push(e);
    });
  });

  // Sort by insertion_order descending (higher = higher priority)
  const sortByOrder = (a, b) => (b.insertion_order || 100) - (a.insertion_order || 100);
  constantEntries.sort(sortByOrder);
  matchedEntries.sort(sortByOrder);

  // Split by position and apply budget
  const beforeEntries = [];
  const afterEntries = [];
  let usedBudget = 0;

  const tryAddEntry = (entry) => {
    const len = nvEstimateTokens(entry.content || '');
    if (usedBudget + len > wbBudget) return false;
    usedBudget += len;
    if (entry.position === 'before_char') {
      beforeEntries.push(entry.content);
    } else {
      afterEntries.push(entry.content);
    }
    return true;
  };

  // Constant entries first (highest priority), then matched
  constantEntries.forEach(tryAddEntry);
  matchedEntries.forEach(tryAddEntry);

  return {
    beforeChar: beforeEntries.join('\n'),
    afterChar: afterEntries.join('\n')
  };
}

// ===== CONTEXT PRESET HELPERS =====
/** 仅来自 AI 设置：手工填写或 Provider/内置表识别结果。不包含小说预设套用。 */
function nvGetDetectedModelContextTokens() {
  const config = window.getLLMConfig?.() || {};
  const context = config.contextWindow || {};
  if (context.mode === 'manual') {
    const manual = Number(context.manualTokens);
    return Number.isFinite(manual) && manual >= 16000 ? Math.floor(manual) : null;
  }
  const detected = Number(context.detectedTokens);
  return Number.isFinite(detected) && detected >= 16000 ? Math.floor(detected) : null;
}

/**
 * 有效模型上下文：识别值优先；识别失败时回退到用户点选预设后写入的 resolved 值，
 * 或当前已选手动预设（200k/512k/1m）的声明窗口。auto 不会静默回退。
 */
function nvGetModelContextTokens() {
  const detected = nvGetDetectedModelContextTokens();
  if (detected) return detected;

  const resolved = Number(nv.contextConfig?.resolvedModelContextTokens);
  if (Number.isFinite(resolved) && resolved >= 16000) return Math.floor(resolved);

  const quick = nv.contextConfig?.quickPreset;
  if (quick && ['200k', '512k', '1m'].includes(quick)) {
    const fromPreset = nvGetContextPlanner()?.CONTEXT_PRESETS?.[quick]?.modelContextTokens;
    if (fromPreset) return fromPreset;
  }
  return null;
}

function nvGetContextPlanner() {
  return window.TavoContextPlanner || null;
}

// ===== 连续性框架模块访问器 =====
// 这些模块都是 UMD 纯函数模块，缺失时相关功能降级但不报错。
function nvGetStoryMemory() { return window.TavoStoryMemory || null; }
function nvGetCanon() { return window.TavoCanon || null; }
function nvGetStyleAnalytics() { return window.TavoStyleAnalytics || null; }
function nvGetQualityGates() { return window.TavoQualityGates || null; }
function nvGetRepairPatch() { return window.TavoRepairPatch || null; }
function nvGetElasticBudget() { return window.TavoElasticBudget || null; }
function nvGetBatchTool() { return window.TavoBatch || null; }
function nvGetGovernor() { return window.TavoGovernor || null; }
function nvGetDigest() { return window.TavoDigest || null; }

// 章节位置：按大纲顺序取序号（自由续写模式用片段序号）。
function nvChapterPosition(chapterId) {
  const index = nv.outline.chapters.findIndex(c => c.id === chapterId);
  return index >= 0 ? index : -1;
}

// 有字的草稿仍可手动编辑，不是可供批量绑定的正式源。
function nvFinalizedChapters() {
  return nv.outline.chapters.filter(c => (c.content || '').trim() && c.status === 'final');
}

function nvTargetPosition(requested) {
  if (Number.isSafeInteger(requested) && requested >= 0) return Math.min(requested, nv.outline.chapters.length);
  if (nv.meta.mode === 'freeform') return nv.outline.chapters.length;
  return Math.max(0, nvChapterPosition(nv.outline.activeChapterId));
}

function nvBuildCurrentContextPlan(maxOutputTokens, source = {}) {
  const planner = nvGetContextPlanner();
  if (!planner) return null;
  const detectedTokens = nvGetDetectedModelContextTokens();
  const quick = nv.contextConfig.quickPreset || 'auto';
  const requestedPreset = quick === 'auto'
    ? (detectedTokens ? planner.resolveQuickPreset(detectedTokens) : null)
    : (quick === 'custom' ? 'custom-safe' : quick);

  // auto 且未识别：绝不静默套用
  if (quick === 'auto' && !detectedTokens) {
    return planner.buildContextPlan({ maxContextTokens: null, maxOutputTokens });
  }

  // 有效窗口：识别值 > 手选预设声明值 > 项目内已套用的 resolved
  const resolved = Number(nv.contextConfig.resolvedModelContextTokens);
  const effectiveTokens = detectedTokens
    || planner.CONTEXT_PRESETS[requestedPreset]?.modelContextTokens
    || (Number.isFinite(resolved) && resolved >= 16000 ? Math.floor(resolved) : null);

  if (!effectiveTokens) {
    return planner.buildContextPlan({ maxContextTokens: null, maxOutputTokens });
  }

  const elasticMode = nv.contextConfig.elasticAllocation === true;
  // 弹性模式下，只有「高级模式」里用户亲手设的预算才算硬上限；
  // 预设自动写入的 tokenBudgets 只是软目标，不能锁死自适应。
  const budgetInput = elasticMode
    ? (nv.contextConfig.configMode === 'advanced' ? (nv.contextConfig.tokenBudgets || undefined) : undefined)
    : (nv.contextConfig.tokenBudgets || undefined);

  return planner.buildContextPlan({
    maxContextTokens: effectiveTokens,
    preset: requestedPreset || 'custom-safe',
    maxOutputTokens,
    budgets: budgetInput,
    allocationMode: elasticMode ? 'elastic' : 'ratio',
    contentHints: elasticMode ? nvBuildContextContentHints(source) : undefined
  });
}

// Shared prefix material is measured once. Empty categories request zero instead of a guessed share.
function nvBuildContextContentHints(source) {
  const blocks = source.blocks || nvBuildContinuityBlocks(source.targetPosition);
  const hints = { storyMemory: 0, canonFacts: 0, styleProfile: 0, summary: 0, longMemory: 0,
    notes: 0, characters: 0, worldBooks: 0, preset: 0 };
  for (const block of blocks) hints[block.kind] = nvEstimateTokens(block.content);
  const summary = source.summary ?? nvBuildSummaryContext(source.targetPosition);
  if (summary) hints.summary = nvEstimateTokens('以下是故事进展概要：\n\n' + summary);
  const longMemory = source.longMemory ?? nvBuildLongMemoryContext(source.targetPosition);
  if (longMemory) hints.longMemory = nvEstimateTokens('【长记忆摘要】\n' + longMemory);
  const preset = nv.resources.presets.find(p => p.id === nv.ui.activePresetId);
  if (preset) hints.preset = nvEstimateTokens([preset.systemPrompt, preset.writingStyle, preset.instructions].filter(Boolean).join('\n')) + 30;
  if (nv.contextConfig.includeResources) {
    const wb = source.worldInfo || nvMatchWorldInfoEntries(source.targetPosition);
    if (wb.beforeChar || wb.afterChar) hints.worldBooks = nvEstimateTokens(wb.beforeChar + wb.afterChar) + 32;
    for (const c of nv.resources.characters.filter(nvIsResourceEnabled)) {
      hints.characters += nvEstimateTokens([c.name, c.description, c.personality, c.mes_example].filter(Boolean).join('\n')) + 40;
    }
    for (const n of nvGetCandidateNotes()) if (n.content) hints.notes += nvEstimateTokens(n.content) + 20;
  }
  return hints;
}

function nvApplyQuickPreset(preset, options = {}) {
  const planner = nvGetContextPlanner();
  if (!planner) return null;
  const detectedTokens = nvGetDetectedModelContextTokens();
  if (preset === 'auto') {
    nv.contextConfig.quickPreset = 'auto';
    nv.contextConfig.autoManaged = true;
  } else {
    nv.contextConfig.quickPreset = ['200k', '512k', '1m'].includes(preset) ? preset : 'custom';
    nv.contextConfig.autoManaged = false;
  }
  const actualPreset = preset === 'auto'
    ? (detectedTokens ? planner.resolveQuickPreset(detectedTokens) : null)
    : (preset === 'custom' ? 'custom-safe' : preset);

  // 自动匹配且模型未识别：保持未知，不静默套用
  if (!detectedTokens && preset === 'auto') {
    nv.contextConfig.resolvedPreset = null;
    nv.contextConfig.resolvedModelContextTokens = null;
    nv.contextConfig.resolutionSource = 'unknown';
    return null;
  }

  // 手选 200k/512k/1m 时即使未识别也允许套用；custom 无识别则无法定硬上限
  const knownPresetTokens = actualPreset && planner.CONTEXT_PRESETS[actualPreset]
    ? planner.CONTEXT_PRESETS[actualPreset].modelContextTokens
    : null;
  const maxContextTokens = detectedTokens || knownPresetTokens;
  if (!maxContextTokens) {
    nv.contextConfig.resolvedPreset = null;
    nv.contextConfig.resolvedModelContextTokens = null;
    nv.contextConfig.resolutionSource = 'unknown';
    return null;
  }

  const plan = planner.buildContextPlan({
    maxContextTokens: detectedTokens,
    preset: actualPreset || 'custom-safe',
    maxOutputTokens: options.maxOutputTokens || 4000
  });
  nv.contextConfig.resolvedPreset = plan.preset || actualPreset || null;
  nv.contextConfig.resolvedModelContextTokens = plan.modelContextTokens || maxContextTokens;
  nv.contextConfig.resolutionSource = preset === 'auto'
    ? '自动匹配'
    : (detectedTokens ? '手工选择' : '预设套用');
  nv.contextConfig.tokenBudgets = plan.budgets;
  nv.contextConfig.configMode = preset === 'custom' ? 'advanced' : 'simple';
  if (preset !== 'custom') {
    if (plan.defaults.strategy) nv.contextConfig.strategy = plan.defaults.strategy;
    if (plan.defaults.memoryTopK) nv.longMemoryConfig.topK = plan.defaults.memoryTopK;
    if (plan.defaults.noteRetrievalTopK) nv.noteConfig.retrievalTopK = plan.defaults.noteRetrievalTopK;
    if (plan.defaults.noteFragmentChars) nv.noteConfig.retrievalFragmentChars = plan.defaults.noteFragmentChars;
  }
  return plan;
}

function nvSyncAutoContextPreset() {
  if (nv.contextConfig.configMode === 'advanced' || nv.contextConfig.autoManaged !== true || nv.contextConfig.quickPreset !== 'auto') return null;
  const maxContextTokens = nvGetDetectedModelContextTokens();
  if (!maxContextTokens) return null;
  return nvApplyQuickPreset('auto');
}

function nvGetContextBudget(kind, fallback) {
  const tokenBudgets = nv.contextConfig.tokenBudgets;
  const value = tokenBudgets && Number(tokenBudgets[kind]);
  if (Number.isFinite(value) && value >= 0) return Math.floor(value);
  // resourceBudgets is legacy character data, never a token budget.
  return fallback;
}

// ===== NOTE MODES =====
function nvGetNoteEngine() {
  return window.TavoNoteEngine || null;
}

function nvGetCandidateNotes() {
  const enabled = (nv.resources.notes || []).filter(note => nvIsResourceEnabled(note));
  const selected = Array.isArray(nv.noteConfig?.enabledNoteIds) ? nv.noteConfig.enabledNoteIds : [];
  if (!selected.length) return enabled;
  const selectedSet = new Set(selected.map(String));
  return enabled.filter(note => selectedSet.has(String(note.id)));
}

function nvClearNoteRetrievalCache() {
  nvNoteRetrievalCache.clear();
}

function nvTouchNoteConfig() {
  if (!nv.noteConfig) nv.noteConfig = nvGetNoteEngine()?.normalizeNoteConfig?.(null) || defaultState().noteConfig;
  nv.noteConfig.updatedAt = Date.now();
  nvClearNoteRetrievalCache();
}

function nvGetNoteProfile(note) {
  const engine = nvGetNoteEngine();
  const cached = nv.noteStyleProfiles?.[String(note.id)];
  if (!engine || !cached) return null;
  const currentHash = engine.computeNoteSourceHash(note.content || '');
  if (cached.sourceHash !== currentHash || !cached.profileText) return null;
  return { ...cached, profileJson: engine.normalizeStyleProfileMap({ [note.id]: cached })[String(note.id)]?.profileJson || cached.profileJson };
}

async function nvAnalyzeNoteStyle(note) {
  const engine = nvGetNoteEngine();
  const content = String(note?.content || '').trim();
  if (!engine || !content) throw new Error('笔记内容为空，无法分析风格');
  const result = await nvCallLLM([
    {
      role: 'system',
      content: '你是文学风格分析专家。分析以下文本的写作风格，从五个维度提取特征：句式结构、语气与情感倾向、常用词汇与搭配、角色设定（叙述视角/口吻/身份）、叙事节奏。每个维度给出具体、可操作的描述，便于另一作者据此仿写。只返回 JSON，格式如下：{"sentence_structure":"...","tone_emotion":"...","vocabulary":"...","character_voice":"...","narrative_rhythm":"..."}'
    },
    { role: 'user', content: content.slice(0, 50000) }
  ], 2000, '风格分析', { temperature: 0.4, responseFormat: { type: 'json_object' } });
  const profileJson = engine.parseStyleProfile(result || '');
  if (!profileJson) throw new Error('风格画像 JSON 无效');
  const profileText = engine.mergeStyleProfiles([{ profileJson }], { sentence_structure: 2, tone_emotion: 2, vocabulary: 2, character_voice: 2, narrative_rhythm: 2 });
  if (!profileText) throw new Error('风格画像为空');
  const profile = {
    noteId: String(note.id),
    profileText,
    profileJson,
    analyzedAt: Date.now(),
    sourceHash: engine.computeNoteSourceHash(content)
  };
  nv.noteStyleProfiles[String(note.id)] = profile;
  return profile;
}

async function nvGetOrAnalyzeNoteStyle(note, force = false, options = {}) {
  if (!force) {
    const cached = nvGetNoteProfile(note);
    if (cached) return cached;
  }
  if (options.preview) return nvGetNoteProfile(note);
  return nvAnalyzeNoteStyle(note);
}

async function nvBuildStyleNoteContext(maxTokens, options = {}) {
  const engine = nvGetNoteEngine();
  const candidates = nvGetCandidateNotes();
  const weights = nv.noteConfig?.styleWeights || {};
  const enabledWeight = Object.values(weights).some(value => Number(value) > 0);
  const traceBase = { kind: 'note', mode: 'style', sourceId: null, title: '风格画像（仿写）', estimatedTokens: 0, included: false, clipped: false, preview: '' };
  if (!engine || !candidates.length || !enabledWeight) {
    return { text: '', profiles: [], trace: [{ ...traceBase, reason: !enabledWeight ? '仿写模式：所有风格维度已关闭' : '仿写模式：没有可用候选笔记' }] };
  }
  const results = await Promise.allSettled(candidates.map(note => nvGetOrAnalyzeNoteStyle(note, options.force === true, options)));
  const profiles = results.filter(result => result.status === 'fulfilled' && result.value).map(result => result.value);
  const failed = results.length - profiles.length;
  const text = engine.buildStyleContextText(profiles, weights);
  if (!text) {
    return { text: '', profiles, trace: [{ ...traceBase, reason: `仿写模式：${profiles.length}/${candidates.length} 篇画像可用，无有效维度` }] };
  }
  const clipped = nvGetContextPlanner()?.clipTextToTokenBudget(text, maxTokens, nvEstimateTokens) || { text, estimatedTokens: nvEstimateTokens(text), clipped: false };
  return {
    text: clipped.text,
    profiles,
    trace: [{
      ...traceBase,
      reason: `仿写模式：${profiles.length}/${candidates.length} 篇笔记联合风格${failed ? `（${failed} 篇失败）` : ''}`,
      estimatedTokens: clipped.estimatedTokens,
      included: Boolean(clipped.text),
      clipped: Boolean(clipped.clipped),
      preview: clipped.text.slice(0, 500)
    }]
  };
}

function nvBuildNoteRetrievalQuery(userPrompt, targetPosition) {
  const active = nv.outline.chapters[nvTargetPosition(targetPosition)];
  const previous = nvGetPreviousContent({ targetPosition, maxTokens: 300, strategy: nv.contextConfig.strategy });
  return {
    chapterTitle: active?.title || '',
    chapterSynopsis: active?.synopsis || '',
    previousEnding: String(previous || '').slice(-500),
    userPrompt: String(userPrompt || '')
  };
}

function nvNoteRetrievalCacheKey(query, candidates, fragmentChars) {
  const engine = nvGetNoteEngine();
  if (engine?.buildNoteRetrievalCacheKey) {
    return engine.buildNoteRetrievalCacheKey({
      project: nv.meta.projectName || 'novel',
      notes: (candidates || []).map(note => ({
        id: String(note.id),
        hash: engine.computeNoteSourceHash?.(note.content || '') || ''
      })),
      updatedAt: nv.noteConfig?.updatedAt || null,
      query,
      fragmentChars
    });
  }
  // Fallback: still normalize query shape if pure helper is unavailable
  const safeQuery = {
    chapterTitle: query?.chapterTitle || '',
    chapterSynopsis: query?.chapterSynopsis || '',
    previousEnding: String(query?.previousEnding || '').slice(-500),
    userPrompt: String(query?.userPrompt || '')
  };
  return JSON.stringify({
    project: nv.meta.projectName || 'novel',
    notes: (candidates || []).map(note => ({ id: String(note.id), hash: '' })),
    updatedAt: nv.noteConfig?.updatedAt || null,
    query: safeQuery,
    fragmentChars
  });
}

function nvCacheNoteRetrieval(key, value) {
  if (nvNoteRetrievalCache.has(key)) nvNoteRetrievalCache.delete(key);
  nvNoteRetrievalCache.set(key, value);
  while (nvNoteRetrievalCache.size > NV_NOTE_RETRIEVAL_CACHE_MAX) nvNoteRetrievalCache.delete(nvNoteRetrievalCache.keys().next().value);
}

async function nvRetrieveNoteFragments(query, options = {}) {
  const engine = nvGetNoteEngine();
  const candidates = nvGetCandidateNotes();
  const topK = Math.max(1, Math.min(20, Number(nv.noteConfig?.retrievalTopK) || 5));
  const fragmentChars = Math.max(200, Math.min(4000, Number(nv.noteConfig?.retrievalFragmentChars) || 1000));
  if (!engine || !candidates.length) return { fragments: [], fallback: false, candidates: [], reason: '资料库模式：没有可用候选笔记' };
  const key = nvNoteRetrievalCacheKey(query, candidates, fragmentChars);
  const cached = nvNoteRetrievalCache.get(key);
  if (cached) return { ...cached, fragments: cached.fragments.slice(0, topK) };
  const prefiltered = engine.prefilterNoteFragments(candidates, query, fragmentChars);
  if (!prefiltered.length) return { fragments: [], fallback: false, candidates: prefiltered, reason: '资料库模式：本地关键词未命中' };
  let fragments = [];
  let fallback = false;
  if (!options.preview && typeof window.callLLM === 'function') {
    const fragmentText = prefiltered.map(candidate => candidate.fragments.map((fragment, index) => `[笔记${candidate.noteId}「${candidate.noteTitle}」片段${index + 1}] ${fragment}`).join('\n')).join('\n\n');
    try {
      const result = await nvCallLLM([
        { role: 'system', content: '你是写作素材检索助手。根据当前章节的生成需求，从提供的笔记片段中选择最相关、最值得引用的片段。只返回 JSON，不要解释。' },
        { role: 'user', content: `当前章节标题：${query.chapterTitle}\n章节概要：${query.chapterSynopsis}\n前文结尾：${query.previousEnding}\n本次生成指令：${query.userPrompt}\n\n可选笔记片段：\n${fragmentText}\n\n返回格式：{"selected":[{"noteId":"id","noteTitle":"标题","fragment":"原文片段","relevance":"相关性说明"}]}，最多返回 10 条。` }
      ], 2000, '资料库检索', { temperature: 0.3, responseFormat: { type: 'json_object' } });
      const parsed = JSON.parse(String(result || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, ''));
      fragments = engine.validateRetrievedFragments(parsed.selected, prefiltered, 10);
      if (!fragments.length) throw new Error('检索结果为空');
    } catch (_) {
      fallback = true;
    }
  } else if (!options.preview) {
    fallback = true;
  }
  if (fallback || options.preview) {
    fragments = prefiltered.slice(0, 10).map(candidate => ({ noteId: String(candidate.noteId), noteTitle: candidate.noteTitle, fragment: candidate.fragments[0] || '', relevance: '关键词匹配回退' }));
  }
  const value = { fragments, fallback, candidates: prefiltered, reason: fallback ? '资料库模式：检索服务失败，已使用本地关键词匹配' : `资料库模式：本地预筛 ${prefiltered.length} 篇` };
  nvCacheNoteRetrieval(key, value);
  return { ...value, fragments: fragments.slice(0, topK) };
}

async function nvBuildRetrievedNoteContext(maxTokens, query, options = {}) {
  const engine = nvGetNoteEngine();
  const result = await nvRetrieveNoteFragments(query || nvBuildNoteRetrievalQuery(options.userPrompt), options);
  const rawText = engine?.buildRetrievalContextText?.(result.fragments) || '';
  const clipped = nvGetContextPlanner()?.clipTextToTokenBudget(rawText, maxTokens, nvEstimateTokens) || { text: rawText, estimatedTokens: nvEstimateTokens(rawText), clipped: false };
  return {
    text: clipped.text,
    fragments: result.fragments,
    trace: [{
      kind: 'note', mode: 'retrieval', sourceId: null, title: '资料库检索',
      reason: result.reason + (result.fallback ? '（fallback）' : ''),
      estimatedTokens: clipped.estimatedTokens, included: Boolean(clipped.text), clipped: Boolean(clipped.clipped),
      preview: clipped.text.slice(0, 500),
      sources: result.fragments.map(fragment => ({ noteId: fragment.noteId, noteTitle: fragment.noteTitle }))
    }]
  };
}

// ===== CONTEXT BUILDER (SillyTavern-aligned message structure) =====
function nvBuildBaseContext(options = {}) {
  nvSyncAutoContextPreset();
  const config = nv.contextConfig;
  const includeNotes = options.includeNotes !== false;
  const categoryBudgets = options.budgets || {};
  const messages = [];
  const budgets = {
    characters: nvGetContextBudget('characters', 50000),
    worldBooks: nvGetContextBudget('worldBooks', 50000),
    notes: nvGetContextBudget('notes', 30000),
    preset: nvGetContextBudget('preset', 10000),
    longMemory: nvGetContextBudget('longMemory', 30000),
    ...categoryBudgets
  };

  // --- Message 0: System prompt + long memory ---
  const preset = nv.resources.presets.find(p => p.id === nv.ui.activePresetId);
  let systemPrompt = preset?.systemPrompt || '';
  if (preset?.writingStyle) systemPrompt += '\n\n写作风格：' + preset.writingStyle;
  if (preset?.instructions) systemPrompt += '\n\n附加要求：' + preset.instructions;

  const planner = nvGetContextPlanner();
  const clip = (text, budget) => {
    if (!text || !Number.isFinite(Number(budget)) || Number(budget) >= Number.MAX_SAFE_INTEGER) return { text: String(text || ''), clipped: false, estimatedTokens: nvEstimateTokens(text) };
    return planner?.clipTextToTokenBudget?.(text, budget, nvEstimateTokens) || { text: String(text || ''), clipped: false, estimatedTokens: nvEstimateTokens(text) };
  };
  const presetClip = clip(systemPrompt, budgets.preset);
  messages.push({ role: 'system', kind: 'system', content: presetClip.text });
  const longMemText = options.longMemory ?? nvBuildLongMemoryContext(options.targetPosition);
  const memoryClip = clip(longMemText ? '【长记忆摘要】\n' + longMemText : '', budgets.longMemory);
  if (memoryClip.text) messages.push({ role: 'system', kind: 'memory', content: memoryClip.text });


  if (!config.includeResources) return messages;

  // --- World info matching ---
  const wiResult = options.worldInfo || nvMatchWorldInfoEntries(options.targetPosition, budgets.worldBooks);
  // The before/after entries share ONE limit, including their headings.
  let remainingWorld = budgets.worldBooks;
  const addWorld = (label, value) => {
    if (!value || remainingWorld <= 0) return;
    const part = clip(label + '\n' + value, remainingWorld);
    if (part.text) messages.push({ role: 'system', kind: 'worldbook', content: part.text });
    remainingWorld -= part.estimatedTokens;
  };
  addWorld('【世界观设定】', wiResult.beforeChar);
  // --- Message 2: Character descriptions ---
  const enabledChars = nv.resources.characters.filter(c => nvIsResourceEnabled(c));
  if (enabledChars.length > 0) {
    let charText = '【角色设定】\n';
    enabledChars.forEach(c => {
      charText += '角色：' + c.name + '\n';
      if (c.description) charText += '描述：' + c.description + '\n';
      if (c.personality) charText += '性格：' + c.personality + '\n';
      if (c.mes_example) charText += '对话风格参考：' + c.mes_example + '\n';
      charText += '\n';
    });
    const charClip = planner?.clipTextToTokenBudget?.(charText, budgets.characters, nvEstimateTokens);
    if (charClip) charText = charClip.text;
    if (charText) messages.push({ role: 'system', kind: 'character', content: charText });
  }

  // --- Message 3: World info after character (matched after_char entries) ---
  addWorld('【世界观补充】', wiResult.afterChar);

  // --- Message 4: Notes ---
  const enabledNotes = includeNotes ? nvGetCandidateNotes() : [];
  if (enabledNotes.length > 0) {
    let noteText = '【创作笔记】\n';
    enabledNotes.forEach(n => { noteText += n.content + '\n'; });
    const noteClip = clip(noteText, budgets.notes);
    if (noteClip.text) messages.push({ role: 'system', kind: 'note', content: noteClip.text });
  }

  return messages;
}

function nvContextCategoryBudget(plan, key, fallback = Number.MAX_SAFE_INTEGER) {
  const value = plan?.modelContextTokens ? Number(plan.budgets?.[key]) :
    (nv.contextConfig.configMode === 'advanced' ? Number(nv.contextConfig.tokenBudgets?.[key]) : fallback);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

function nvAppendEnvelopeMessage(messages, trace, message, category, title, text, budget, options = {}) {
  const raw = String(text || '').trim();
  if (!raw) return;
  const planner = nvGetContextPlanner();
  const clipped = planner?.clipTextToTokenBudget?.(raw, budget, nvEstimateTokens) || { text: raw, estimatedTokens: nvEstimateTokens(raw), clipped: false };
  if (!clipped.text) return;
  const entry = { ...message, kind: category, content: clipped.text };
  messages.push(entry);
  trace.push({
    kind: category,
    mode: options.mode || null,
    sourceId: options.sourceId || null,
    title: title || category,
    estimatedTokens: clipped.estimatedTokens,
    included: true,
    clipped: Boolean(clipped.clipped),
    preview: clipped.text.slice(0, 500),
    reason: options.reason || ''
  });
}

/**
 * 连续性上下文块：故事记忆 / 设定台账 / 风格画像。
 * 三个块都是「结构化真相」，比裸文本更可靠，裁剪优先级高于滑窗前文。
 */
// 只有来自当前定稿的提取结果才能被下游使用。旧 v1.2 项目从已完成的队列恢复来源。
function nvStaleMemoryPositions() {
  const hashes = new Map();
  for (const job of nv.postWritingOutbox || []) {
    if (job.kind === 'stateExtraction' && ['done', 'applied'].includes(job.status) &&
        !job.lastError && job.payload?.bodyHash) hashes.set(job.payload.chapterId, job.payload.bodyHash);
  }
  const stale = new Set();
  nv.outline.chapters.forEach((ch, pos) => {
    const hash = ch.continuitySource?.bodyHash || hashes.get(ch.id);
    if (hash && (ch.status !== 'final' || hash !== nvBatchHash(ch.content))) stale.add(pos);
  });
  return stale;
}

function nvCurrentCanonFacts(stale = nvStaleMemoryPositions()) {
  return (nv.canonFacts || []).filter(f => {
    if (f.analysisRunId !== NV_CANON_RUN_ID || f.reviewStatus !== 'confirmed') return true;
    const ch = nv.outline.chapters[f.validFromPosition];
    return ch?.status === 'final' && !stale.has(f.validFromPosition) && f.quotePreview &&
      ch.content?.slice(f.charStart, f.charEnd) === f.quotePreview;
  });
}

function nvBuildContinuityBlocks(targetPosition) {
  const blocks = [];
  const pos = nvTargetPosition(targetPosition);
  const stale = nvStaleMemoryPositions();
  const memory = nvGetStoryMemory();
  // A rolling memory that already includes the target (or a later chapter) cannot be rewound by clipping its text.
  if (!stale.size && memory?.renderBlock && nv.storyMemory && pos > 0 && (nv.storyMemory.throughPosition ?? -1) < pos &&
      !['failed', 'rebuilding', 'empty'].includes(nv.storyMemory.metadata?.status)) {
    try {
      const rendered = memory.renderBlock(nv.storyMemory, { budgetTokens: 12000 });
      if (rendered?.text) {
        blocks.push({
          kind: 'storyMemory',
          title: '故事记忆',
          content: '【故事记忆】\n' + rendered.text,
          reason: '结构化角色状态与主线（内化自 tavo-mini 故事记忆）'
        });
      }
    } catch (e) { /* 记忆渲染失败不阻断写作 */ }
  }

  const canon = nvGetCanon();
  if (pos > 0 && canon?.renderFactsBlock && Array.isArray(nv.canonFacts) && nv.canonFacts.length) {
    try {
      const facts = nvCurrentCanonFacts(stale).filter(f => !nv.canonMeta?.snapshotId || !f.snapshotId || f.snapshotId === nv.canonMeta.snapshotId);
      const rendered = canon.renderFactsBlock(facts, pos - 1, { budgetTokens: 8000 });
      if (rendered?.text) {
        blocks.push({
          kind: 'canonFacts',
          title: '设定事实台账',
          content: '【设定事实】\n' + rendered.text,
          reason: '已确立的设定事实（仅取当前位置之前生效的条目）'
        });
      }
    } catch (e) { /* 台账渲染失败不阻断写作 */ }
  }

  const analytics = nvGetStyleAnalytics();
  if (analytics?.renderProfile && nv.styleProfileV2) {
    try {
      const rendered = analytics.renderProfile(nv.styleProfileV2, { budgetTokens: 3000 });
      if (rendered?.text) {
        blocks.push({
          kind: 'styleProfile',
          title: '量化风格画像',
          content: '【风格画像】\n' + rendered.text,
          reason: '量化风格画像（仿写约束）'
        });
      }
    } catch (e) { /* 画像渲染失败不阻断写作 */ }
  }

  return blocks;
}

/**
 * Build reusable context prefix (base + summary + recent + notes) without currentTask.
 * Pipeline stages share one prefix so note retrieval/style analysis runs once per run.
 */
async function nvBuildSharedContextPrefix(options = {}) {
  const config = nv.contextConfig;
  const maxOutputTokens = Math.max(1, Number(options.maxOutputTokens) || 4000);
  nvSyncAutoContextPreset();
  const targetPosition = nvTargetPosition(options.targetPosition);
  const continuityBlocks = nvBuildContinuityBlocks(options.targetPosition);
  const summaryText = nvBuildSummaryContext(targetPosition);
  const longMemory = nvBuildLongMemoryContext(targetPosition);
  const worldInfo = nvMatchWorldInfoEntries(targetPosition);
  const source = { targetPosition, blocks: continuityBlocks, summary: summaryText, longMemory, worldInfo };
  const plan = nvBuildCurrentContextPlan(maxOutputTokens, source) || { modelContextTokens: null, budgets: {} };
  const budgets = plan.modelContextTokens ? plan.budgets : (config.configMode === 'advanced' ? config.tokenBudgets || {} : {});
  const mode = nv.noteConfig?.mode || 'none';
  const messages = nvBuildBaseContext({ includeNotes: mode === 'none', budgets, targetPosition, longMemory, worldInfo });
  const trace = messages.map(message => ({
    kind: message.kind || message.role,
    mode: mode === 'none' ? null : mode,
    sourceId: null,
    title: message.kind === 'character' ? '角色设定' : message.kind === 'worldbook' ? '世界观资料' : message.kind === 'memory' ? '长记忆摘要' : '系统预设',
    estimatedTokens: nvEstimateTokens(message.content),
    included: true,
    clipped: false,
    preview: String(message.content || '').slice(0, 500)
  }));

  // ==== 连续性块（故事记忆 / 设定台账 / 风格画像）====
  continuityBlocks.forEach(block => {
    const budget = budgets[block.kind] ?? nvContextCategoryBudget(plan, block.kind, 4000);
    nvAppendEnvelopeMessage(messages, trace, { role: 'system' }, block.kind, block.title, block.content, budget, { reason: block.reason });
  });

  if (summaryText) {
    nvAppendEnvelopeMessage(messages, trace, { role: 'user' }, 'chapterSummary', '故事进展概要', '以下是故事进展概要：\n\n' + summaryText, nvContextCategoryBudget(plan, 'summary'), { reason: '章节摘要上下文' });
  }

  const recentText = nvGetPreviousContent({ targetPosition, maxTokens: nvContextCategoryBudget(plan, 'recentText', Number.MAX_SAFE_INTEGER), strategy: nv.contextConfig.strategy });
  if (recentText) {
    nvAppendEnvelopeMessage(messages, trace, { role: 'user' }, 'recentText', '前文窗口', '以下是前文内容：\n\n' + nvProcessMacros(recentText), nvContextCategoryBudget(plan, 'recentText'), { reason: '滑动窗口/自定义前文' });
  }

  if (nvContextCategoryBudget(plan, 'notes') > 0 && config.includeResources && mode === 'style') {
    const noteContext = await nvBuildStyleNoteContext(nvContextCategoryBudget(plan, 'notes'), { preview: options.preview === true });
    if (noteContext.text) {
      nvAppendEnvelopeMessage(messages, trace, { role: 'system' }, 'note', '笔记仿写风格', '【笔记仿写风格】\n' + noteContext.text, nvContextCategoryBudget(plan, 'notes'), { mode, reason: noteContext.trace?.[0]?.reason });
    }
    trace.push(...(noteContext.trace || []).filter(entry => entry.included === false));
  } else if (nvContextCategoryBudget(plan, 'notes') > 0 && config.includeResources && mode === 'retrieval') {
    const intentPrompt = options.retrievalIntent != null ? options.retrievalIntent : (options.userPrompt || '');
    const query = nvBuildNoteRetrievalQuery(intentPrompt, targetPosition);
    const noteContext = await nvBuildRetrievedNoteContext(nvContextCategoryBudget(plan, 'notes'), query, { preview: options.preview === true, userPrompt: intentPrompt });
    if (noteContext.text) {
      nvAppendEnvelopeMessage(messages, trace, { role: 'system' }, 'note', '资料库检索结果', '【资料库检索】\n' + noteContext.text, nvContextCategoryBudget(plan, 'notes'), { mode, reason: noteContext.trace?.[0]?.reason });
    }
    trace.push(...(noteContext.trace || []).filter(entry => entry.included === false));
  }

  return {
    messages,
    trace,
    plan, targetPosition, source,
    modelContextTokens: plan.modelContextTokens || null,
    maxOutputTokens,
    mode,
    retrievalIntent: options.retrievalIntent != null ? String(options.retrievalIntent) : String(options.userPrompt || '')
  };
}

function nvCloneContextMessages(messages) {
  return (Array.isArray(messages) ? messages : []).map(message => ({
    role: message.role,
    kind: message.kind,
    content: message.content
  }));
}

function nvCloneContextTrace(trace) {
  return (Array.isArray(trace) ? trace : []).map(entry => ({ ...entry }));
}

async function nvBuildContextEnvelope(options = {}) {
  const planner = nvGetContextPlanner();
  const maxOutputTokens = Math.max(1, Number(options.maxOutputTokens) || 4000);
  const sharedPrefix = options.sharedPrefix && typeof options.sharedPrefix === 'object'
    ? options.sharedPrefix
    : await nvBuildSharedContextPrefix(options);

  // Recompute plan for this stage's output reserve when reusing a shared prefix.
  nvSyncAutoContextPreset();
  const plan = options.sharedPrefix
    ? (nvBuildCurrentContextPlan(maxOutputTokens, sharedPrefix.source) || sharedPrefix.plan || { modelContextTokens: null, budgets: {} })
    : (sharedPrefix.plan || nvBuildCurrentContextPlan(maxOutputTokens) || { modelContextTokens: null, budgets: {} });

  const messages = nvCloneContextMessages(sharedPrefix.messages);
  const trace = nvCloneContextTrace(sharedPrefix.trace);

  if (options.systemOverride) {
    const systemContent = String(options.systemOverride);
    if (messages[0] && messages[0].role === 'system') {
      messages[0] = { role: 'system', kind: messages[0].kind || 'system', content: systemContent };
    } else {
      messages.unshift({ role: 'system', kind: 'system', content: systemContent });
    }
    if (trace[0] && (trace[0].kind === 'system' || trace[0].title === '系统预设')) {
      trace[0] = {
        ...trace[0],
        kind: 'system',
        title: options.systemOverrideTitle || '阶段系统提示',
        estimatedTokens: nvEstimateTokens(systemContent),
        preview: systemContent.slice(0, 500),
        reason: options.scenario || 'systemOverride'
      };
    }
  }

  const taskText = options.verbatim ? String(options.userPrompt || '') :
    nvProcessMacros(options.userPrompt || '请继续创作，保持上下文中的人物、世界观和叙事连续性。');
  nvAppendEnvelopeMessage(messages, trace, { role: 'user' }, 'currentTask', '本次生成任务', taskText, Number.MAX_SAFE_INTEGER, { reason: options.scenario || '写作' });

  const trimmed = planner?.trimMessagesToContextLimit?.({
    messages,
    maxContextTokens: plan.modelContextTokens,
    maxOutputTokens,
    estimateTokens: nvEstimateTokens,
    priorities: { currentTask: 1000, chapterSummary: 90, storyMemory: 88, canonFacts: 86, recentText: 70, styleProfile: 65, note: 55, worldbook: 50, character: 30, memory: 20, storyOverview: 10 }
  }) || { messages, estimatedInputTokens: messages.reduce((sum, message) => sum + nvEstimateTokens(message.content), 0), clipped: false, clippedKinds: [] };
  if (!options.preview && trimmed.clippedKinds?.includes('currentTask')) {
    throw new Error('当前任务超出模型窗口，请缩短本章或调整上下文设置');
  }
  if (trimmed.clipped) {
    trace.forEach(entry => { if (trimmed.clippedKinds.includes(entry.kind)) entry.clipped = true; });
  }
  return {
    messages: trimmed.messages,
    trace,
    budget: plan,
    modelContextTokens: plan.modelContextTokens || null,
    maxOutputTokens,
    estimatedInputTokens: trimmed.estimatedInputTokens,
    clippedKinds: trimmed.clippedKinds || [],
    sharedPrefix,
    presetResolution: { requested: nv.contextConfig.quickPreset, resolved: nv.contextConfig.resolvedPreset, source: nv.contextConfig.resolutionSource }
  };
}

async function nvBuildContext(options = {}) {
  const envelope = await nvBuildContextEnvelope(options);
  return envelope.messages;
}

function nvGetPreviousContent(maxChars) {
  const config = nv.contextConfig;
  const options = maxChars && typeof maxChars === 'object' ? maxChars : {};
  const requestedMaxChars = typeof maxChars === 'number' ? maxChars : options.maxChars;
  const requestedMaxTokens = Number(options.maxTokens);
  if (requestedMaxTokens === 0) return '';
  const hasTokenBudget = Number.isFinite(requestedMaxTokens) && requestedMaxTokens > 0;
  const windowSize = hasTokenBudget
    ? Number.MAX_SAFE_INTEGER
    : Number(requestedMaxChars || config.slidingWindowSize || 50000);
  let content = '';

  if (nv.meta.mode === 'outline') {
    const chapters = nv.outline.chapters;
    const activeIdx = nvTargetPosition(options.targetPosition);
    if (activeIdx < 0) return '';

    let rangeStart = 0;
    let rangeEnd = activeIdx;

    if (config.strategy === 'sliding') {
      // Collect recent content within window
      let total = 0;
      const parts = [];
      for (let i = activeIdx - 1; i >= Math.max(0, activeIdx - 10); i--) {
        const chText = chapters[i].content || '';
        if (total + chText.length > windowSize) {
          parts.unshift('...（前文已省略）\n');
          break;
        }
        parts.unshift(chText + '\n\n');
        total += chText.length;
      }
      content = parts.join('');
    } else if (config.strategy === 'full') {
      for (let i = 0; i < activeIdx; i++) {
        content += (chapters[i].content || '') + '\n\n';
      }
    } else if (config.strategy === 'custom') {
      rangeStart = config.customRangeStart;
      rangeEnd = config.customRangeEnd < 0 ? activeIdx : Math.min(config.customRangeEnd, activeIdx);
      for (let i = rangeStart; i < rangeEnd; i++) {
        if (i >= 0 && i < activeIdx) {
          content += (chapters[i].content || '') + '\n\n';
        }
      }
    }
  } else {
    // Freeform mode - collect recent segments
    const segs = nv.freeform.segments;
    if (segs.length > 0) {
      let total = 0;
      const parts = [];
      for (let i = segs.length - 1; i >= 0; i--) {
        const segText = segs[i].content || '';
        if (total + segText.length > windowSize) {
          parts.unshift('...（前文已省略）\n');
          break;
        }
        parts.unshift(segText + '\n\n');
        total += segText.length;
      }
      content = parts.join('');
    }
  }

  if (!hasTokenBudget) return content;
  const planner = nvGetContextPlanner();
  if (!planner || nvEstimateTokens(content) <= requestedMaxTokens) return content;
  let low = 0;
  let high = content.length;
  let best = '';
  const suffix = '\n...（前文已省略）';
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = suffix + '\n' + content.slice(Math.max(0, content.length - middle)).trimStart();
    if (nvEstimateTokens(candidate) <= requestedMaxTokens) {
      best = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

function nvBuildSummaryContext(targetPosition) {
  const config = nv.summaryConfig;
  if (!config.enableSummaryContext) return '';

  const chapters = nv.outline.chapters;
  const activeIdx = nvTargetPosition(targetPosition);
  if (activeIdx <= 0) return '';

  const budget = config.summaryBudget || 3000;
  let total = 0;

  const parts = [];
  for (let i = activeIdx - 1; i >= 0; i--) {
    const ch = chapters[i];
    const s = ch.chapterSummary;
    if (!s || (!s.brief && s.plotPoints.length === 0 && s.characterStates.length === 0 && s.sceneChanges.length === 0)) continue;

    let block = `第${i + 1}章「${ch.title || '第 ' + (i + 1) + ' 章'}」\n`;
    if (s.brief) block += `简述：${s.brief}\n`;
    if (s.plotPoints.length > 0) block += `情节：${s.plotPoints.join(' · ')}\n`;
    if (s.characterStates.length > 0) block += `人物：${s.characterStates.join(' · ')}\n`;
    if (s.sceneChanges.length > 0) block += `场景：${s.sceneChanges.join(' · ')}\n`;
    block += '\n';

    if (total + block.length > budget) break;
    parts.unshift(block);
    total += block.length;
  }

  return parts.length > 0 ? parts.join('') : '';
}

// ===== MACRO SUBSTITUTION =====
function nvProcessMacros(text) {
  const firstChar = nv.resources.characters.find(c => nvIsResourceEnabled(c));
  const charName = firstChar ? firstChar.name : '角色';

  text = text.replace(/\{\{char\}\}/gi, charName);
  text = text.replace(/\{\{user\}\}/gi, '用户');
  text = text.replace(/<CHAR>/gi, charName);
  text = text.replace(/<USER>/gi, '用户');

  // Chapter-specific
  const activeChapter = nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);
  if (activeChapter) {
    text = text.replace(/\{\{chapter\}\}/gi, activeChapter.title || '');
    text = text.replace(/\{\{synopsis\}\}/gi, activeChapter.synopsis || '');
  }

  return text;
}

// ===== GENERATION ENGINE =====
function nvEstimateTokens(text) {
  return window.estimateTokens
    ? window.estimateTokens(text)
    : Math.max(1, Math.ceil(String(text || '').length / 2));
}

function nvRecordUsage(messages, output, maxTokens, scenario, apiUsage) {
  const inputTokens = apiUsage?.prompt_tokens || messages.reduce((sum, m) => sum + nvEstimateTokens(m.content), 0);
  const outputTokens = apiUsage?.completion_tokens || nvEstimateTokens(output);
  const entry = { id: uid(), at: Date.now(), scenario: scenario || '写作', inputTokens, outputTokens, maxTokens: maxTokens || 0 };
  nv.usage.calls.unshift(entry);
  nv.usage.calls = nv.usage.calls.slice(0, 300);
  nv.usage.totalInputTokens += inputTokens;
  nv.usage.totalOutputTokens += outputTokens;
  nvAutoSave();
  return entry;
}

function nvPrepareMessagesForLLM(messages, maxTokens) {
  const source = Array.isArray(messages) ? messages : [];
  const planner = nvGetContextPlanner();
  const plan = { modelContextTokens: nvGetModelContextTokens() };
  const trimmed = planner?.trimMessagesToContextLimit?.({
    messages: source,
    maxContextTokens: plan.modelContextTokens,
    maxOutputTokens: maxTokens,
    estimateTokens: nvEstimateTokens,
    priorities: { currentTask: 1000, chapterSummary: 90, storyMemory: 88, canonFacts: 86, recentText: 70, styleProfile: 65, note: 55, worldbook: 50, character: 30, memory: 20, storyOverview: 10 }
  }) || { messages: source };
  if (trimmed.clippedKinds?.includes('currentTask')) throw new Error('当前任务超出模型窗口，请缩短本章或调整上下文设置');
  return trimmed.messages.map(message => ({ role: message.role, content: String(message.content || '') }));
}

// Metadata belongs to this request, not the last request to finish. Review and fact checks run in parallel.
function nvWireRequest(messages, maxTokens, scenario, options) {
  const owner = nv;
  const stage = scenario || '写作';
  const contract = options.contract || stage;
  const wire = nvGovernorWireMaxTokens(stage, maxTokens, contract);
  const prepared = nvPrepareMessagesForLLM(messages, wire);
  const modelKey = nvGovernorProfileKey(stage, contract);
  return { stage, wire, prepared, finish(text, meta = {}) {
    options.onMeta?.(meta);
    if (owner !== nv || !text) return;
    const entry = nvRecordUsage(prepared, text, wire, stage, meta.usage);
    entry.finishReason = meta.finishReason || '';
    if (modelKey === nvGovernorProfileKey(stage, contract)) {
      nvGovernorRecord(stage, wire, entry.outputTokens, contract, meta.finishReason);
    }
  } };
}

async function nvCallLLM(messages, maxTokens, scenario, options = {}) {
  const request = nvWireRequest(messages, maxTokens, scenario, options);
  let meta;
  const result = await window.callLLM?.(request.prepared, request.wire, {
    ...options, scenario: request.stage, onResponseMeta: value => { meta = value; }
  });
  request.finish(result, meta);
  return result;
}

async function callLLMStream(messages, maxTokens, onChunk, onDone, options = {}) {
  const request = nvWireRequest(messages, maxTokens, options.scenario || '流式写作', options);
  const { prepared: preparedMessages, wire } = request;
  const cfg = window.getLLMConfig?.();
  if (!cfg) throw new Error('请先配置 AI 设置');

  if (cfg.provider === 'qwen_local') {
    let meta;
    const text = await window.localQwen.generate(preparedMessages, wire, {
      ...options, onChunk, onResponseMeta: value => { meta = value; },
      temperature: nv.resources.presets.find(p => p.id === nv.ui.activePresetId)?.temperature ?? 0.7
    });
    request.finish(text, meta);
    onDone?.(text);
    return text;
  }

  // Grok official CLI OAuth path (streaming via ACP)
  if (cfg.provider === 'grok_cli') {
    try {
      const fullText = await window.callGrokLLM?.(preparedMessages, wire, (chunk, full) => {
        onChunk?.(chunk, full);
      });
      if (fullText) {
        onDone?.(fullText);
        request.finish(fullText);
        return fullText;
      }
      onDone?.('');
      return null;
    } catch (e) {
      window.showToast?.('生成失败: ' + e.message, 'error');
      return null;
    }
  }

  window.requireRemoteModel(cfg);

  const apiUrl = window.buildApiUrl?.(cfg.url);
  const preset = nv.resources.presets.find(p => p.id === nv.ui.activePresetId);
  const temperature = preset?.temperature || 0.7;

  try {
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.apiKey },
      body: JSON.stringify({ model: cfg.model, messages: preparedMessages, temperature, max_tokens: wire || 4000, stream: true })
    });

    if (!response.ok) {
      // A few compatible providers do not implement SSE. Only retry a rejected stream, never a partial completion.
      if ([400, 405, 415, 422, 501].includes(response.status)) {
        const result = await nvCallLLM(messages, maxTokens, request.stage, options);
        if (result) { onChunk?.(result, result); onDone?.(result); }
        return result;
      }
      throw new Error('API 请求失败 (' + response.status + ')');
    }

    let fullText = '';
    const meta = {};
    const consume = json => {
      if (json.error) throw new Error('服务端未正常完成生成');
      const choice = json.choices?.[0];
      if (json.usage) meta.usage = json.usage;
      if (choice?.finish_reason) meta.finishReason = choice.finish_reason;
      const chunk = choice?.delta?.content ?? choice?.message?.content;
      if (typeof chunk === 'string' && chunk) {
        fullText += chunk;
        onChunk?.(chunk, fullText);
      }
    };
    if (response.headers?.get?.('content-type')?.includes('application/json')) {
      consume(await response.json());
    } else {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '', ended = false;
      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split('\n');
        buffer = done ? '' : lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') { ended = true; continue; }
          if (data) consume(JSON.parse(data));
        }
        if (done) break;
      }
      if (fullText && !ended && !meta.finishReason) throw new Error('生成流异常中断，请重试');
    }
    request.finish(fullText, meta);
    onDone?.(fullText);
    return fullText;
  } catch (e) {
    if (options.scenario) throw e;
    window.showToast?.('生成失败: ' + e.message, 'error');
    return null;
  }
}

let _nvGenerating = false;
let _nvSummaryTimer = null;
let _nvPipelineRunning = false;
let _nvPipelineCancelled = false;
let _nvPipelineState = null;

function _nvIsSummaryStale(ch) {
  const cur = (ch.content || '').length;
  const snap = ch._contentSnapshot || 0;
  if (snap === 0 && cur > 500) return true;
  if (snap > 0 && Math.abs(cur - snap) / snap > 0.3) return true;
  return false;
}

function _nvScheduleAutoSummary() {
  if (!nv.summaryConfig.autoSummary) return;
  clearTimeout(_nvSummaryTimer);
  const owner = nv, chapterId = nv.outline.activeChapterId;
  const route = window.getLLMConfig?.()?.provider;
  _nvSummaryTimer = setTimeout(() => {
    if (owner !== nv || window.getLLMConfig?.()?.provider !== route) return;
    const ch = nv.outline.chapters.find(c => c.id === chapterId);
    if (!ch || !ch.content || ch.content.length <= 500 || !_nvIsSummaryStale(ch)) return;
    nvGenerateSummary(ch.id);
  }, 30000);
}

async function nvGenerateSummary(chapterId) {
  const ch = chapterId
    ? nv.outline.chapters.find(c => c.id === chapterId)
    : nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);
  if (!ch || !ch.content || ch.content.length < 100) {
    window.showToast?.('章节内容不足，无法生成摘要', 'error');
    return;
  }

  const btn = Array.from(document.querySelectorAll('[data-action="nv_generateSummary"]')).find(el => el.dataset.id === ch.id);
  if (btn) { btn.disabled = true; btn.textContent = '...'; }

  try {
    const messages = [
      {
        role: 'system',
        content: '你是一个小说编辑助手。请严格按照要求的 JSON 格式输出结构化摘要，不要输出任何其他内容。'
      },
      {
        role: 'user',
        content: `请分析以下章节内容，提取结构化摘要。

章节标题：${ch.title}
章节内容：
${ch.content}

请严格按以下 JSON 格式输出（不要输出其他内容）：
{
  "brief": "用1-2句话概括本章核心事件",
  "plotPoints": ["情节要点1", "情节要点2"],
  "characterStates": ["人物状态变化1"],
  "sceneChanges": ["场景/环境变化1"]
}

要求：
- brief 控制在50字以内
- plotPoints 提取3-5个关键情节转折或事件
- characterStates 记录人物关系、情感、能力等显著变化
- sceneChanges 记录地点转移、时间流逝、环境变化
- 各数组如果没有相关内容，返回空数组
- 每个要点控制在30字以内，简洁明确`
      }
    ];

    const result = await nvCallLLM(messages, 1000, '长记忆摘要');
    if (!result) {
      window.showToast?.('摘要生成失败', 'error');
      return;
    }

    let parsed;
    try {
      let jsonStr = result.trim();
      const fenceMatch = jsonStr.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
      if (fenceMatch) jsonStr = fenceMatch[1].trim();
      parsed = JSON.parse(jsonStr);
    } catch (e) {
      window.showToast?.('摘要解析失败: ' + e.message, 'error');
      return;
    }

    const oldSummary = ch.chapterSummary;
    ch.chapterSummary = {
      brief: String(parsed.brief || oldSummary?.brief || ''),
      plotPoints: Array.isArray(parsed.plotPoints) ? parsed.plotPoints.map(String) : (oldSummary?.plotPoints || []),
      characterStates: Array.isArray(parsed.characterStates) ? parsed.characterStates.map(String) : (oldSummary?.characterStates || []),
      sceneChanges: Array.isArray(parsed.sceneChanges) ? parsed.sceneChanges.map(String) : (oldSummary?.sceneChanges || [])
    };
    ch._contentSnapshot = (ch.content || '').length;

    nvAutoSave();
    nvRenderChapterList();
    window.showToast?.('摘要已生成', 'success');
  } catch (e) {
    window.showToast?.('摘要生成失败: ' + e.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '📝'; }
  }
}

async function nvBatchGenerateSummaries() {
  const chapters = nv.outline.chapters.filter(ch => ch.content && ch.content.length >= 100);
  if (chapters.length === 0) {
    window.showToast?.('没有内容足够的章节可以生成摘要', 'error');
    return;
  }
  const btn = document.querySelector('[data-action="nv_batchGenSummaries"]');
  if (btn) { btn.disabled = true; btn.textContent = '生成中...'; }

  let success = 0;
  for (const ch of chapters) {
    try {
      await nvGenerateSummary(ch.id);
      success++;
    } catch (e) { /* skip failed chapters */ }
  }
  if (btn) { btn.disabled = false; btn.textContent = '批量生成摘要'; }
  window.showToast?.(`已生成 ${success}/${chapters.length} 个章节摘要`, 'success');
}

// ===== CHAPTER CONTINUITY HELPERS =====

function nvAppendContinuityMessages(messages, ch) {
  // Story summary overview
  const summaryText = nvBuildSummaryContext();
  if (summaryText) {
    messages.push({ role: 'user', content: '以下是故事进展概要：\n\n' + summaryText });
    messages.push({ role: 'assistant', content: '我已了解完整的故事进展。' });
  }

  // Previous content (sliding window / full / custom)
  const prevContent = nvGetPreviousContent();
  if (prevContent) {
    messages.push({ role: 'user', content: '以下是前文内容：\n\n' + nvProcessMacros(prevContent) });
    messages.push({ role: 'assistant', content: '好的，我已了解前文内容。' });
  }

  // Anchor from previous chapter's ending (outline mode only)
  if (nv.meta.mode === 'outline') {
    const chapters = nv.outline.chapters;
    const activeIdx = chapters.findIndex(c => c.id === nv.outline.activeChapterId);
    if (activeIdx > 0) {
      const prevCh = chapters[activeIdx - 1];
      if (prevCh.content) {
        const anchor = prevCh.content.slice(-800);
        messages.push({
          role: 'user',
          content: '上一章结尾：\n---BEGIN---\n' + anchor + '\n---END---\n\n请自然衔接上文，保持人物状态、场景和情感线的连贯性。'
        });
        messages.push({ role: 'assistant', content: '好的，我会自然衔接上一章的结尾。' });
      }
    }
  }
}

// ===== GENERATION ENGINE: CONTINUE / POLISH / REWRITE =====

async function nvContinue() {
  if (_nvGenerating) return;
  const ch = nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);
  if (!ch) { window.showToast?.('请先选择一个章节', 'error'); return; }

  _nvGenerating = true;
  const contentEl = document.getElementById('nvChapterContent');
  const genBtn = document.querySelector('[data-action="nv_continue"]');
  if (genBtn) { genBtn.disabled = true; genBtn.textContent = '续写中...'; }
  if (contentEl) contentEl.disabled = true;
  const existingContent = ch.content || '';
  const sep = existingContent && !existingContent.endsWith('\n') ? '\n' : '';

  try {
    let instruction = '请为小说章节「' + (ch.title || '') + '」创作内容。';
    if (ch.synopsis) instruction += '\n\n章节概要：' + ch.synopsis;
    if (existingContent) {
      const tail = existingContent.length > 1500 ? existingContent.slice(-1500) : existingContent;
      instruction += '\n\n当前章节已有内容（末尾部分）：\n' + tail + '\n\n请从上文结尾处自然续写，不要重复已有内容。';
    }
    const envelope = await nvBuildContextEnvelope({ userPrompt: nvProcessMacros(instruction), scenario: '章节续写', maxOutputTokens: 4000 });
    const messages = envelope.messages;

    const result = await callLLMStream(
      messages,
      4000,
      (chunk, full) => {
        if (contentEl) contentEl.value = existingContent + sep + full;
      },
      (full) => {}
    );

    if (result) {
      ch.content = existingContent + sep + result;
      ch.wordCount = ch.content.length;
      ch.status = 'draft';
      delete ch.finalHash;
      nvAutoSave();
      nvRenderChapterEditor();
      if (nv.longMemoryConfig.autoGenerate) nvGenerateChapterSummary(ch.id);
      window.showToast?.('续写完成（' + result.length + ' 字）', 'success');
    }
  } catch (e) {
    window.showToast?.('续写失败: ' + e.message, 'error');
  } finally {
    _nvGenerating = false;
    if (contentEl) contentEl.disabled = false;
    if (genBtn) { genBtn.disabled = false; genBtn.textContent = '续写'; }
  }
}

async function nvPolish() {
  if (_nvGenerating) return;
  const ch = nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);
  if (!ch || !ch.content) { window.showToast?.('请先编写或生成章节内容', 'error'); return; }

  _nvGenerating = true;
  const contentEl = document.getElementById('nvChapterContent');
  const genBtn = document.querySelector('[data-action="nv_polish"]');
  if (genBtn) { genBtn.disabled = true; genBtn.textContent = '润色中...'; }

  try {
    const instruction = '请对以下章节内容进行润色修改。保持原有情节走向和叙事框架，优化文笔、对话自然度、场景描写和叙事节奏。不要大幅改变情节发展。\n\n'
      + '原文：\n---BEGIN---\n' + ch.content + '\n---END---\n\n'
      + '请直接输出润色后的完整内容，不要输出解释说明。';
    const envelope = await nvBuildContextEnvelope({ userPrompt: instruction, scenario: '章节润色', maxOutputTokens: 4000 });
    const messages = envelope.messages;

    const result = await callLLMStream(
      messages,
      4000,
      (chunk, full) => { if (contentEl) contentEl.value = full; },
      (full) => {
        if (!full) return;
        ch.content = full;
        ch.wordCount = full.length;
        ch.status = 'revised';
        delete ch.finalHash;
        nvAutoSave();
        nvRenderChapterEditor();
        if (nv.longMemoryConfig.autoGenerate) nvGenerateChapterSummary(ch.id);
      }
    );

    if (result) {
      window.showToast?.('润色完成（' + result.length + ' 字）', 'success');
    }
  } catch (e) {
    window.showToast?.('润色失败: ' + e.message, 'error');
  } finally {
    _nvGenerating = false;
    if (genBtn) { genBtn.disabled = false; genBtn.textContent = '润色'; }
  }
}

async function nvRewrite() {
  if (_nvGenerating) return;
  const ch = nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);
  if (!ch) { window.showToast?.('请先选择一个章节', 'error'); return; }
  if (!ch.content && !ch.synopsis) { window.showToast?.('请先填写章节概要', 'error'); return; }
  if (ch.content && !confirm('重写将覆盖当前内容，确定？')) return;

  _nvGenerating = true;
  const contentEl = document.getElementById('nvChapterContent');
  const genBtn = document.querySelector('[data-action="nv_rewrite"]');
  if (genBtn) { genBtn.disabled = true; genBtn.textContent = '重写中...'; }

  try {
    let instruction = '请为小说章节「' + (ch.title || '') + '」重新创作内容。';
    if (ch.synopsis) instruction += '\n\n章节概要：' + ch.synopsis;

    // If there's existing content, extract plot points for reference
    if (ch.content) {
      instruction += '\n\n请参考以下原有情节走向重新创作，可以自由调整叙事手法和表达方式，但核心情节必须保留：';
      const s = ch.chapterSummary;
      if (s?.brief) instruction += '\n情节概述：' + s.brief;
      if (s?.plotPoints?.length) instruction += '\n情节要点：' + s.plotPoints.join(' · ');
      if (s?.characterStates?.length) instruction += '\n人物状态：' + s.characterStates.join(' · ');
    }

    const envelope = await nvBuildContextEnvelope({ userPrompt: nvProcessMacros(instruction), scenario: '章节重写', maxOutputTokens: 4000 });
    const messages = envelope.messages;

    if (contentEl) contentEl.value = '';
    const result = await callLLMStream(
      messages,
      4000,
      (chunk, full) => { if (contentEl) contentEl.value = full; },
      (full) => {
        if (!full) return;
        ch.content = full;
        ch.wordCount = full.length;
        ch.status = 'draft';
        delete ch.finalHash;
        nvAutoSave();
        nvRenderChapterEditor();
        if (nv.longMemoryConfig.autoGenerate) nvGenerateChapterSummary(ch.id);
      }
    );

    if (result) {
      window.showToast?.('重写完成（' + result.length + ' 字）', 'success');
    }
  } catch (e) {
    window.showToast?.('重写失败: ' + e.message, 'error');
  } finally {
    _nvGenerating = false;
    if (genBtn) { genBtn.disabled = false; genBtn.textContent = '重写'; }
  }
}

function nvApplyEdit() {
  const ch = nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);
  const field = document.getElementById('nvChapterContent');
  if (!ch || !field) return;
  nvSetEditedText(ch, field.value);
  ch.wordCount = field.value.length;
  const wc = document.getElementById('nvWordCount');
  if (wc) wc.textContent = ch.wordCount + ' 字';
  nvAutoSave();
  _nvScheduleAutoSummary();
}

function nvChapterMemory() {
  const ch = nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);
  if (!ch?.content || ch.content.length < 50) {
    window.showToast?.('请先写满 50 字再生成记忆', 'warning');
    return;
  }
  return nvGenerateChapterSummary(ch.id);
}
function nvSetEditedText(ch, text) {
  if (ch.content === text) return;
  if (ch.status === 'final' && !ch.continuitySource && nvChapterPosition(ch.id) <= nv.storyMemory?.throughPosition) {
    ch.continuitySource = { bodyHash: nvBatchHash(ch.content) };
  }
  ch.content = text;
  ch.status = text.trim() ? 'draft' : 'planned';
  delete ch.finalHash;
  nvRenderChapterStatus(ch);
}

function nvMarkFinal() {
  const ch = nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);
  if (!ch?.content?.trim() || ch.status === 'final' || _nvPipelineRunning || _nvBatchRunning || _nvGenerating) return;
  ch.status = 'final';
  ch.finalHash = nvBatchHash(ch.content);
  nvSchedulePostWriting(ch.id);
  nvRenderChapterStatus(ch);
  nvRenderChapterList();
  const saved = nvPersistNow();
  window.showToast?.(saved.ok ? '本章已定稿，请到连续性中心执行待办提取' : '保存失败，请先导出项目', saved.ok ? 'success' : 'error');
}


function nvClearChapter() {
  const ch = nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);
  if (!ch || !ch.content) return;
  if (!confirm('确定清空当前章节内容？')) return;
  ch.content = '';
  ch.wordCount = 0;
  ch.status = 'planned';
  delete ch.finalHash;
  delete ch.continuitySource;
  nvForgetChapterProjections(ch.id, nvChapterPosition(ch.id), false);
  nvRenderChapterEditor();
  nvRenderChapterList();
  nvAutoSave();
  window.showToast?.('章节内容已清空', 'success');
}

// ===== 多章批量 =====
let _nvBatchRunning = false;

function nvBatchSourceChapters() {
  return nvFinalizedChapters();
}

function nvBatchHash(text) {
  const digest = nvGetDigest();
  if (digest?.hash32) return String(digest.hash32(String(text || '')));
  let h = 5381;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return String(h >>> 0);
}

function nvBatchPrepare(count) {
  if (_nvBatchRunning || _nvPipelineRunning || _nvGenerating) return null;
  const tool = nvGetBatchTool();
  if (!tool?.captureAnchor || !tool?.planBatch) {
    window.showToast?.('批量模块未加载', 'error');
    return null;
  }
  if (!Number.isInteger(count) || count < 1 || count > 10) {
    window.showToast?.('请输入 1 至 10 的整数，已有计划未改动', 'warning');
    return null;
  }
  const n = count;
  const sources = nvBatchSourceChapters();
  const anchor = tool.captureAnchor({
    chapters: sources.map(c => ({ id: c.id, body: c.content || '', finalized: true })),
    canonSnapshotId: nv.canonMeta?.snapshotId || NV_CANON_SNAPSHOT_ID,
    canonRevision: nv.canonMeta?.revision || 0,
    digest: nvGetDigest()
  });
  if (!anchor.ok) {
    window.showToast?.('批量写作需要至少一章已定稿内容作为源快照', 'error');
    return null;
  }
  const start = nvChapterPosition(sources.at(-1).id) + 1;
  const nextIds = [];
  for (const chapter of nv.outline.chapters.slice(start, start + n)) {
    if (!chapter.id || chapter.content || chapter.status !== 'planned') break;
    nextIds.push(chapter.id);
  }
  if (!nextIds.length) {
    window.showToast?.('末次定稿后没有连续空章，请先处理草稿或在大纲中添加下一章', 'warning');
    return null;
  }
  const planned = tool.planBatch(nextIds.length, {}, { ...anchor, nextChapterIds: nextIds });
  if (!planned.ok) {
    window.showToast?.('批量计划失败：' + (planned.reason || '未知原因'), 'error');
    return null;
  }
  nv.batchState = {
    mode: 'planned',
    plan: planned.plan.map(p => ({
      index: p.index,
      targetChapterId: p.targetChapterId,
      seamTail: p.seamTail || '',
      canonDigestBudget: p.canonDigestBudget || 0
    })),
    anchor: {
      sourceHash: anchor.sourceHash,
      boundary: anchor.boundary,
      canonSnapshotId: anchor.canonSnapshotId,
      canonRevision: anchor.canonRevision,
      tailPosition: anchor.tailPosition,
      finalizedIds: anchor.finalizedIds.slice(),
      finalizedHashes: sources.map(c => String(c.finalHash || nvBatchHash(c.content)))
    },
    gateLog: []
  };
  if (!nvPersistNow().ok) window.showToast?.('批量计划保存失败，请导出项目', 'error');
  nvRenderContinuityCenter();
  window.showToast?.('已规划 ' + nv.batchState.plan.length + ' 章批量写作', 'success');
  return nv.batchState;
}

// 批量写一章：与流水线同阶段（初稿 → 审阅∥核查 → 终审 → 本地门），但不弹窗。
async function nvBatchWriteChapter(chapter, item, current) {
  const config = nv.pipelineConfig || {};
  const draftMax = config.draftMaxTokens || 4000;
  const reviewMax = config.reviewMaxTokens || 1500;
  const factMax = config.factCheckMaxTokens || 1500;
  const proofMax = config.proofMaxTokens || 4000;
  const instruction = nvProcessMacros(nvBuildPipelineDraftInstruction(chapter));
  const sharedPrefix = await nvBuildSharedContextPrefix({
    userPrompt: instruction,
    retrievalIntent: instruction,
    scenario: '批量写作',
    maxOutputTokens: draftMax,
    targetPosition: nvChapterPosition(chapter.id)
  });

  const draftMessages = await nvPipelineDraftMessages(chapter, sharedPrefix, draftMax);
  if (!current()) throw new Error('批量上下文已变化或已停止');
  const draft = await nvCallLLM(draftMessages, draftMax, '批量初稿');
  if (!draft) throw new Error('初稿为空');
  if (!current()) throw new Error('批量上下文已变化或已停止');
  item.draft = draft;

  const factEnabled = config.mode !== 'review';
  const [reviewMessages, factMessages] = await Promise.all([
    nvPipelineReviewMessages(draft, chapter, sharedPrefix, reviewMax),
    factEnabled ? nvPipelineFactCheckMessages(draft, chapter, sharedPrefix, factMax) : Promise.resolve(null)
  ]);
  if (!current()) throw new Error('批量上下文已变化或已停止');
  const [reviewResult, factResult] = await Promise.allSettled([
    nvCallLLM(reviewMessages, reviewMax, '批量审阅'),
    factEnabled ? nvCallLLM(factMessages, factMax, '批量核查') : Promise.resolve(null)
  ]);
  const reviewText = reviewResult.status === 'fulfilled' ? (reviewResult.value || '') : '';
  const factText = factResult.status === 'fulfilled' ? (factResult.value || '') : '';

  if (!current()) throw new Error('批量上下文已变化或已停止');
  if (!reviewText && !factText) throw new Error('审阅和核查均失败');
  const proofMessages = await nvPipelineProofMessages(draft, reviewText, factText, chapter, sharedPrefix, proofMax);
  if (!current()) throw new Error('批量上下文已变化或已停止');
  let finishReason;
  const proof = await nvCallLLM(proofMessages, proofMax, '批量终审', { onMeta: m => { finishReason = m.finishReason; } });
  if (!current()) throw new Error('批量上下文已变化或已停止');
  return nvResolveFinal({ draftText: draft, reviewFeedback: reviewText, factCheckFeedback: factText, sharedPrefix },
    proof, { current, maxOutputTokens: proofMax, finishReason, allowShortBody: false });
}

// 批量状态门视图：前章未净 → 下一章 LLM 调用数必须为 0。
// 源快照只锚定「批量开始时已存在的那些章」：批量自己新写的章不算漂移，
// 但用户中途改了锚定章节 → 源 hash 漂移 → fail-closed。
function nvBatchGateView(previousChapter) {
  const anchor = nv.batchState?.anchor;
  const pinned = anchor?.finalizedIds || [];
  const sources = nv.outline.chapters.filter(c => pinned.includes(c.id));
  const intact = pinned.length > 0 && sources.length === pinned.length && sources.every((c, i) =>
    pinned[i] === c.id && c.status === 'final' && nvBatchHash(c.content) === anchor.finalizedHashes?.[i]);
  const pending = nvPendingOutbox();
  const memoryStatus = nv.storyMemory?.metadata?.status;
  const index = pinned.indexOf(previousChapter?.id);
  return {
    anchor: anchor ? { ...anchor, ok: intact } : null,
    chapterFinalized: Boolean(previousChapter?.status === 'final' && previousChapter.content?.trim()),
    stateProposalDone: !pending.some(t => t.kind === 'stateExtraction'),
    rebuildTaskDone: !nvStaleMemoryPositions().size && !['rebuilding', 'failed'].includes(memoryStatus) && !pending.some(t => t.kind === 'checkpoint'),
    memoryOutboxDone: pending.length === 0,
    openFailures: pending.filter(t => t.status === 'failed').length,
    sourceHash: intact ? nvBatchHash(sources.map(c => c.content).join('')) : '',
    canonSnapshotId: nv.canonMeta?.snapshotId || NV_CANON_SNAPSHOT_ID,
    canonRevision: nv.canonMeta?.revision || 0,
    bodyHash: previousChapter ? nvBatchHash(previousChapter.content) : '',
    // 兼容旧定稿：只能回读规划时钉住的哈希，不以当前正文冒充定稿。
    finalHash: previousChapter?.finalHash || anchor?.finalizedHashes?.[index] || ''
  };
}

function nvBatchTarget(batch, index) {
  let at = nvChapterPosition(batch.anchor?.finalizedIds?.at(-1));
  if (at < 0) return null;
  for (let i = 0; i < index; i++) {
    const prior = batch.plan[i];
    const chapter = nv.outline.chapters[++at];
    if (!chapter || prior.targetChapterId !== chapter.id || !prior.completed || chapter.status !== 'final' ||
        !prior.finalHash || prior.finalHash !== chapter.finalHash || nvBatchHash(chapter.content) !== prior.finalHash) return null;
  }
  const chapter = nv.outline.chapters[at + 1];
  if (!chapter || chapter.id !== batch.plan[index]?.targetChapterId || chapter.content || chapter.status !== 'planned') return null;
  return { chapter, previous: nv.outline.chapters[at] };
}

async function nvBatchStart() {
  const tool = nvGetBatchTool();
  if (!tool?.stateGate || !tool?.determineNextBatchAction) {
    window.showToast?.('批量模块未加载', 'error');
    return;
  }
  if (_nvBatchRunning || _nvPipelineRunning || _nvGenerating) return;
  const owner = nv, batch = nv.batchState;
  if (!batch?.plan?.length || batch.mode === 'finished') {
    window.showToast?.('请先规划新的批量写作', 'warning');
    return;
  }
  _nvBatchRunning = true;
  batch.mode = 'running';
  batch.error = '';
  const active = () => nv === owner && nv.batchState === batch && batch.mode === 'running';
  try {
    nvRenderContinuityCenter();
    for (const [index, item] of batch.plan.entries()) {
      if (!active()) return;
      if (item.completed) continue;
      // 必须先核七项，再发请求。失败项只能由用户在「执行后写作队列」中重试。
      const target = nvBatchTarget(batch, index);
      const gate = tool.stateGate(nvBatchGateView(target?.previous));
      const action = tool.determineNextBatchAction({
        taskStatus: 'running', plannedChapters: batch.plan.length, completedChapters: index, prevGate: gate
      }, batch.anchor ? { ...batch.anchor, ok: true } : null);
      batch.gateLog.unshift({ chapterId: item.targetChapterId, pass: gate.pass, blockers: gate.blockers.map(b => b.id) });
      batch.gateLog = batch.gateLog.slice(0, 40);
      if (!gate.pass || action.action !== 'run_chapter') {
        nv.batchState.mode = 'blocked';
        batch.error = !target ? '定稿或目标章已变化，请核对正文后重新规划' :
          nvPendingOutbox().length ? '有未完成的后写作任务，请先处理队列' : '原文、记忆或设定已变化，请核对后重新规划';
        window.showToast?.(batch.error, 'warning');
        return;
      }
      if (!nvPersistNow().ok) throw new Error('无法保存进度，请先导出项目');
      const { chapter, previous } = target;
      const current = () => active() && nvBatchTarget(batch, index)?.chapter === chapter &&
        tool.stateGate(nvBatchGateView(previous)).pass;
      const result = await nvBatchWriteChapter(chapter, item, current);
      if (!current()) throw new Error('批量上下文已变化或已停止，未覆盖正文');
      chapter.content = result.finalText;
      chapter.wordCount = chapter.content.length;
      chapter.status = 'final';
      chapter.finalHash = nvBatchHash(chapter.content);
      item.completed = true;
      item.finalHash = chapter.finalHash;
      delete item.draft;
      nvSchedulePostWriting(chapter.id);
      nvRenderChapterList();
      if (nv.outline.activeChapterId === chapter.id) nvRenderChapterEditor();
      nvRenderContinuityCenter();
      if (!nvPersistNow().ok) throw new Error('正文尚未保存，请先导出项目');
      await nvRunPostWritingOutbox({ chapterId: chapter.id });
      if (!active()) return;
      if (nvPendingOutbox().length) throw new Error('正文已保留，请先重试后写作队列');
    }
    if (nvPendingOutbox().length) throw new Error('请先处理后写作队列');
    if (active()) batch.mode = 'finished';
  } catch (e) {
    if (active()) {
      batch.mode = 'blocked';
      batch.error = e.message;
      window.showToast?.('批量已暂停：' + e.message, 'error');
    }
  } finally {
    _nvBatchRunning = false;
    if (nv === owner && nv.batchState === batch) {
      if (!nvPersistNow().ok) window.showToast?.('批量进度未保存，请先导出项目', 'error');
      nvRenderContinuityCenter();
    }
  }
}

function nvBatchStop() {
  if (nv.batchState?.mode !== 'running') return;
  nv.batchState.mode = 'blocked';
  nv.batchState.error = '已停止，不再发起下一章';
  nvPersistNow();
  nvRenderContinuityCenter();
  window.showToast?.('批量写作已停止', 'warning');
}

function nvBatchClear() {
  if (_nvBatchRunning) { window.showToast?.('请先停止批量写作，等待本次请求结束', 'warning'); return; }
  nv.batchState = { mode: 'idle', plan: [], anchor: null, gateLog: [] };
  nvPersistNow();
  nvRenderContinuityCenter();
}

// UI and programmatic callers use the same count. Never turn blank, 0 or a fraction into a paid batch.
function nvBatchPrepareFromUi(count) {
  return nvBatchPrepare(Number(count ?? document.getElementById('nvBatchCount')?.value));
}

// ===== 连续性中心（面板渲染） =====
const NV_CONTINUITY_LABELS = new Map(Object.entries({
  empty: '尚未提取', dirty: '待生成检查点', clean: '已就绪', failed: '失败', rebuilding: '重建中',
  idle: '未规划', planned: '已规划', running: '进行中', blocked: '已暂停', finished: '已完成',
  character: '人物', world_rule: '世界规则', relationship: '关系', plot_thread: '剧情线索', experience: '经历',
  narrative: '叙事', syntax: '句式', diction: '措辞', tone: '语气', rhythm: '节奏',
  description: '描写', dialogue: '对话', informationReveal: '信息披露',
  combat: '动作', emotional: '情感', everyday: '日常', suspense: '悬疑', transition: '过渡',
  gate1_not_finalized: '前章未定稿', gate2_state_rebuild: '记忆尚未更新', gate3_memory_outbox: '队列未清空',
  gate4_open_failures: '存在失败任务', gate5_source_hash: '来源已变化', gate6_canon_version: '设定版本待核对',
  gate7_hash_mismatch: '正文与定稿不同',
  stateExtraction: '记忆提取', canonExtract: '设定提取', checkpoint: '记忆检查点'
}));
const nvContinuityLabel = key => NV_CONTINUITY_LABELS.get(key) || String(key || '');

function nvContinuityStatusLine() {
  const memory = nv.storyMemory?.metadata || {};
  const pending = nvPendingOutbox().length;
  const stale = nvStaleMemoryPositions();
  const facts = nvCurrentCanonFacts(stale).length;
  const parts = [];
  parts.push('记忆状态：' + (stale.size ? '原文已改，暂停引用' : nvContinuityLabel(memory.status || 'empty')));
  parts.push('设定事实：' + facts + ' 条');
  parts.push('待处理队列：' + pending + ' 项');
  parts.push('批量：' + nvContinuityLabel(nv.batchState?.mode || 'idle'));
  return parts.join(' · ');
}

function nvRenderContinuityMemory() {
  const el = document.getElementById('nvContinuityMemory');
  if (!el) return;
  const stale = nvStaleMemoryPositions();
  if (stale.size) {
    const chapters = [...stale].map(pos => pos + 1).join('、');
    el.textContent = '第 ' + chapters + ' 章原文已改，记忆暂停引用。请重新定稿后执行后写作队列。';
    return;
  }
  const memory = nv.storyMemory || {};
  const chars = Array.isArray(memory.characters) ? memory.characters : [];
  const rels = Array.isArray(memory.relationships) ? memory.relationships : [];
  const main = memory.mainline || {};
  let html = '';
  const through = memory.throughPosition;
  const covered = Number.isSafeInteger(through) && through >= 0;
  const range = covered ? '覆盖到第 ' + (through + 1) + ' 章' : '暂无覆盖';
  html += '<p class="nv-continuity-meta">' + range + ' · 角色 ' + chars.length + ' · 关系 ' + rels.length + '</p>';
  if (chars.length) {
    html += '<ul class="nv-continuity-list">';
    chars.slice(0, 12).forEach(c => {
      const state = c.currentState || {};
      const detail = [state.location, state.emotionalState, state.currentGoal].filter(Boolean).join(' / ');
      html += '<li><strong>' + esc(c.canonicalName || '') + '</strong>' + (detail ? '：' + esc(detail) : '') + '</li>';
    });
    html += '</ul>';
  } else {
    html += '<p class="nv-continuity-empty">' + (!covered
      ? '先将章节设为定稿，再执行后写作队列，提取故事记忆。'
      : '本次记忆中没有角色状态。') + '</p>';
  }
  if (main.currentArc || main.currentObjective) {
    html += '<p class="nv-continuity-meta">主线：' + esc(main.currentArc || '—') + ' · 目标：' + esc(main.currentObjective || '—') + '</p>';
  }
  el.innerHTML = html;
}

function nvRenderContinuityCanon() {
  const el = document.getElementById('nvContinuityCanon');
  if (!el) return;
  const facts = nvCurrentCanonFacts();
  let html = '';
  if (!facts.length) {
    html += '<p class="nv-continuity-empty">暂无设定事实。可从已定稿章节提取。</p>';
    el.innerHTML = html;
    return;
  }
  const grouped = new Map();
  facts.forEach(f => {
    const list = grouped.get(f.kind) || [];
    list.push(f);
    grouped.set(f.kind, list);
  });
  html += '<ul class="nv-continuity-list">';
  grouped.forEach((list, kind) => {
    html += '<li><strong>' + esc(nvContinuityLabel(kind)) + '</strong>（' + list.length + '）</li>';
    list.slice(0, 6).forEach(f => {
      html += '<li class="nv-continuity-sub">· ' + esc(f.canonicalName || '') + '：' + esc(f.summary || '') + '</li>';
    });
  });
  html += '</ul>';
  el.innerHTML = html;
}

function nvRenderContinuityStyle() {
  const el = document.getElementById('nvContinuityStyle');
  if (!el) return;
  const profile = nv.styleProfileV2;
  let html = '';
  if (!profile) {
    html += '<p class="nv-continuity-empty">尚无量化画像。攒够章节后点击「生成风格画像」。</p>';
    el.innerHTML = html;
    return;
  }
  const global = profile.global || {};
  html += '<ul class="nv-continuity-list">';
  Object.keys(global).forEach(key => {
    const dim = global[key] || {};
    html += '<li><strong>' + esc(nvContinuityLabel(key)) + '</strong>：' + esc(dim.instruction || '—') + '</li>';
  });
  html += '</ul>';
  const variants = Array.isArray(profile.sceneVariants) ? profile.sceneVariants : [];
  if (variants.length) {
    html += '<p class="nv-continuity-meta">场景变体：' + esc(variants.map(v => nvContinuityLabel(v.sceneType)).filter(Boolean).join('、')) + '</p>';
  }
  const coverage = profile.coverage || {};
  html += '<p class="nv-continuity-meta">源章节 ' + esc(String(coverage.sourceChapterCount || 0))
    + ' 章 · 采样 ' + esc(String(coverage.sampledChapterCount || 0)) + ' 章 / ' + (nv.styleSamples?.length || 0) + ' 段</p>';
  el.innerHTML = html;
}

function nvRenderContinuityBatch() {
  const el = document.getElementById('nvContinuityBatch');
  if (!el) return;
  const batch = nv.batchState || {};
  const hasPlan = !!batch.plan?.length;
  for (const [action, unavailable] of Object.entries({
    nv_batchPrepare: _nvBatchRunning, nv_batchStart: _nvBatchRunning || !hasPlan || batch.mode === 'finished',
    nv_batchStop: !_nvBatchRunning || batch.mode !== 'running', nv_clearBatch: _nvBatchRunning || !hasPlan
  })) {
    const btn = document.querySelector('[data-action="' + action + '"]');
    if (btn) btn.disabled = unavailable;
  }
  let html = '';
  html += '<p class="nv-continuity-meta">状态：' + esc(nvContinuityLabel(batch.mode || 'idle')) + ' · 计划 ' + ((batch.plan || []).length) + ' 章</p>';
  if (batch.error) html += '<p class="nv-continuity-meta">' + esc(batch.error) + '</p>';
  if ((batch.plan || []).length) {
    html += '<ul class="nv-continuity-list">';
    batch.plan.forEach(item => {
      const chapter = nv.outline.chapters.find(c => c.id === item.targetChapterId);
      html += '<li>' + esc(String(item.index)) + '. ' + esc(chapter?.title || item.targetChapterId || '')
        + (item.completed ? ' · 已定稿' : ' · 待写')
        + (item.draft && batch.mode === 'blocked' ? '<details><summary>查看保留初稿</summary><pre>' + esc(item.draft) + '</pre></details>' : '') + '</li>';
    });
    html += '</ul>';
  }
  const gateLog = batch.gateLog || [];
  if (gateLog.length) {
    html += '<p class="nv-continuity-meta">最近检查：</p><ul class="nv-continuity-list">';
    gateLog.slice(0, 5).forEach(g => {
      const title = nv.outline.chapters.find(c => c.id === g.chapterId)?.title || '原目标章';
      const reasons = [...new Set(g.blockers || [])].map(nvContinuityLabel);
      html += '<li>' + (g.pass ? '✓ ' : '✕ ') + esc(title) + (g.pass ? '' : '：' + esc(reasons.join('、'))) + '</li>';
    });
    html += '</ul>';
  }
  el.innerHTML = html;
}

function nvRenderContinuityGovernor() {
  const el = document.getElementById('nvContinuityGovernor');
  if (!el) return;
  const profiles = nv.governorProfiles || {};
  const usage = nv.usage || {};
  let html = '';
  html += '<p class="nv-continuity-meta">已记录 ' + (usage.calls?.length || 0) + ' 次调用（最多 300 条） · 累计输入 ' + esc(String(usage.totalInputTokens || 0)) + ' · 输出 ' + esc(String(usage.totalOutputTokens || 0)) + ' tokens</p>';
  const keys = Object.keys(profiles);
  if (keys.length) {
    html += '<ul class="nv-continuity-list">';
    keys.slice(0, 8).forEach(key => {
      const p = profiles[key] || {};
      html += '<li>' + esc(key) + '：' + esc(p.state || '') + ' · 系数 ' + esc(String(p.recommendedScale ?? 1)) + '</li>';
    });
    html += '</ul>';
  } else {
    html += '<p class="nv-continuity-empty">尚无治理档案（每次调用后自动积累）。</p>';
  }
  const pending = nvPendingOutbox();
  if (pending.length) {
    html += '<p class="nv-continuity-meta">队列：' + pending.map(item => esc(nvContinuityLabel(item.kind)) +
      (item.status === 'failed' ? '（失败：' + esc(item.lastError || '请重试') + '）' : '（待处理）')).join('、') + '</p>';
  }
  el.innerHTML = html;
}

function nvRenderContinuityCenter() {
  const status = document.getElementById('nvContinuityStatus');
  if (status) status.textContent = nvContinuityStatusLine();
  const run = document.querySelector('[data-action="nv_runOutboxNow"]');
  const checkpoint = document.querySelector('[data-action="nv_runCheckpoint"]');
  const pending = nvPendingOutbox().length;
  if (run) run.disabled = !pending || nvOutboxRuns.has(nv);
  const through = nv.storyMemory?.throughPosition;
  if (checkpoint) checkpoint.disabled = !!pending || !Number.isSafeInteger(through) || through < 0 || !!nvStaleMemoryPositions().size;
  nvRenderContinuityMemory();
  nvRenderContinuityCanon();
  nvRenderContinuityStyle();
  nvRenderContinuityBatch();
  nvRenderContinuityGovernor();
}

function nvOpenContinuity() {
  const modal = document.getElementById('nvContinuityModal');
  if (!modal) return;
  const count = document.getElementById('nvBatchCount');
  if (count) count.value = String(nv.batchState?.plan?.length || 3);
  nvRenderContinuityCenter();
  modal.classList.add('open');
}

function nvRefreshContinuity() {
  nvRenderContinuityCenter();
}

async function nvRunCheckpointNow() {
  const memory = nvGetStoryMemory();
  if (!memory?.normalizeState) {
    window.showToast?.('故事记忆模块未加载', 'error');
    return;
  }
  const position = nv.storyMemory?.throughPosition;
  if (nvStaleMemoryPositions().size) {
    window.showToast?.('原文已改，请先重新定稿并完成提取', 'warning');
    return;
  }
  if (!Number.isSafeInteger(position) || position < 0 || nvPendingOutbox().length) {
    window.showToast?.('请先完成章节状态与设定提取，再生成检查点', 'warning');
    return;
  }
  const result = await nvProcessCheckpointTask({
    id: uid(),
    payload: { throughPosition: position }
  });
  nvRenderContinuityCenter();
  window.showToast?.(result.ok ? '记忆检查点已生成（覆盖到第 ' + (position + 1) + ' 章）' : '检查点生成失败', result.ok ? 'success' : 'error');
}

async function nvRunCanonExtractNow() {
  const target = nvFinalizedChapters()[nvFinalizedChapters().length - 1];
  if (!target) {
    window.showToast?.('还没有已定稿章节可提取', 'warning');
    return;
  }
  if (nvPendingOutbox().length || _nvBatchRunning) {
    window.showToast?.('请先完成当前后写作队列或批次', 'warning');
    return;
  }
  nvEnqueueOutbox('canonExtract', { chapterId: target.id, title: target.title || '' }, nvChapterPosition(target.id));
  const run = await nvRunPostWritingOutbox({ chapterId: target.id });
  const failed = run.results.find(r => !r.ok);
  const added = run.results.reduce((total, r) => total + (r.detail?.added || 0), 0);
  nvRenderContinuityCenter();
  window.showToast?.(failed ? '提取失败：' + failed.reason : '新增 ' + added + ' 条设定事实', failed ? 'error' : 'success');
}

async function nvBuildStyleProfileV2Now() {
  const analytics = nvGetStyleAnalytics();
  if (!analytics?.computeStatistics || !analytics?.sampleChapters) {
    window.showToast?.('风格量化模块未加载', 'error');
    return;
  }
  const chapters = nvFinalizedChapters();
  if (chapters.length < 1) {
    window.showToast?.('至少需要一章已定稿内容', 'warning');
    return;
  }
  const digest = nvGetDigest();
  const sourceFingerprint = digest?.fingerprintOf
    ? digest.fingerprintOf(chapters.map(c => c.content || ''))
    : String(chapters.length);
  const samples = analytics.sampleChapters(
    chapters.map(c => ({ id: c.id, content: c.content || '' })),
    sourceFingerprint
  );
  const stats = analytics.computeStatistics(chapters.map(c => c.content || '').join('\n\n'));
  const sceneKinds = analytics.SCENE_TYPES || ['combat', 'emotional', 'everyday', 'suspense', 'transition'];
  const punctuation = Object.entries(stats.punctuation?.frequent || {}).sort((a, b) => b[1] - a[1])[0]?.[0];
  const profile = {
    schemaVersion: 2,
    global: {
      narrative: { instruction: '以场景推进叙事，避免大段说明', confidence: 0.6 },
      syntax: { instruction: '句子平均长度约' + Math.round(stats.sentenceLength?.mean || 0) + '字', confidence: 0.6 },
      diction: { instruction: punctuation ? '常用标点是「' + punctuation + '」' : '沿用原文标点习惯', confidence: 0.5 },
      tone: { instruction: '感叹、疑问等句末标点占比约' + Math.round(stats.punctuation.emotionalTerminalRatio * 100) + '%', confidence: 0.5 },
      rhythm: { instruction: '段落平均长度约' + Math.round(stats.paragraphLength?.mean || 0) + '字', confidence: 0.5 },
      description: { instruction: '环境描写占比约' + Math.round((stats.functionalRatios?.environment || 0) * 100) + '%', confidence: 0.5 },
      dialogue: { instruction: '对话占比约' + Math.round((stats.dialogue?.ratio || 0) * 100) + '%', confidence: 0.6 },
      informationReveal: { instruction: '信息随情节逐步释放', confidence: 0.5 }
    },
    boundaryLocalDelta: { instruction: '章首章尾可略作偏移，场景型切换处收束', confidence: 0.4 },
    sceneVariants: sceneKinds.map(sceneType => ({
      sceneType,
      instructions: ['按该场景类型的常规节奏推进'],
      avoid: [],
      confidence: 0.4
    })),
    characterVoices: [],
    globalAvoid: [],
    coverage: {
      sourceChapterCount: chapters.length,
      sampledChapterCount: new Set(samples.map(s => s.chapterId)).size,
      sampledKinds: [...new Set(samples.map(s => s.kind))]
    }
  };
  const validated = analytics.validateProfile(profile, { samples });
  if (!validated.ok) {
    window.showToast?.('风格画像校验未通过：' + (validated.errors?.[0] || '未知'), 'error');
    return;
  }
  // 用校验后的画像落库（coercion 结果才是可用的规范形态）
  nv.styleProfileV2 = validated.coerced || profile;
  nv.styleSamples = samples;
  if (!nvPersistNow().ok) { window.showToast?.('画像已生成，请先导出项目以免丢失', 'error'); return; }
  nvRenderContinuityCenter();
  window.showToast?.('风格画像已生成（采样 ' + samples.length + ' 段）', 'success');
}

async function nvRunOutboxNow() {
  const result = await nvRunPostWritingOutbox({ retryFailed: true });
  nvRenderContinuityCenter();
  const okCount = result.results.filter(r => r.ok).length;
  window.showToast?.('后写作队列处理完成：' + okCount + '/' + result.processed + ' 成功', okCount === result.processed ? 'success' : 'warning');
}

// ===== 连续性框架服务层 =====
// 门禁 / 修复闭环 / 后写作队列 / 批量 / 治理
// 设计口径来自 tavo-mini：模型只出「观察/补丁」，确定性计算（字数、偏移、覆盖）全在客户端。

const NV_REPAIR_SYSTEM = '你是小说定点修复器。你会收到一段章节正文和若干问题。\n'
  + '请只针对问题做最小必要修改，并输出 JSON 格式的修复工作包，不要输出其他内容：\n'
  + '{"issues":[{"severity":"error","start":0,"end":0,"message":"问题描述"}],'
  + '"patches":[{"start":0,"end":0,"replacement":"替换后的文本"}]}\n\n'
  + '规则：\n'
  + '1. start/end 是正文中的字符偏移量（UTF-16，左闭右开），必须准确指向要改写的片段\n'
  + '2. replacement 是替换后的完整文本，不要包含任何解释或标记\n'
  + '3. 纯插入时 start 与 end 相同，且必须落在段落边界\n'
  + '4. 每个严重问题（severity 为 error 或 blocking）都必须被至少一个 patch 覆盖\n'
  + '5. 不要重写未提及的部分，不要改变原有文风';

const NV_MEMORY_OBSERVATION_SYSTEM = '你是故事状态观察员。你会收到一章小说正文。\n'
  + '请只输出 JSON 格式的观察列表，不要输出其他内容：\n'
  + '{"observations":[{"kind":"character","op":"new","name":"林砚","initialState":{"location":"北城钟楼","physicalState":"","emotionalState":"","currentGoal":"","knowledge":[],"possessions":[],"secrets":[]},'
  + '"field":"location","value":"北城钟楼","from":"甲","to":"乙",'
  + '"evidence":[{"chapterId":1,"charStart":0,"charEnd":4,"quote":"原文片段"}]}]}\n\n'
  + '字段说明：\n'
  + '- kind：character（角色）/ relationship（关系）/ mainline（主线）\n'
  + '- character：角色第一次出现用 op="new" 并写 name 与 initialState；角色已存在且状态变化用 op="state"，'
  + 'field 只能是 location/physicalState/emotionalState/currentGoal/status，value 写新值；'
  + '获得物品或知识用 op="add"，失去用 op="remove"，field 只能是 knowledge/possessions/secrets\n'
  + '- relationship：必须写 from 与 to 两个角色名，op 用 new/update，relationType 写关系类型\n'
  + '- mainline：op 用 arc/objective/conflict/thread/foreshadowing/timeline/beat，value 写内容，field 写主线字段名\n'
  + '- evidence.chapterId 是章节序号（从 1 开始，正文所属那一章）\n'
  + '- evidence.charStart/charEnd 是正文里的字符起止位置（左闭右开），quote 必须是从该位置起连续出现的原文\n\n'
  + '规则：\n'
  + '1. 只记录本章正文中真实出现的变化，不要推测\n'
  + '2. 每个观察最多给 3 条证据；证据位置必须准确落在正文范围内，quote 必须与原文逐字一致\n'
  + '3. 没有可靠证据的观察不要输出';

const NV_CANON_EXTRACT_SYSTEM = '你是设定事实提取员。你会收到一章小说正文和已有设定。\n'
  + '请只输出 JSON 格式的事实列表，不要输出其他内容：\n'
  + '{"facts":[{"kind":"world_rule|character|state|relationship|plot_thread|experience|knowledge|timeline_event",'
  + '"canonicalName":"实体或规则名","summary":"一句话事实","detail":"细节补充",'
  + '"constraintLevel":"hard|strong|reference","charStart":0,"charEnd":0,"quotePreview":"原文片段"}]}\n\n'
  + '规则：\n'
  + '1. 只记录会长期成立的事实（世界观规则、角色属性、关系、长期设定），不要记录一次性事件细节\n'
  + '2. charStart/charEnd 是正文里的字符起止位置（左闭右开），quotePreview 必须是该位置的原文片段\n'
  + '3. 与已有设定冲突时不要输出该条\n'
  + '4. 不要重复输出已有设定中的事实';

// —— 本地质量门 ——
function nvRunLocalFinalGate(body, options = {}) {
  const gates = nvGetQualityGates();
  if (!gates?.localFinalGate) return { verdict: 'hard_block', hardReasons: ['质量检查模块未加载'] };
  const issues = Array.isArray(options.issues) ? options.issues : [];
  const result = gates.localFinalGate({
    body: String(body || ''),
    revisionApplied: options.revisionApplied !== false,
    finishReason: options.finishReason || 'stop',
    issues,
    lengthRange: options.lengthRange || null
  });
  const gate = {
    verdict: result.verdict || 'pass',
    reasons: result.reasons || [],
    hardReasons: result.hardReasons || [],
    advisoryReasons: result.advisoryReasons || [],
    repetitionRatio: result.repetitionRatio,
    leakMarkers: result.leakMarkers || []
  };
  // 自由续写允许短片段：正文坍缩在续写模式下只作提示，不否决。
  if (options.allowShortBody === true && gate.hardReasons.length === 1 && gate.hardReasons[0] === 'body_collapse') {
    gate.verdict = 'advisory';
    gate.hardReasons = [];
    gate.reasons = gate.reasons.filter(reason => reason !== 'body_collapse');
    gate.advisoryReasons = [...gate.advisoryReasons, 'body_collapse'];
  }
  return gate;
}

// 允许代码围栏、解释文字和多段 JSON；括号在引号内不计。报告格式只是建议，
// 但解析失败不能吞掉明确标出的严重问题。残缺报告绝不凭空补偏移。
function nvFeedbackPackets(raw) {
  const text = String(raw || '');
  const packets = [];
  const severe = /["']?\bseverity["']?\s*[:：]\s*["']?(?:error|blocking)\b|["']errors["']\s*:\s*\[\s*[^\s\]]/i;
  let start = -1, depth = 0, quoted = false, cursor = 0, unresolved = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!depth) {
      if (c !== '{' && c !== '[') continue;
      unresolved ||= severe.test(text.slice(cursor, i));
      start = i;
      depth = 1;
      continue;
    }
    if (quoted && c === '\\') { i++; continue; }
    if (c === '"') { quoted = !quoted; continue; }
    if (quoted) continue;
    if (c === '{' || c === '[') depth++;
    if (c !== '}' && c !== ']') continue;
    if (--depth) continue;
    cursor = i + 1;
    const part = text.slice(start, cursor);
    try { packets.push(JSON.parse(part)); }
    catch { unresolved ||= severe.test(part); }
  }
  if (unresolved || severe.test(text.slice(cursor))) {
    packets.push({ errors: [{ message: '严重问题报告不完整，无法核对原文' }] });
  }
  return packets;
}

// 严重性的唯一来源是审阅/核查本身。终审若移动了原句，只能用唯一逐字匹配重新定位。
function nvCollectSevereIssues(reviewFeedback, factCheckFeedback, draft, proof) {
  const issues = [];
  const collect = (items, fallback) => {
    const list = Array.isArray(items) ? items : (items ? [items] : []);
    for (const item of list) {
      if (item == null || item === '') continue;
      const level = String(item.severity || '').trim().toLowerCase();
      const severity = level === 'blocking' || level === 'error' ? level : fallback;
      const issue = { severity, message: String(item.message || item.description || item) };
      if (item.subtype === 'chapter_length') {
        // 整章篇幅只作建议，不虚构正文偏移。
        issues.push({ ...issue, severity: 'warning' });
        continue;
      }
      const { start, end } = item;
      const hasSpan = Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
        start >= 0 && end > start && end <= draft.length;
      const quote = hasSpan ? draft.slice(start, end) : String(item.quote || '');
      const consistent = quote && (!item.quote || quote === item.quote) &&
        (hasSpan || (draft.indexOf(quote) >= 0 && draft.indexOf(quote) === draft.lastIndexOf(quote)));
      if (consistent) {
        const at = hasSpan && proof.slice(start, end) === quote ? start :
          (proof.indexOf(quote) === proof.lastIndexOf(quote) ? proof.indexOf(quote) : -1);
        if (at >= 0) Object.assign(issue, { start: at, end: at + quote.length, quote });
      }
      issues.push(issue);
    }
  };
  for (const input of [reviewFeedback, factCheckFeedback]) {
    for (const packet of nvFeedbackPackets(input)) {
      if (Array.isArray(packet) || packet.severity) collect(packet, 'warning');
      collect(packet.issues, 'warning');
      collect(packet.suggestions, 'suggestion');
      collect(packet.errors, 'error');
      collect(packet.warnings, 'warning');
    }
  }
  return [...new Map(issues.map(item => [JSON.stringify(item), item])).values()];
}

// —— 定点修复闭环 ——
async function nvRunRepairLoop(body, issues, sharedPrefix, options = {}) {
  const patchTool = nvGetRepairPatch();
  if (!patchTool?.parse || !patchTool?.apply || !patchTool?.coverageClosure) {
    return { ok: false, body: String(body || ''), reason: 'repair_module_missing' };
  }
  const severe = issues.filter(issue => issue.severity === 'error' || issue.severity === 'blocking');
  if (!severe.length) return { ok: false, body: String(body || ''), reason: 'no_severe_issue' };

  if (severe.some(issue => !Number.isSafeInteger(issue.start))) {
    return { ok: false, reason: '严重问题无法在终审稿逐字定位' };
  }
  const maxRounds = Math.min(3, Math.max(1, Math.floor(Number(nv.pipelineConfig?.repairMaxRounds) || 1)));
  let reason;
  const prompt = '以下是待修复的章节正文：\n\n---BEGIN---\n' + body + '\n---END---\n\n'
    + '需要处理的问题（相对于正文起点）：\n' + JSON.stringify(severe) + '\n请输出 JSON 修复工作包。';
  const { messages } = await nvBuildContextEnvelope({
    userPrompt: prompt, verbatim: true,
    scenario: '定点修复', maxOutputTokens: options.maxOutputTokens || 2000, sharedPrefix,
    systemOverride: NV_REPAIR_SYSTEM, systemOverrideTitle: '定点修复系统提示'
  });
  // 只有失败的工作包可重试；成功后不拿旧位置重复改写。
  for (let round = 0; round < maxRounds; round++) {
    if (!options.current()) return { ok: false, reason: '任务已变化' };
    let truncated = false;
    const raw = await nvCallLLM(messages, options.maxOutputTokens || 2000, '定点修复', {
      onMeta: m => { truncated = m.finishReason === 'length'; }
    });
    if (truncated || !raw) { reason = '修复包为空或被截断'; continue; }
    const parsed = patchTool.parse(raw);
    const patches = parsed.patches;
    if (!parsed.ok || !patchTool.validate(patches, body.length, body).ok ||
        patches.some(p => body.slice(p.start, p.end) === p.replacement)) {
      reason = '修复包无效或未改变原文'; continue;
    }
    if (!patchTool.coverageClosure(severe, patches).closed) {
      reason = '修复包没有覆盖全部严重问题'; continue;
    }
    const result = patchTool.apply(body, patches);
    if (!result.skipped.length && result.applied.length === patches.length && result.body !== body) {
      return { ok: true, body: result.body, applied: result.applied };
    }
    reason = '修复包未完整应用';
  }
  return { ok: false, reason };
}

// 三个入口共用一个终稿裁决。空响应不是初稿；导入旧开关不能绕开硬拦。
async function nvResolveFinal(session, text, options) {
  const body = String(text || '');
  const issues = nvCollectSevereIssues(session.reviewFeedback, session.factCheckFeedback, session.draftText, body);
  const settings = { issues, finishReason: options.finishReason, allowShortBody: options.allowShortBody };
  const gate = nvRunLocalFinalGate(body, settings);
  const assertSafe = result => {
    if (result.verdict !== 'hard_block') return;
    const labels = { finish_length: '终审被截断', body_empty: '终审为空', body_collapse: '正文不足 1000 汉字',
      protocol_leak: '协议标记混入正文', repetition_degeneration: '重复过多', revision_not_applied: '修复未完成' };
    throw new Error(result.hardReasons.map(r => labels[r] || r).join('、'));
  };
  assertSafe(gate);
  if (!issues.some(i => i.severity === 'error' || i.severity === 'blocking')) {
    return { finalText: body, gate };
  }
  if (nv.pipelineConfig?.repairLoopEnabled === false) throw new Error('严重问题未修复');
  if (options.current()) options.onRepair?.();
  const repair = await nvRunRepairLoop(body, issues, session.sharedPrefix, options);
  if (!repair.ok) throw new Error(repair.reason);
  const postGate = nvRunLocalFinalGate(repair.body, { ...settings, issues: [], revisionApplied: true });
  assertSafe(postGate);
  return { finalText: repair.body, gate: postGate, repair: { ok: true, applied: repair.applied.length } };
}

// —— 后写作队列（outbox）——
function nvEnqueueOutbox(kind, payload, targetPosition) {
  const item = {
    id: uid(),
    kind,
    status: 'pending',
    attempts: 0,
    targetPosition: targetPosition == null ? null : Number(targetPosition),
    payload: payload || null,
    createdAt: Date.now()
  };
  nv.postWritingOutbox = Array.isArray(nv.postWritingOutbox) ? nv.postWritingOutbox : [];
  const chapter = nv.outline.chapters.find(c => c.id === payload?.chapterId);
  if (chapter) item.payload = { ...payload, bodyHash: nvBatchHash(chapter.content) };
  // 永不截断未完成工作，历史只保留最近 40 项。
  nv.postWritingOutbox.push(item);
  const history = nv.postWritingOutbox.filter(t => t.status === 'done' || t.status === 'applied');
  const expired = new Set(history.slice(0, Math.max(0, history.length - 40)));
  nv.postWritingOutbox = nv.postWritingOutbox.filter(t => !expired.has(t));
  nvAutoSave();
  return item;
}

function nvPendingOutbox() {
  const order = { stateExtraction: 0, canonExtract: 1, checkpoint: 2 };
  return (nv.postWritingOutbox || []).filter(item => item.status === 'pending' || item.status === 'failed')
    .sort((a, b) => (a.targetPosition ?? 0) - (b.targetPosition ?? 0) || order[a.kind] - order[b.kind]);
}

// 写作完成后自动排队：状态提取 + 设定提取 +（按批）记忆检查点
function nvSchedulePostWriting(chapterId) {
  const position = nvChapterPosition(chapterId);
  const chapter = nv.outline.chapters.find(c => c.id === chapterId);
  if (!chapter) return [];
  for (const old of nvPendingOutbox()) {
    if (old.payload?.chapterId === chapterId && old.payload.bodyHash !== nvBatchHash(chapter.content)) {
      old.status = 'done';
      old.lastError = '已由新版原文替代';
    }
  }
  const scheduled = [];
  scheduled.push(nvEnqueueOutbox('stateExtraction', { chapterId, title: chapter.title || '' }, position));
  scheduled.push(nvEnqueueOutbox('canonExtract', { chapterId, title: chapter.title || '' }, position));
  const memory = nvGetStoryMemory();
  const sinceCheckpoint = nv.outline.chapters.filter((c, i) => i <= position && (c.content || '').trim()).length;
  const policy = { size: memory?.DEFAULT_BATCH_SIZE || 3, maxSize: memory?.DEFAULT_MAX_BATCH_SIZE || 10, interval: memory?.DEFAULT_INTERVAL || 10 };
  if (sinceCheckpoint > 0 && sinceCheckpoint % policy.size === 0 && position >= (nv.storyMemory?.throughPosition ?? -1)) {
    scheduled.push(nvEnqueueOutbox('checkpoint', { chapterId, throughPosition: position }, position));
  }
  return scheduled;
}

function nvOutboxSourceCurrent(task, chapter) {
  return nv.postWritingOutbox.includes(task) && nv.outline.chapters[task.targetPosition] === chapter &&
    chapter?.id === task.payload?.chapterId && nvBatchHash(chapter.content) === task.payload?.bodyHash;
}

async function nvExtractionRequest(task, chapter, prompt, scenario, systemOverride) {
  if (!nvOutboxSourceCurrent(task, chapter)) throw new Error('原文或章节位置已变化');
  const { messages } = await nvBuildContextEnvelope({
    userPrompt: prompt, scenario, systemOverride, systemOverrideTitle: scenario,
    verbatim: true, targetPosition: task.targetPosition, maxOutputTokens: 2400
  });
  if (!nvOutboxSourceCurrent(task, chapter)) throw new Error('提取来源已变化');
  let truncated = false;
  const raw = await nvCallLLM(messages, 2400, scenario, {
    onMeta: m => { truncated = m.finishReason === 'length'; }
  });
  if (truncated || !raw) throw new Error('提取响应为空或被截断');
  if (!nvOutboxSourceCurrent(task, chapter)) throw new Error('写作内容已变化，已丢弃过期结果');
  return raw;
}

// 修订或删除后不能把新观察继续叠在旧结论上。只重放已有章内观察缓存，
// 每条先用当前正文重新验引文，再经同一编译/合并路径。不会隐式发起模型请求。
function nvReplayChapterObservations(memory) {
  let state = memory.createEmptyState();
  nv.outline.chapters.forEach((ch, pos) => {
    const source = ch.continuitySource;
    if (ch.status !== 'final' || !Array.isArray(source?.observations) ||
        source.chapterId !== ch.id || source.bodyHash !== nvBatchHash(ch.content)) return;
    const ctx = { throughPosition: pos, chapters: [{ id: pos + 1, position: pos, content: ch.content }] };
    const observations = source.observations.map(obs => ({
      ...obs, evidence: (Array.isArray(obs?.evidence) ? obs.evidence : [])
        .filter(e => e?.chapterId === source.chapterNo)
        .map(e => ({ ...e, chapterId: pos + 1, position: pos }))
    }));
    const parsed = memory.parseObservations(JSON.stringify(observations), ctx);
    if (observations.length && !parsed.ok) return;
    const patch = memory.compilePatch(parsed.observations, ctx);
    if (!patch.ok && parsed.observations.length) return;
    state = memory.applyPatch(state, patch.patch).state;
    state.throughPosition = pos;
  });
  return memory.normalizeState(state).state;
}

function nvForgetChapterProjections(id, position, removed = true) {
  nv.postWritingOutbox = (nv.postWritingOutbox || []).filter(job => job.payload?.chapterId !== id);
  if (removed) {
    for (const job of nv.postWritingOutbox) {
      if (job.targetPosition > position) {
        job.targetPosition--;
        if (job.kind === 'checkpoint' && job.payload) job.payload.throughPosition = job.targetPosition;
      }
    }
  }
  nv.canonFacts = (nv.canonFacts || []).filter(f => f.analysisRunId !== NV_CANON_RUN_ID ||
    f.reviewStatus !== 'confirmed' || f.validFromPosition !== position);
  if (removed) nv.canonFacts = nv.canonFacts.map(f => f.validFromPosition > position
    ? { ...f, validFromPosition: f.validFromPosition - 1 } : f);
  const meta = nv.canonMeta;
  if (Array.isArray(meta?.analyzedRanges)) {
    const prior = meta.analyzedRanges.length;
    meta.analyzedRanges = meta.analyzedRanges.filter(r => !(r.fromChapterId === id && r.toChapterId === id));
    meta.analyzedChapterCount = Math.max(0, (meta.analyzedChapterCount || 0) - (prior - meta.analyzedRanges.length));
  }
  const memory = nvGetStoryMemory();
  if (memory && position <= (nv.storyMemory?.throughPosition ?? -1)) {
    nv.storyMemory = nvReplayChapterObservations(memory);
    if (nv.storyMemory.throughPosition >= 0) {
      nv.storyMemory.metadata.status = 'dirty';
      nv.storyMemory.metadata.dirtyFromPosition = Math.min(position, nv.storyMemory.throughPosition);
    }
  }
}

async function nvProcessStateExtractionTask(task) {
  const memory = nvGetStoryMemory();
  if (!memory?.parseObservations) return { ok: false, reason: 'module_missing' };
  const chapter = nv.outline.chapters.find(c => c.id === task.payload?.chapterId);
  if (!chapter || !(chapter.content || '').trim()) return { ok: false, reason: 'chapter_empty' };
  const position = nvChapterPosition(chapter.id);
  const chapterNo = position >= 0 ? position + 1 : 1;
  const prompt = '以下是章节「' + (chapter.title || '') + '」（第 ' + chapterNo + ' 章）的正文：\n\n---BEGIN---\n' + chapter.content + '\n---END---\n\n'
    + '请输出观察列表（evidence.chapterId 填 ' + chapterNo + '）。';
  const raw = await nvExtractionRequest(task, chapter, prompt, '状态提取', NV_MEMORY_OBSERVATION_SYSTEM);
  const parsed = memory.parseObservations(raw, {
    entityNames: nv.resources.characters.map(c => c.name).filter(Boolean),
    chapters: [{ id: chapterNo, position, content: chapter.content }]
  });
  if (!parsed.ok && parsed.errors.length) return { ok: false, reason: '观察格式或原文证据无效', errors: parsed.errors };
  const patch = memory.compilePatch(parsed.observations, {
    throughPosition: position,
    chapters: [{ id: chapterNo, position, content: chapter.content }]
  });
  if (!patch.ok && parsed.observations.length) return { ok: false, reason: '观察未通过证据检查', warnings: patch.warnings };
  const prior = nv.storyMemory || memory.createEmptyState();
  const changed = nvStaleMemoryPositions().has(position);
  if (changed) {
    nv.canonFacts = nv.canonFacts.filter(f => f.analysisRunId !== NV_CANON_RUN_ID ||
      f.reviewStatus !== 'confirmed' || f.validFromPosition !== position);
  }
  chapter.continuitySource = {
    chapterId: chapter.id, chapterNo, bodyHash: task.payload.bodyHash, observations: parsed.observations
  };
  // 同一旧稿重复定稿不重复合并；历史章换稿则按现有大纲重放。
  if (changed || (position < prior.throughPosition && !nv.postWritingOutbox.some(job =>
    job.kind === 'stateExtraction' && job.status === 'done' && !job.lastError && job.payload?.chapterId === chapter.id))) {
    nv.storyMemory = nvReplayChapterObservations(memory);
  } else if (position > (prior.throughPosition ?? -1)) {
    const applied = memory.applyPatch(prior, patch.patch);
    nv.storyMemory = memory.normalizeState({ ...applied.state, throughPosition: position }).state;
  }
  // 提取后的记忆是「待 checkpoint」的脏状态：指纹用模块自己的口径重算，
  // 不用外部 digest 覆盖（两者算法不同，覆盖会让漂移检测失真）。
  nv.storyMemory.metadata.status = 'dirty';
  nv.storyMemory.metadata.dirtyFromPosition = Math.min(prior.metadata?.dirtyFromPosition ?? position, position);
  return { ok: true, observations: parsed.observations.length };
}

// 设定台账的稳定口径：一个项目 = 一个快照 + 一个滚动分析轮，
// 这样五维门统计的是「目前已确立的设定覆盖面」，而不是某一章的局部覆盖。
const NV_CANON_SNAPSHOT_ID = 'local-snapshot';
const NV_CANON_RUN_ID = 'local-run';

async function nvProcessCanonExtractTask(task) {
  const canon = nvGetCanon();
  if (!canon?.coerceFact) return { ok: false, reason: 'module_missing' };
  const chapter = nv.outline.chapters.find(c => c.id === task.payload?.chapterId);
  if (!chapter || !(chapter.content || '').trim()) return { ok: false, reason: 'chapter_empty' };
  const position = nvChapterPosition(chapter.id);
  const snapshotId = nv.canonMeta?.snapshotId || NV_CANON_SNAPSHOT_ID;
  const existing = nvCurrentCanonFacts().filter(f => f.validFromPosition <= position && (!f.snapshotId || f.snapshotId === snapshotId))
    .map(f => f.canonicalName + '：' + f.summary).join('\n');
  const targets = Array.isArray(task.payload?.rescanTargets) ? task.payload.rescanTargets : [];
  const prompt = '以下是章节「' + (chapter.title || '') + '」（第 ' + (position + 1) + ' 章）的正文：\n\n---BEGIN---\n' + chapter.content + '\n---END---\n\n'
    + (existing ? '已有设定：\n' + existing + '\n\n' : '')
    + (targets.length ? '本轮重点补扫以下维度：' + targets.map(t => t.dimension || t).join('、') + '\n\n' : '')
    + '请输出事实列表。';
  const raw = await nvExtractionRequest(task, chapter, prompt, '设定提取', NV_CANON_EXTRACT_SYSTEM);
  const fenced = String(raw).match(/```(?:json)?\s*([\s\S]*?)```/i);
  let parsed = null;
  try { parsed = JSON.parse(fenced ? fenced[1] : String(raw).trim()); } catch (e) { parsed = null; }
  if (!Array.isArray(parsed?.facts)) return { ok: false, reason: '设定提取缺少事实列表' };
  const list = parsed.facts;
  const added = [];
  list.forEach((item, index) => {
    const factId = Number(nvBatchHash([chapter.id, position, item?.kind, item?.canonicalName, item?.summary, item?.charStart, index].join('|'))) >>> 0;
    const coerced = canon.coerceFact({
      ...item,
      id: factId,
      projectId: 1,
      snapshotId,
      analysisRunId: NV_CANON_RUN_ID,
      validFromPosition: position,
      reviewStatus: 'confirmed'
    });
    if (!coerced?.ok || !coerced.fact) return;
    const fact = coerced.fact;
    // 证据回读校验：偏移越界或引文对不上直接拒（不落库）
    const evidence = canon.validateEvidence(fact, chapter.content, chapter.content.length);
    if (!evidence.ok || !fact.canonicalName.trim() || !fact.summary.trim() ||
        chapter.content.slice(fact.charStart, fact.charEnd) !== fact.quotePreview) return;
    added.push(fact);
  });
  if (list.length && !added.length) return { ok: false, reason: '设定证据无法逐字回读' };
  const before = nv.canonFacts.length;
  if (added.length) nv.canonFacts = canon.dedupeFacts([...nv.canonFacts, ...added]);
  const meta = nv.canonMeta;
  meta.snapshotId = snapshotId;
  // 补扫和重复提取都不是新章。日常提取不改 revision。
  meta.analyzedRanges = meta.analyzedRanges || [];
  if (!meta.analyzedRanges.some(r => r.fromChapterId === chapter.id && r.toChapterId === chapter.id)) {
    meta.analyzedRanges.push({ fromChapterId: chapter.id, toChapterId: chapter.id });
    meta.analyzedChapterCount = (meta.analyzedChapterCount || 0) + 1;
  }
  const currentFacts = nvCurrentCanonFacts();
  const gate = canon.fiveDimGate(currentFacts, {
    runId: NV_CANON_RUN_ID, snapshotId, links: nvBuildCanonLinks(canon, currentFacts)
  });
  const roundsUsed = Math.max(0, Math.floor(Number(task.payload?.rescanRounds) || 0));
  if (!gate.pass && roundsUsed < 2) {
    const rescan = canon.planRescan(gate.missing, roundsUsed, { maxRounds: 2 });
    if (rescan.allowed && rescan.targets.length) {
      nvEnqueueOutbox('canonExtract', { chapterId: chapter.id, title: chapter.title || '',
        rescanTargets: rescan.targets, rescanRounds: roundsUsed + 1 }, position);
    }
  }
  return { ok: true, added: nv.canonFacts.length - before, gate: gate.pass, missing: gate.missing };
}

// 由已有事实合成证据链接（五维门要求事实挂得上 owner 证据，孤儿事实不计数）。
function nvBuildCanonLinks(canon, facts) {
  const list = Array.isArray(facts) ? facts : [];
  const links = [];
  list.forEach(fact => {
    const dimension = canon.KIND_TO_DIMENSION?.[fact.kind];
    const ownerType = dimension ? canon.DIMENSION_OWNER?.[dimension]?.ownerType : null;
    if (!ownerType) return;
    links.push({
      evidenceId: Number(nvBatchHash(String(fact.id) + '|' + String(fact.charStart))) >>> 0,
      ownerType,
      ownerId: fact.id,
      snapshotId: fact.snapshotId || NV_CANON_SNAPSHOT_ID,
      analysisRunId: fact.analysisRunId || NV_CANON_RUN_ID
    });
  });
  return links;
}

async function nvProcessCheckpointTask(task) {
  const memory = nvGetStoryMemory();
  if (!memory?.normalizeState) return { ok: false, reason: 'module_missing' };
  const through = task.payload?.throughPosition;
  const base = nv.storyMemory;
  if (!Number.isSafeInteger(through) || through < 0 || through !== base?.throughPosition || nvStaleMemoryPositions().size ||
      !nv.outline.chapters[through]?.content?.trim() || ['rebuilding', 'failed'].includes(base.metadata.status)) {
    return { ok: false, reason: '尚无匹配的已提取正文' };
  }
  const state = memory.normalizeState({ ...base, throughPosition: through,
    metadata: { ...base.metadata, status: 'clean', dirtyFromPosition: null } }).state;
  nv.storyMemory = state;
  if (!nvPersistNow().ok) return { ok: false, reason: '检查点保存失败，请导出项目' };
  return { ok: true, throughPosition: state.throughPosition };
}

// 一个项目同一时间只有一个消费者。只在用户明确点击重试时再处理失败项。
const nvOutboxRuns = new WeakMap();
async function nvRunPostWritingOutbox(options = {}) {
  const owner = nv;
  if (nvOutboxRuns.has(owner)) return nvOutboxRuns.get(owner);
  const run = nvDrainPostWriting(owner, options);
  nvOutboxRuns.set(owner, run);
  try {
    nvRenderContinuityCenter();
    return await run;
  } finally {
    nvOutboxRuns.delete(owner);
    if (owner === nv) nvRenderContinuityCenter();
  }
}

async function nvDrainPostWriting(owner, options) {
  const results = [];
  while (owner === nv) {
    // 每轮重取：补扫必须先于同章检查点，失败后不能越过它继续。
    const task = nvPendingOutbox()[0];
    if (!task || (task.status === 'failed' && !options.retryFailed) ||
        (options.chapterId && options.chapterId !== task.payload?.chapterId)) break;
    task.attempts = (task.attempts || 0) + 1;
    let result;
    try {
      const chapter = nv.outline.chapters[task.targetPosition];
      if (!chapter || chapter.id !== task.payload?.chapterId) throw new Error('章节位置已变化');
      // 旧文件没有来源哈希，只能由手动执行队列来补齐。
      if (!task.payload.bodyHash && options.retryFailed) task.payload.bodyHash = nvBatchHash(chapter.content);
      if (!nvOutboxSourceCurrent(task, chapter)) throw new Error('目标已更改，请重新采纳相应章节');
      if (!nvPersistNow().ok) throw new Error('本地保存失败，请先导出项目');
      if (task.kind === 'stateExtraction') result = await nvProcessStateExtractionTask(task);
      else if (task.kind === 'canonExtract') result = await nvProcessCanonExtractTask(task);
      else if (task.kind === 'checkpoint') result = await nvProcessCheckpointTask(task);
      else result = { ok: false, reason: '未知队列任务' };
    } catch (error) {
      result = { ok: false, reason: error?.message || '处理失败' };
    }
    if (owner !== nv || task.status === 'done') break;
    task.status = result.ok ? 'done' : 'failed';
    task.lastError = result.ok ? '' : String(result.reason || '');
    if (!nvPersistNow().ok) {
      task.status = 'failed';
      task.lastError = '保存失败，请先导出项目';
      result = { ok: false, reason: task.lastError };
    }
    results.push({ id: task.id, kind: task.kind, ok: !!result.ok, reason: result.reason || '', detail: result });
    nvRenderContinuityCenter();
    if (!result.ok) break;
  }
  return { processed: results.length, results };
}

// —— 输出治理（学习曲线）——
function nvGovernorProfileKey(stage, contract) {
  const governor = nvGetGovernor();
  const cfg = window.getLLMConfig?.() || {};
  const model = cfg.model || 'unknown-model';
  if (governor?.profileKey) return governor.profileKey(stage, model, contract || stage);
  return [stage, model, contract || stage].join('|');
}

function nvGovernorCreateProfile(stage, contract) {
  const governor = nvGetGovernor();
  if (!governor?.createProfile) return null;
  const cfg = window.getLLMConfig?.() || {};
  return governor.createProfile(stage, cfg.model || 'unknown-model', contract || stage);
}

function nvGovernorWireMaxTokens(stage, baseTokens, contract) {
  const governor = nvGetGovernor();
  if (!governor?.wireMaxTokens) return baseTokens;
  nv.governorProfiles = nv.governorProfiles || {};
  const key = nvGovernorProfileKey(stage, contract);
  const profile = nv.governorProfiles[key] || nvGovernorCreateProfile(stage, contract);
  if (!profile) return baseTokens;
  // 只在有学习样本后才生效（BOOTSTRAP_SAFE / PROBATION 保持原值，避免影响既有产出）
  const state = profile.state || 'BOOTSTRAP_SAFE';
  if (state === 'BOOTSTRAP_SAFE' || state === 'PROBATION') return baseTokens;
  // 学习曲线的语义：模型长期只用掉一部分额度 → 给它更贴合实际产量的上限；
  // 越线（截断）→ 临时放宽。所以硬上限取 scale 的上限区间，而不是 base 本身。
  const base = Math.max(1, Math.floor(Number(baseTokens) || 1));
  const scaleMax = governor.CONSTANTS?.SCALE_MAX || 2.5;
  const scaleMin = governor.CONSTANTS?.SCALE_MIN || 0.75;
  const wire = governor.wireMaxTokens(profile, base, Math.floor(base * scaleMax));
  return Math.max(Math.floor(base * scaleMin), Math.min(Math.floor(base * scaleMax), Math.floor(wire || base)));
}

function nvGovernorRecord(stage, baseTokens, actualTokens, contract, finishReason) {
  const governor = nvGetGovernor();
  if (!governor?.record) return;
  nv.governorProfiles = nv.governorProfiles || {};
  const key = nvGovernorProfileKey(stage, contract);
  const profile = nv.governorProfiles[key] || nvGovernorCreateProfile(stage, contract);
  if (!profile) return;
  const wire = Math.max(1, Number(baseTokens) || 1);
  const used = Math.max(0, Number(actualTokens) || 0);
  const truncated = finishReason === 'length';
  const next = governor.record(profile, { wire, used: truncated ? Math.max(wire, used) : used, completed: !truncated, outcome: truncated ? 'fail' : 'ok' });
  nv.governorProfiles[key] = next;
  nvAutoSave();
}

// ===== PIPELINE WRITING MODE =====

const NV_PIPELINE_REVIEW_SYSTEM = '你是一位资深小说审阅编辑。你的职责是从宏观视角审阅文本，关注：\n'
  + '1. 逻辑一致性——情节发展是否合理，有无矛盾\n'
  + '2. 结构完整性——叙事节奏是否得当，场景转换是否自然\n'
  + '3. 基调统一性——文风和情感基调是否前后一致\n'
  + '4. 人物表现——角色言行是否符合其设定和性格\n'
  + '5. 叙事技巧——是否有效运用了展示而非讲述(show not tell)\n\n'
  + '只输出一个 JSON 对象，不要附带解释或代码围栏。格式为 {"strengths":[],"issues":[],"suggestions":[]}。\n'
  + '没有明确问题时，保留空数组，不要编造问题。issues 中各项写 severity、message。'
  + '普通意见用 warning；确有严重问题才用 error 或 blocking，同时提供初稿正文的 UTF-16 半开偏移 start/end 和逐字引文 quote。';

const NV_PIPELINE_FACT_SYSTEM = '你是小说事实核查员。你的职责是验证文本中的事实性内容：\n'
  + '1. 世界观一致性——是否违反已建立的世界规则\n'
  + '2. 角色设定匹配——角色能力、性格、外貌是否与设定一致\n'
  + '3. 时间线逻辑——事件顺序和时间跨度是否合理\n'
  + '4. 前文衔接——是否与前文内容存在矛盾\n'
  + '5. 地理/空间逻辑——场景描述和位置关系是否合理\n\n'
  + '只输出一个 JSON 对象，不要附加文字。没有直接矛盾时输出 {"errors":[],"warnings":[],"confirmed":[]}。\n'
  + '只在现有事实可以明确证伪时填写 errors：每项含 severity（error）、message、初稿正文的 UTF-16 半开偏移 start/end 和逐字引文 quote。'
  + '缺少依据时不要虚构错误。';

const NV_PROOF_OUTPUT = '只返回修改后的故事正文，从第一句直接开始，到末句结束。没有需要修改的地方也只返回原文。不要输出边界符、栏目标题、审阅意见、核查记录或 JSON。';
const NV_PIPELINE_PROOF_SYSTEM = '你是终审校对员。你将收到一份初稿、审阅编辑的意见和事实核查的结果。\n'
  + '请完成以下工作：\n'
  + '1. 根据审阅编辑的建议修改结构性问题\n'
  + '2. 修正事实核查中发现的所有错误\n'
  + '3. 校对字词、标点、格式等微观层面的问题\n'
  + '4. 保持原文的创意优点和叙事风格\n'
  + '5. 确保修改后的文本整体流畅、连贯\n\n'
  + NV_PROOF_OUTPUT;

function nvBuildPipelineDraftInstruction(ch) {
  let instruction = '【任务】你是初稿作者。请为小说章节「' + (ch.title || '未命名') + '」快速创作内容。\n'
    + '专注于创造力和流畅性，释放想象力，避免陷入空白页焦虑。不要担心细节问题，后续会有专门的编辑处理。\n';
  if (ch.synopsis) instruction += '\n章节概要：' + ch.synopsis;

  const existingContent = ch.content || '';
  if (existingContent) {
    const tail = existingContent.length > 1500 ? existingContent.slice(-1500) : existingContent;
    instruction += '\n\n当前章节已有内容（末尾部分）：\n' + tail + '\n\n请从上文结尾处自然续写，不要重复已有内容。';
  } else {
    instruction += '\n\n这是该章节的开头，请创作引人入胜的开篇。';
  }
  return instruction;
}

async function nvPipelineDraftMessages(ch, sharedPrefix, maxOutputTokens) {
  const instruction = nvBuildPipelineDraftInstruction(ch);
  return (await nvBuildContextEnvelope({
    userPrompt: nvProcessMacros(instruction),
    scenario: '流水线初稿',
    maxOutputTokens: maxOutputTokens || 4000,
    sharedPrefix
  })).messages;
}

async function nvPipelineReviewMessages(draftText, ch, sharedPrefix, maxOutputTokens) {
  const userContent = '请审阅以下章节草稿：\n\n---BEGIN---\n' + draftText + '\n---END---\n\n'
    + '请严格按 JSON 格式输出审阅意见。';
  return (await nvBuildContextEnvelope({
    userPrompt: userContent,
    scenario: '流水线审阅',
    maxOutputTokens: maxOutputTokens || 1500,
    sharedPrefix,
    systemOverride: NV_PIPELINE_REVIEW_SYSTEM,
    systemOverrideTitle: '审阅系统提示'
  })).messages;
}

async function nvPipelineFactCheckMessages(draftText, ch, sharedPrefix, maxOutputTokens) {
  const userContent = '请核查以下章节草稿中的事实性问题：\n\n---BEGIN---\n' + draftText + '\n---END---\n\n'
    + '请严格按 JSON 格式输出核查结果。如果没有发现错误，errors 数组为空即可。';
  return (await nvBuildContextEnvelope({
    userPrompt: userContent,
    scenario: '流水线核查',
    maxOutputTokens: maxOutputTokens || 1500,
    sharedPrefix,
    systemOverride: NV_PIPELINE_FACT_SYSTEM,
    systemOverrideTitle: '核查系统提示'
  })).messages;
}

async function nvPipelineProofMessages(draftText, reviewFeedback, factCheckFeedback, ch, sharedPrefix, maxOutputTokens) {
  let userContent = '以下是需要校对修改的初稿：\n\n---BEGIN---\n' + draftText + '\n---END---\n\n';

  if (reviewFeedback) {
    userContent += '【审阅编辑意见】\n' + reviewFeedback + '\n\n';
  }
  if (factCheckFeedback) {
    userContent += '【事实核查结果】\n' + factCheckFeedback + '\n\n';
  }
  if (!reviewFeedback && !factCheckFeedback) {
    userContent += '（审阅和核查阶段未能完成，请直接对初稿进行校对润色。）\n\n';
  }

  userContent += NV_PROOF_OUTPUT;
  return (await nvBuildContextEnvelope({
    userPrompt: userContent,
    scenario: '流水线终审',
    maxOutputTokens: maxOutputTokens || 4000,
    sharedPrefix,
    systemOverride: NV_PIPELINE_PROOF_SYSTEM,
    systemOverrideTitle: '终审系统提示'
  })).messages;
}

function _nvPipelineUpdateProgress(stage, detail) {
  const stageMap = { drafting: 1, reviewing: 2, proofing: 3 };
  if (_nvPipelineState && stageMap[stage]) _nvPipelineState.stage = stage;
  const stageNum = stageMap[stage] || stageMap[_nvPipelineState?.stage] || 1;

  for (let i = 1; i <= 3; i++) {
    const el = document.getElementById('nvPPStage' + i);
    const statusEl = document.getElementById('nvPPStage' + i + 'Status');
    if (!el) continue;

    if (stage === 'done') {
      el.className = 'nv-pipeline-stage done';
      if (statusEl) statusEl.textContent = '完成';
    } else if (stage === 'error' && i <= stageNum) {
      el.className = i === stageNum ? 'nv-pipeline-stage error' : 'nv-pipeline-stage done';
      if (statusEl) statusEl.textContent = i === stageNum ? (detail || '失败') : '完成';
    } else if (i < stageNum) {
      el.className = 'nv-pipeline-stage done';
      if (statusEl) statusEl.textContent = '完成';
    } else if (i === stageNum) {
      el.className = 'nv-pipeline-stage active';
      if (statusEl) statusEl.textContent = detail || '进行中...';
    } else {
      el.className = 'nv-pipeline-stage';
      if (statusEl) statusEl.textContent = '等待';
    }
  }
}

function _nvPipelineShowResult() {
  const result = document.getElementById('nvPipelineResult');
  const finalText = document.getElementById('nvPipelineFinalText');
  const wordCount = document.getElementById('nvPipelineWordCount');
  const actions = document.getElementById('nvPipelineActions');
  const cancel = document.getElementById('nvPipelineCancel');

  if (result) result.classList.remove('hidden');
  if (finalText) finalText.textContent = _nvPipelineState.finalText || '';
  if (wordCount) wordCount.textContent = (_nvPipelineState.finalText || '').length + ' 字';
  if (actions) actions.classList.remove('hidden');
  if (cancel) cancel.style.display = 'none';

  _nvPipelineUpdateProgress('done', '');
  nvFinishPipelineTask('completed');
}

function nvStartPipelineTask() {
  const task = { id: uid(), startedAt: Date.now(), finishedAt: null, status: 'running', mode: nv.meta.mode, title: nv.meta.mode === 'outline' ? (nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId)?.title || '未命名章节') : '自由续写', stages: [] };
  nv.usage.pipelineTasks.unshift(task);
  nv.usage.pipelineTasks = nv.usage.pipelineTasks.slice(0, 80);
  return task.id;
}

function nvFinishPipelineTask(status, error) {
  const task = nv.usage.pipelineTasks.find(t => t.id === _nvPipelineState?.taskId);
  if (!task || task.status !== 'running') return;
  task.status = status;
  task.finishedAt = Date.now();
  task.error = error || '';
  task.outputChars = (_nvPipelineState?.finalText || '').length;
  task.failedStages = [...(_nvPipelineState?.failedStages || [])];
  nvAutoSave();
}

function _nvPipelineCleanup() {
  _nvPipelineRunning = false;
  _nvPipelineState = null;
  _nvPipelineCancelled = false;

  const modal = document.getElementById('nvPipelineModal');
  if (modal) modal.classList.remove('open');

  ['nvPPStage1', 'nvPPStage2', 'nvPPStage3'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.className = 'nv-pipeline-stage';
  });
  ['nvPPStage1Status', 'nvPPStage2Status', 'nvPPStage3Status'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = '等待';
  });
  ['nvPipelineDraft', 'nvPipelineReview', 'nvPipelineFactCheck', 'nvPipelineFinalText'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = '';
  });

  const result = document.getElementById('nvPipelineResult');
  if (result) result.classList.add('hidden');
  const actions = document.getElementById('nvPipelineActions');
  if (actions) actions.classList.add('hidden');
  const cancel = document.getElementById('nvPipelineCancel');
  if (cancel) cancel.style.display = '';
  const cancelAction = document.getElementById('nvPipelineCancelAction');
  if (cancelAction) cancelAction.textContent = '取消流水线';
}

function nvSessionLive(session) {
  return session === _nvPipelineState && session.project === nv && !_nvPipelineCancelled;
}

async function nvFinishInteractiveProof(session, messages, maxTokens, allowShortBody) {
  const current = () => nvSessionLive(session);
  if (!current()) return;
  let finishReason;
  const proof = await callLLMStream(messages, maxTokens, null, null, {
    scenario: '流水线终审', onMeta: m => { finishReason = m.finishReason; }
  });
  if (!current()) return;
  const result = await nvResolveFinal(session, proof, {
    finishReason, allowShortBody, current, maxOutputTokens: maxTokens,
    onRepair: () => _nvPipelineUpdateProgress('proofing', '正在定点修复...')
  });
  if (!current()) return;
  Object.assign(session, result, { stage: 'done' });
  _nvPipelineShowResult();
}

function nvFailInteractive(session, error) {
  if (!nvSessionLive(session)) return;
  session.error = error.message || '生成失败';
  session.finalText = '';
  nvFinishPipelineTask('failed', session.error);
  _nvPipelineUpdateProgress('error', session.error);
  const cancelAction = document.getElementById('nvPipelineCancelAction');
  if (cancelAction) cancelAction.textContent = '关闭';
  const details = document.getElementById('nvPipelineDraft')?.closest?.('details');
  if (details && session.draftText) details.open = true;
  const retained = session.draftText ? '。未写入，可复制初稿' : '';
  window.showToast?.('流水线写作失败：' + session.error + retained, 'error');
  _nvPipelineRunning = false;
  nvPersistNow();
}

async function nvPipelineRun() {
  if (_nvGenerating || _nvPipelineRunning || _nvBatchRunning || nv.meta.mode !== 'outline') return;

  const ch = nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);
  if (!ch) { window.showToast?.('请先选择一个章节', 'error'); return; }

  _nvPipelineRunning = true;
  _nvPipelineCancelled = false;
  const session = _nvPipelineState = {
    project: nv, chapterId: ch.id, mode: nv.meta.mode,
    taskId: nvStartPipelineTask(),
    stage: 'idle',
    draftText: '',
    reviewFeedback: '',
    factCheckFeedback: '',
    finalText: '',
    error: null,
    failedStages: [],
    startTime: Date.now(),
    chapterSnapshot: ch.content || ''
  };

  const config = nv.pipelineConfig || {};
  const modal = document.getElementById('nvPipelineModal');
  if (modal) modal.classList.add('open');

  _nvPipelineUpdateProgress('drafting', '正在生成初稿...');

  try {
    // === SESSION: build shared context/notes once for the whole pipeline ===
    const draftMaxTokens = config.draftMaxTokens || 4000;
    const reviewMax = config.reviewMaxTokens || 1500;
    const factMax = config.factCheckMaxTokens || 1500;
    const proofMax = config.proofMaxTokens || 4000;
    const draftInstruction = nvProcessMacros(nvBuildPipelineDraftInstruction(ch));
    const sharedPrefix = await nvBuildSharedContextPrefix({
      userPrompt: draftInstruction,
      retrievalIntent: draftInstruction,
      scenario: '流水线会话',
      maxOutputTokens: draftMaxTokens
    });
    // Prefetch stage2 local setup before/during draft stream (no second shared build).
    const stage2Prep = {
      reviewMax,
      factMax,
      proofMax,
      factEnabled: config.mode !== 'review'
    };
    if (!nvSessionLive(session)) return;
    _nvPipelineState.sharedPrefix = sharedPrefix;
    _nvPipelineState.stage2Prep = stage2Prep;

    // === STAGE 1: Draft Author ===
    const draftMessages = await nvPipelineDraftMessages(ch, sharedPrefix, draftMaxTokens);
    let draftResult = '';

    if (!nvSessionLive(session)) return;
    await callLLMStream(
      draftMessages,
      draftMaxTokens,
      (chunk, full) => {
        if (!nvSessionLive(session)) return;
        draftResult = full;
        const draftEl = document.getElementById('nvPipelineDraft');
        if (draftEl) draftEl.textContent = full;
      },
      (full) => { draftResult = full; },
      { scenario: '流水线初稿' }
    );

    if (!nvSessionLive(session)) return;
    if (!draftResult) throw new Error('初稿生成失败');

    _nvPipelineState.draftText = draftResult;
    _nvPipelineUpdateProgress('reviewing', '正在审阅和核查...');

    // === STAGE 2: assemble review/fact messages in parallel, then LLM in parallel ===
    const [reviewMessages, factMessages] = await Promise.all([
      nvPipelineReviewMessages(draftResult, ch, sharedPrefix, stage2Prep.reviewMax),
      stage2Prep.factEnabled
        ? nvPipelineFactCheckMessages(draftResult, ch, sharedPrefix, stage2Prep.factMax)
        : Promise.resolve(null)
    ]);

    if (!nvSessionLive(session)) return;
    const [reviewResult, factResult] = await Promise.allSettled([
      nvCallLLM(reviewMessages, stage2Prep.reviewMax, '流水线审阅'),
      stage2Prep.factEnabled ? nvCallLLM(factMessages, stage2Prep.factMax, '流水线核查') : Promise.resolve(null)
    ]);

    if (!nvSessionLive(session)) return;

    if (reviewResult.status === 'fulfilled' && reviewResult.value) {
      _nvPipelineState.reviewFeedback = reviewResult.value;
      const reviewEl = document.getElementById('nvPipelineReview');
      if (reviewEl) reviewEl.textContent = reviewResult.value;
    } else {
      _nvPipelineState.failedStages.push('review');
    }

    let factCheckValue = null;
    if (!stage2Prep.factEnabled) {
      const factEl = document.getElementById('nvPipelineFactCheck');
      if (factEl) factEl.textContent = '（轻量模式：已跳过事实核查）';
    } else if (factResult.status === 'fulfilled' && factResult.value) {
      factCheckValue = factResult.value;
    } else {
      console.warn('[Pipeline] 事实核查首次失败，正在重试...', factResult.status === 'rejected' ? factResult.reason : '返回内容为空');
      try {
        factCheckValue = await nvCallLLM(factMessages, stage2Prep.factMax, '流水线核查重试');
      } catch (e) {
        console.warn('[Pipeline] 事实核查重试失败:', e.message);
      }
    }
    if (!nvSessionLive(session)) return;
    if (factCheckValue) {
      _nvPipelineState.factCheckFeedback = factCheckValue;
      const factEl = document.getElementById('nvPipelineFactCheck');
      if (factEl) factEl.textContent = factCheckValue;
    } else if (stage2Prep.factEnabled) {
      _nvPipelineState.failedStages.push('factCheck');
      const factEl = document.getElementById('nvPipelineFactCheck');
      const reason = factResult.status === 'rejected'
        ? (factResult.reason?.message || '请求失败')
        : '模型返回内容为空';
      if (factEl) factEl.textContent = '（事实核查未能完成：' + reason + '）';
    }

    if (!_nvPipelineState.reviewFeedback && !_nvPipelineState.factCheckFeedback) {
      throw new Error('审阅和核查均失败');
    }

    if (_nvPipelineState.failedStages.length > 0) {
      window.showToast?.('部分审阅阶段失败，将基于可用反馈继续', 'warning');
    }

    _nvPipelineUpdateProgress('proofing', '正在终审校对...');

    // === STAGE 3: Final Proofreader (still full stage; reuses sharedPrefix) ===
    const proofMessages = await nvPipelineProofMessages(
      _nvPipelineState.draftText,
      _nvPipelineState.reviewFeedback,
      _nvPipelineState.factCheckFeedback,
      ch,
      sharedPrefix,
      stage2Prep.proofMax
    );
    await nvFinishInteractiveProof(session, proofMessages, stage2Prep.proofMax, false);
  } catch (e) {
    nvFailInteractive(session, e);
  }
}

async function nvFreeformPipeline() {
  if (_nvGenerating || _nvPipelineRunning || _nvBatchRunning) return;
  if (nv.meta.mode !== 'freeform') return;

  _nvPipelineRunning = true;
  _nvPipelineCancelled = false;

  const allSegments = nv.freeform.segments.map(s => s.content || '').join('\n\n');
  const steerEl = document.getElementById('nvSteerInput');
  const steerText = steerEl ? steerEl.value.trim() : '';

  const session = _nvPipelineState = {
    project: nv, mode: nv.meta.mode,
    taskId: nvStartPipelineTask(),
    stage: 'idle',
    draftText: '',
    reviewFeedback: '',
    factCheckFeedback: '',
    finalText: '',
    error: null,
    failedStages: [],
    startTime: Date.now(),
    freeformSnapshot: allSegments, steerText
  };

  const config = nv.pipelineConfig || {};
  const modal = document.getElementById('nvPipelineModal');
  if (modal) modal.classList.add('open');

  _nvPipelineUpdateProgress('drafting', '正在生成初稿...');

  try {
    // Stage 1: Draft for freeform — shared prefix built once from draft intent
    let prevContent = '';
    const maxChars = nv.contextConfig.slidingWindowSize || 50000;
    const segs = nv.freeform.segments;
    for (let i = segs.length - 1; i >= 0; i--) {
      const seg = segs[i];
      if (!seg.content) continue;
      if ((prevContent.length + seg.content.length) > maxChars) break;
      prevContent = seg.content + '\n\n' + prevContent;
    }
    prevContent = prevContent.trim();

    let draftInstruction = '【任务】你是初稿作者。请继续创作，专注于创造力和流畅性。';
    if (steerText) draftInstruction += '\n\n用户指令：' + steerText;
    if (!prevContent) draftInstruction += '\n\n这是故事的开头，请创作引人入胜的开篇。';
    draftInstruction = nvProcessMacros(draftInstruction);

    const draftMaxTokens = config.draftMaxTokens || 4000;
    const reviewMax = config.reviewMaxTokens || 1500;
    const factMax = config.factCheckMaxTokens || 1500;
    const proofMax = config.proofMaxTokens || 4000;
    const sharedPrefix = await nvBuildSharedContextPrefix({
      userPrompt: draftInstruction,
      retrievalIntent: draftInstruction,
      scenario: '自由模式流水线会话',
      maxOutputTokens: draftMaxTokens
    });
    const stage2Prep = {
      reviewMax,
      factMax,
      proofMax,
      factEnabled: config.mode !== 'review',
      freeformReviewSystem: NV_PIPELINE_REVIEW_SYSTEM,
      freeformFactSystem: NV_PIPELINE_FACT_SYSTEM,
      freeformProofSystem: '你是终审校对员。请根据审阅意见和核查结果修改初稿。' + NV_PROOF_OUTPUT
    };
    if (!nvSessionLive(session)) return;
    _nvPipelineState.sharedPrefix = sharedPrefix;
    _nvPipelineState.stage2Prep = stage2Prep;

    const baseMsgs = (await nvBuildContextEnvelope({
      userPrompt: draftInstruction,
      scenario: '自由模式初稿',
      maxOutputTokens: draftMaxTokens,
      sharedPrefix
    })).messages;

    let draftResult = '';

    if (!nvSessionLive(session)) return;
    await callLLMStream(
      baseMsgs,
      draftMaxTokens,
      (chunk, full) => {
        if (!nvSessionLive(session)) return;
        draftResult = full;
        const draftEl = document.getElementById('nvPipelineDraft');
        if (draftEl) draftEl.textContent = full;
      },
      (full) => { draftResult = full; },
      { scenario: '流水线初稿' }
    );

    if (!nvSessionLive(session)) return;
    if (!draftResult) throw new Error('初稿生成失败');

    _nvPipelineState.draftText = draftResult;
    _nvPipelineUpdateProgress('reviewing', '正在审阅和核查...');

    // Stage 2: assemble messages in parallel (sharedPrefix already warm), then LLM parallel
    const [reviewMsgs, factMsgs] = await Promise.all([
      nvBuildContextEnvelope({
        userPrompt: '请审阅：\n\n---BEGIN---\n' + draftResult + '\n---END---',
        scenario: '自由模式审阅',
        maxOutputTokens: stage2Prep.reviewMax,
        sharedPrefix,
        systemOverride: stage2Prep.freeformReviewSystem,
        systemOverrideTitle: '审阅系统提示'
      }).then(envelope => envelope.messages),
      stage2Prep.factEnabled
        ? nvBuildContextEnvelope({
          userPrompt: '请核查：\n\n---BEGIN---\n' + draftResult + '\n---END---',
          scenario: '自由模式核查',
          maxOutputTokens: stage2Prep.factMax,
          sharedPrefix,
          systemOverride: stage2Prep.freeformFactSystem,
          systemOverrideTitle: '核查系统提示'
        }).then(envelope => envelope.messages)
        : Promise.resolve(null)
    ]);

    if (!nvSessionLive(session)) return;
    const [reviewResult, factResult] = await Promise.allSettled([
      nvCallLLM(reviewMsgs, stage2Prep.reviewMax, '流水线审阅'),
      stage2Prep.factEnabled ? nvCallLLM(factMsgs, stage2Prep.factMax, '流水线核查') : Promise.resolve(null)
    ]);

    if (!nvSessionLive(session)) return;

    if (reviewResult.status === 'fulfilled' && reviewResult.value) {
      _nvPipelineState.reviewFeedback = reviewResult.value;
      const reviewEl = document.getElementById('nvPipelineReview');
      if (reviewEl) reviewEl.textContent = reviewResult.value;
    } else {
      _nvPipelineState.failedStages.push('review');
    }
    let factCheckValue = null;
    if (!stage2Prep.factEnabled) {
      const factEl = document.getElementById('nvPipelineFactCheck');
      if (factEl) factEl.textContent = '（轻量模式：已跳过事实核查）';
    } else if (factResult.status === 'fulfilled' && factResult.value) {
      factCheckValue = factResult.value;
    } else if (stage2Prep.factEnabled) {
      console.warn('[Pipeline] 事实核查首次失败，正在重试...', factResult.status === 'rejected' ? factResult.reason : '返回内容为空');
      try {
        factCheckValue = await nvCallLLM(factMsgs, stage2Prep.factMax, '流水线核查重试');
      } catch (e) {
        console.warn('[Pipeline] 事实核查重试失败:', e.message);
      }
    }
    if (!nvSessionLive(session)) return;
    if (factCheckValue) {
      _nvPipelineState.factCheckFeedback = factCheckValue;
      const factEl = document.getElementById('nvPipelineFactCheck');
      if (factEl) factEl.textContent = factCheckValue;
    } else if (stage2Prep.factEnabled) {
      _nvPipelineState.failedStages.push('factCheck');
      const factEl = document.getElementById('nvPipelineFactCheck');
      const reason = factResult.status === 'rejected'
        ? (factResult.reason?.message || '请求失败')
        : '模型返回内容为空';
      if (factEl) factEl.textContent = '（事实核查未能完成：' + reason + '）';
    }

    if (!_nvPipelineState.reviewFeedback && !_nvPipelineState.factCheckFeedback) {
      throw new Error('审阅和核查均失败');
    }
    if (_nvPipelineState.failedStages.length > 0) {
      window.showToast?.('部分审阅阶段失败，将基于可用反馈继续', 'warning');
    }

    _nvPipelineUpdateProgress('proofing', '正在终审校对...');

    // Stage 3: Proofreader — full stage retained, sharedPrefix reused
    let proofContent = '初稿：\n---BEGIN---\n' + draftResult + '\n---END---\n\n';
    if (_nvPipelineState.reviewFeedback) proofContent += '【审阅意见】\n' + _nvPipelineState.reviewFeedback + '\n\n';
    if (_nvPipelineState.factCheckFeedback) proofContent += '【核查结果】\n' + _nvPipelineState.factCheckFeedback + '\n\n';
    proofContent += NV_PROOF_OUTPUT;
    const proofMsgs = (await nvBuildContextEnvelope({
      userPrompt: proofContent,
      scenario: '自由模式终审',
      maxOutputTokens: stage2Prep.proofMax,
      sharedPrefix,
      systemOverride: stage2Prep.freeformProofSystem,
      systemOverrideTitle: '终审系统提示'
    })).messages;

    await nvFinishInteractiveProof(session, proofMsgs, stage2Prep.proofMax, true);
  } catch (e) {
    nvFailInteractive(session, e);
  }
}

function nvPipelineAccept() {
  const session = _nvPipelineState;
  if (!session || !nvSessionLive(session) || session.stage !== 'done' || session.error ||
      !session.finalText || !session.gate || session.gate.verdict === 'hard_block') return;
  if (session.mode !== nv.meta.mode || (session.mode === 'outline'
    ? session.chapterId !== nv.outline.activeChapterId ||
      (nv.outline.chapters.find(c => c.id === session.chapterId)?.content ?? null) !== session.chapterSnapshot
    : nv.freeform.segments.map(s => s.content || '').join('\n\n') !== session.freeformSnapshot)) {
    window.showToast?.('原文或目标已变化，为保护编辑未写入。请复制结果后重新生成。', 'warning');
    return;
  }

  if (nv.meta.mode === 'outline') {
    const ch = nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);
    if (!ch) return;

    const existing = _nvPipelineState.chapterSnapshot || '';
    if (existing) {
      const sep = existing.endsWith('\n') ? '' : '\n';
      ch.content = existing + sep + _nvPipelineState.finalText;
    } else {
      ch.content = _nvPipelineState.finalText;
    }
    ch.wordCount = ch.content.length;
    ch.status = 'final';
    ch.finalHash = nvBatchHash(ch.content);
    nvRenderChapterEditor();

    // 先持久化正文与队列，再发派生请求；导入项目本身不自动发单。
    nvSchedulePostWriting(ch.id);
    if (nvPersistNow().ok) {
      void nvRunPostWritingOutbox({ chapterId: ch.id });
      if (nv.longMemoryConfig.autoGenerate) nvGenerateChapterSummary(ch.id);
    } else {
      window.showToast?.('本地保存失败，请先导出项目；未启动后写作任务。', 'error');
    }
  } else {
    nv.freeform.segments.push({
      id: uid(),
      type: 'generated',
      content: _nvPipelineState.finalText,
      wordCount: _nvPipelineState.finalText.length
    });
    const input = document.getElementById('nvSteerInput');
    if (input?.value.trim() === _nvPipelineState.steerText) {
      input.value = '';
      delete nv.ui.freeformDraft;
    }
    if (!nvPersistNow().ok) window.showToast?.('本地保存失败，请先导出项目。', 'error');
    nvRenderFreeform();
  }

  const elapsed = ((Date.now() - _nvPipelineState.startTime) / 1000).toFixed(1);
  window.showToast?.('流水线写作完成（' + _nvPipelineState.finalText.length + ' 字，耗时 ' + elapsed + '秒）', 'success');
  _nvPipelineCleanup();
}

function nvPipelineReject() {
  _nvPipelineCleanup();
  window.showToast?.('已放弃流水线结果', 'success');
}

function nvCancelPipeline() {
  if (!_nvPipelineRunning || _nvPipelineState?.stage === 'done') {
    _nvPipelineCleanup();
    return;
  }
  _nvPipelineCancelled = true;
  window.localQwen?.cancelWriting();
  try { window.cancelGrokGeneration?.(); } catch { /* ignore */ }
  nvFinishPipelineTask('cancelled');
  _nvPipelineCleanup();
  window.showToast?.('流水线已取消', 'success');
}

async function nvFreeformContinue() {
  if (_nvGenerating) return;
  _nvGenerating = true;

  const steerEl = document.getElementById('nvSteerInput');
  const steerText = steerEl ? steerEl.value.trim() : '';
  const owner = nv, original = nv.freeform.segments.map(s => s.content).join('\n\n');
  const genBtn = document.querySelector('[data-action="nv_freeformContinue"]');
  if (genBtn) { genBtn.disabled = true; genBtn.textContent = '续写中...'; }

  try {

    let instruction = '请继续创作下一段小说内容。保持风格、角色和情节的一致性。';
    if (steerText) {
      instruction += '\n\n用户指示：' + steerText;
    }
    if (nv.freeform.segments.length === 0) {
      instruction += '\n\n这是小说的开头，请创作引人入胜的开篇。';
    }

    const messages = (await nvBuildContextEnvelope({ userPrompt: nvProcessMacros(instruction), scenario: '自由模式续写', maxOutputTokens: 4000 })).messages;

    let generatedText = '';
    await callLLMStream(
      messages,
      4000,
      (chunk, full) => { generatedText = full; },
      (full) => { generatedText = full; }
    );

    if (generatedText && (owner !== nv || original !== nv.freeform.segments.map(s => s.content).join('\n\n'))) {
      window.showToast?.('书稿已变化，未插入过期的续写', 'warning');
      return;
    }
    if (generatedText) {
      nv.freeform.segments.push({ id: uid(), type: 'generated', content: generatedText, wordCount: generatedText.length });
      if (steerEl && steerEl.value.trim() === steerText) {
        steerEl.value = '';
        delete nv.ui.freeformDraft;
      }
      nvRenderFreeform();
      nvAutoSave();
      window.showToast?.('续写完成（' + generatedText.length + ' 字）', 'success');
      // Scroll to bottom
      const container = document.getElementById('nvFreeformContent');
      if (container) container.scrollTop = container.scrollHeight;
    }
  } catch (e) {
    window.showToast?.('续写失败: ' + e.message, 'error');
  } finally {
    _nvGenerating = false;
    if (genBtn) { genBtn.disabled = false; genBtn.textContent = '续写'; }
  }
}

// ===== CONTEXT CONFIG MODAL =====
function nvRefreshContextConfigSummary() {
  const config = nv.contextConfig;
  const modelConfig = window.getLLMConfig?.() || {};
  const modelName = modelConfig.provider === 'grok_cli' ? (modelConfig.grok?.model || 'Grok') : (modelConfig.model || '未设置');
  const detectedTokens = nvGetDetectedModelContextTokens();
  const effectiveTokens = nvGetModelContextTokens();
  const plan = nvBuildCurrentContextPlan(4000);
  const modelEl = document.getElementById('nvCtxModelName');
  const tokensEl = document.getElementById('nvCtxModelTokens');
  const sourceEl = document.getElementById('nvCtxModelSource');
  const plannedEl = document.getElementById('nvCtxPlannedInput');
  const statusEl = document.getElementById('nvCtxContextStatus');

  if (modelEl) modelEl.textContent = modelName;
  if (tokensEl) {
    tokensEl.textContent = effectiveTokens
      ? effectiveTokens.toLocaleString() + ' Token'
      : '未识别';
  }
  if (sourceEl) {
    let sourceLabel = 'unknown';
    if (modelConfig.contextWindow?.mode === 'manual' && detectedTokens) {
      sourceLabel = '手工确认';
    } else if (detectedTokens) {
      sourceLabel = modelConfig.contextWindow?.detectionSource || '自动识别';
    } else if (config.resolutionSource && config.resolutionSource !== 'unknown' && effectiveTokens) {
      sourceLabel = config.resolutionSource;
    }
    sourceEl.textContent = '识别来源：' + sourceLabel;
  }
  if (plannedEl) {
    plannedEl.textContent = plan?.plannedInputTokens
      ? plan.plannedInputTokens.toLocaleString() + ' Token'
      : '等待选择预设或识别模型上下文';
  }
  if (statusEl) {
    if (plan?.valid && effectiveTokens) {
      const modeHint = !detectedTokens && ['200k', '512k', '1m'].includes(config.quickPreset)
        ? '（模型未识别，已按你点选的预设套用）'
        : '';
      statusEl.textContent = `已按 ${plan.preset || config.quickPreset || 'custom-safe'} 规划${modeHint}，实际输入会保留输出和结构安全余量。`;
    } else if ((config.quickPreset || 'auto') === 'auto') {
      statusEl.textContent = '模型上下文尚未识别：自动匹配不会静默套用。你可以直接点选下方 200K/512K/1M 预设套用，或到 AI 设置中识别/手工填写。';
    } else {
      statusEl.textContent = '当前无法建立有效上下文规划。请点选 200K/512K/1M 预设，或到 AI 设置中确认模型最大上下文。';
    }
  }
}

const NV_BUDGET_FIELDS = {
  recentText: 'nvCtxRecentBudget', summary: 'nvCtxSummaryBudgetTokens', longMemory: 'nvCtxMemoryBudget',
  characters: 'nvCtxCharBudget', worldBooks: 'nvCtxWBBudget', notes: 'nvCtxNoteBudget', preset: 'nvCtxPresetBudget',
  storyMemory: 'nvCtxStoryMemoryBudget', canonFacts: 'nvCtxCanonFactsBudget', styleProfile: 'nvCtxStyleProfileBudget'
};

function nvFillBudgetInputs() {
  for (const [key, id] of Object.entries(NV_BUDGET_FIELDS)) {
    const field = document.getElementById(id);
    if (field) {
      field.value = nv.contextConfig.tokenBudgets?.[key] ?? '';
      field.placeholder = '自动';
    }
  }
}

function nvReadBudgetInputs() {
  const values = {};
  for (const [key, id] of Object.entries(NV_BUDGET_FIELDS)) {
    const value = document.getElementById(id)?.value;
    if (value == null || value === '' || !Number.isFinite(Number(value))) continue;
    values[key] = Math.max(0, Math.floor(Number(value)));
  }
  return values;
}

function nvOpenContextConfig() {
  const modal = document.getElementById('nvContextModal');
  if (!modal) return;
  nvSyncAutoContextPreset();
  modal.classList.add('open');
  const config = nv.contextConfig;
  const sConfig = nv.summaryConfig;
  nvFillBudgetInputs();

  const setValue = (id, value) => { const el = document.getElementById(id); if (el) el.value = value ?? ''; };
  const setChecked = (id, value) => { const el = document.getElementById(id); if (el) el.checked = Boolean(value); };
  nvRefreshContextConfigSummary();
  setValue('nvCtxMode', config.configMode || 'simple');
  setChecked('nvCtxElasticAllocation', config.elasticAllocation === true);
  setChecked('nvCtxIncludeResSimple', config.includeResources);
  setChecked('nvCtxAutoSummarySimple', sConfig.autoSummary);
  setValue('nvCtxPipeModeSimple', nv.pipelineConfig.mode || 'full');

  setValue('nvCtxStrategy', config.strategy);
  setValue('nvCtxWindowSize', config.slidingWindowSize);
  setChecked('nvCtxIncludeRes', config.includeResources);
  setValue('nvCtxCustomStart', config.customRangeStart);
  setValue('nvCtxCustomEnd', config.customRangeEnd);
  setChecked('nvCtxEnableSummary', sConfig.enableSummaryContext);
  setChecked('nvCtxAutoSummary', sConfig.autoSummary);
  setValue('nvCtxMemLength', nv.longMemoryConfig.perChapterLength || 200);
  setValue('nvCtxMemTopK', nv.longMemoryConfig.topK || 10);
  setChecked('nvCtxMemAutoGen', nv.longMemoryConfig.autoGenerate !== false);
  const pipeConfig = nv.pipelineConfig || {};
  setValue('nvCtxPipeMode', pipeConfig.mode || 'full');
  setValue('nvCtxPipeDraftTokens', pipeConfig.draftMaxTokens || 4000);
  setValue('nvCtxPipeReviewTokens', pipeConfig.reviewMaxTokens || 1500);
  setValue('nvCtxPipeFactTokens', pipeConfig.factCheckMaxTokens || 1500);
  setValue('nvCtxPipeProofTokens', pipeConfig.proofMaxTokens || 4000);
  nvRenderContextPresetCards();
  nvUpdateConfigRows();
}

function nvSetQuickPreset(preset) {
  if (!['auto', '200k', '512k', '1m', 'custom'].includes(preset)) return;
  if (preset === 'custom') {
    nv.contextConfig.configMode = 'advanced';
    nv.contextConfig.quickPreset = 'custom';
    nv.contextConfig.autoManaged = false;
    // 若此前已套用过预设，保留 resolved 窗口作为高级预算上限参考
    if (!nvGetDetectedModelContextTokens() && !nv.contextConfig.resolvedModelContextTokens) {
      window.showToast?.('高级自定义需要先知道窗口大小：请先点选 200K/512K/1M，或到 AI 设置中填写', 'warning');
    }
  } else {
    const plan = nvApplyQuickPreset(preset);
    if (!plan && preset === 'auto') {
      window.showToast?.('无法自动匹配：模型上下文尚未识别，请直接点选 200K/512K/1M 预设', 'warning');
    } else if (plan && !nvGetDetectedModelContextTokens() && preset !== 'auto') {
      window.showToast?.('已按 ' + String(preset).toUpperCase() + ' 预设套用上下文窗口', 'success');
    }
  }
  nvRefreshContextConfigSummary();
  nvRenderContextPresetCards();
  // 点选预设后同步刷新高级预算数字，避免界面仍显示旧值
  const mode = document.getElementById('nvCtxMode');
  if (mode) mode.value = nv.contextConfig.configMode || 'simple';
  nvUpdateConfigRows();
  nvFillBudgetInputs();
}

function nvRestoreAutoContext() {
  nvApplyQuickPreset('auto');
  nv.contextConfig.configMode = 'simple';
  nv.contextConfig.quickPreset = 'auto';
  nv.contextConfig.autoManaged = true;
  nvRefreshContextConfigSummary();
  nvRenderContextPresetCards();
  const mode = document.getElementById('nvCtxMode');
  if (mode) mode.value = 'simple';
  nvUpdateConfigRows();
  nvFillBudgetInputs();
  window.showToast?.(
    nvGetDetectedModelContextTokens() ? '已恢复自动匹配' : '已恢复自动匹配；模型仍未识别，请点选预设或去 AI 设置确认',
    nvGetDetectedModelContextTokens() ? 'success' : 'warning'
  );
}

function nvRenderContextPresetCards() {
  const grid = document.getElementById('nvCtxPresetGrid');
  if (!grid) return;
  const current = nv.contextConfig.quickPreset || 'auto';
  // 能力告警只对照真实识别值，不用「预设套用」的假设窗口误报
  const detectedTokens = nvGetDetectedModelContextTokens();
  const planner = nvGetContextPlanner();
  const cards = [
    ['auto', '自动匹配（推荐）', '根据当前模型最大上下文自动选择'],
    ['200k', '200K 标准长上下文', '未识别时也可点选直接套用 200K'],
    ['512k', '512K 超长上下文', '未识别时也可点选直接套用 512K'],
    ['1m', '1M 百万上下文', '未识别时也可点选直接套用 1M'],
    ['custom', '高级自定义', '手工编辑所有 Token 预算']
  ];
  grid.innerHTML = cards.map(([id, title, description]) => {
    const required = planner?.CONTEXT_PRESETS?.[id]?.modelContextTokens || 0;
    const warning = detectedTokens && required > detectedTokens;
    let state = '可用';
    if (current === id) state = '当前';
    else if (warning) state = '超过模型能力';
    else if (!detectedTokens && ['200k', '512k', '1m'].includes(id)) state = '可直接套用';
    return `<button type="button" class="nv-context-preset-card ${current === id ? 'active' : ''} ${warning ? 'warning' : ''}" data-action="nv_setQuickPreset" data-preset="${id}">
      <strong>${esc(title)}</strong><span>${esc(description)}</span><em>${esc(state)}</em>
    </button>`;
  }).join('');
}

function nvUpdateConfigRows() {
  const modeEl = document.getElementById('nvCtxMode');
  const advancedPanel = document.getElementById('nvCtxAdvancedPanel');
  if (modeEl && advancedPanel) {
    const advanced = modeEl.value === 'advanced';
    advancedPanel.classList.toggle('hidden', !advanced);
    document.getElementById('nvCtxSimplePanel')?.classList.toggle('hidden', advanced);
    // Two layouts represent the same options. Keep unsaved choices when switching.
    const prior = modeEl.dataset.visibleMode;
    if (prior && prior !== modeEl.value) {
      for (const key of ['IncludeRes', 'AutoSummary', 'PipeMode']) {
        const from = document.getElementById('nvCtx' + key + (advanced ? 'Simple' : ''));
        const to = document.getElementById('nvCtx' + key + (advanced ? '' : 'Simple'));
        const field = key === 'PipeMode' ? 'value' : 'checked';
        if (from && to) to[field] = from[field];
      }
    }
    modeEl.dataset.visibleMode = modeEl.value;
  }
  const stratEl = document.getElementById('nvCtxStrategy');
  const slidingRow = document.getElementById('nvCtxSlidingRow');
  const customRow = document.getElementById('nvCtxCustomRow');
  if (!stratEl) return;

  const val = stratEl.value;
  if (slidingRow) slidingRow.classList.toggle('hidden', val !== 'sliding');
  if (customRow) customRow.classList.toggle('hidden', val !== 'custom');
}

function nvSaveContextConfig() {
  const mode = document.getElementById('nvCtxMode')?.value || nv.contextConfig.configMode || 'simple';
  const selectedPreset = nv.contextConfig.quickPreset || 'auto';
  if (mode === 'simple') {
    const plan = nvApplyQuickPreset(selectedPreset === 'custom' ? 'auto' : selectedPreset);
    if (selectedPreset === 'auto' && !plan) {
      nv.contextConfig.resolutionSource = 'unknown';
    }
    nv.contextConfig.configMode = 'simple';
    nv.contextConfig.includeResources = document.getElementById('nvCtxIncludeResSimple')?.checked ?? true;
    nv.summaryConfig.autoSummary = document.getElementById('nvCtxAutoSummarySimple')?.checked ?? false;
    nv.pipelineConfig.mode = document.getElementById('nvCtxPipeModeSimple')?.value || nv.pipelineConfig.mode || 'full';
  } else {
    const planner = nvGetContextPlanner();
    const maxContextTokens = nvGetModelContextTokens();
    const tokenBudgets = nvReadBudgetInputs();
    const elastic = document.getElementById('nvCtxElasticAllocation')?.checked === true;
    if (planner && maxContextTokens) {
      const plan = planner.buildContextPlan({ maxContextTokens, preset: 'custom-safe',
        maxOutputTokens: Number(document.getElementById('nvCtxPipeProofTokens')?.value) || 4000,
        budgets: tokenBudgets, allocationMode: elastic ? 'elastic' : 'ratio' });
      const validation = planner.validateContextPlan(plan);
      if (!validation.valid) {
        window.showToast?.('高级预算无效：' + validation.errors.join('、'), 'error');
        return;
      }
      nv.contextConfig.resolvedPreset = 'custom-safe';
      nv.contextConfig.resolvedModelContextTokens = maxContextTokens;
      nv.contextConfig.resolutionSource = '高级自定义';
    }
    Object.assign(nv.contextConfig, { configMode: 'advanced', quickPreset: 'custom', autoManaged: false, tokenBudgets });
  }
  nv.contextConfig.strategy = document.getElementById('nvCtxStrategy')?.value || 'sliding';
  nv.contextConfig.slidingWindowSize = Number(document.getElementById('nvCtxWindowSize')?.value) || 50000;
  if (mode === 'advanced') nv.contextConfig.includeResources = document.getElementById('nvCtxIncludeRes')?.checked ?? true;
  nv.contextConfig.customRangeStart = Number(document.getElementById('nvCtxCustomStart')?.value) || 0;
  nv.contextConfig.customRangeEnd = Number(document.getElementById('nvCtxCustomEnd')?.value) || -1;
  nv.summaryConfig.enableSummaryContext = document.getElementById('nvCtxEnableSummary')?.checked ?? true;
  if (mode === 'advanced') nv.summaryConfig.autoSummary = document.getElementById('nvCtxAutoSummary')?.checked ?? false;
  nv.longMemoryConfig.perChapterLength = Number(document.getElementById('nvCtxMemLength')?.value) || 200;
  nv.longMemoryConfig.topK = Number(document.getElementById('nvCtxMemTopK')?.value) || 10;
  nv.longMemoryConfig.autoGenerate = document.getElementById('nvCtxMemAutoGen')?.checked ?? true;
  nv.pipelineConfig = {
    ...nv.pipelineConfig,
    mode: mode === 'simple' ? nv.pipelineConfig.mode : (document.getElementById('nvCtxPipeMode')?.value || 'full'),
    draftMaxTokens: Number(document.getElementById('nvCtxPipeDraftTokens')?.value) || 4000,
    reviewMaxTokens: Number(document.getElementById('nvCtxPipeReviewTokens')?.value) || 1500,
    factCheckMaxTokens: Number(document.getElementById('nvCtxPipeFactTokens')?.value) || 1500,
    proofMaxTokens: Number(document.getElementById('nvCtxPipeProofTokens')?.value) || 4000,
    showIntermediate: true
  };
  // 弹性预算分配：按素材实际规模自适应（关闭时沿用固定比例）
  const elasticToggle = document.getElementById('nvCtxElasticAllocation');
  if (elasticToggle) nv.contextConfig.elasticAllocation = elasticToggle.checked === true;
  const persisted = nvPersistNow();
  if (!persisted.ok) {
    window.showToast?.('上下文配置保存失败：' + (persisted.error?.message || '本地存储不可用'), 'error');
    return;
  }
  nvCloseContextConfig();
  window.showToast?.('上下文配置已保存', 'success');
}

function nvCloseContextConfig() {
  document.getElementById('nvContextModal')?.classList.remove('open');
}

function nvOpenUsage() {
  const modal = document.getElementById('nvUsageModal');
  const body = document.getElementById('nvUsageContent');
  if (!modal || !body) return;
  const usage = nv.usage;
  const total = usage.totalInputTokens + usage.totalOutputTokens;
  const calls = usage.calls.slice(0, 30);
  body.innerHTML = `<div class="nv-metric-grid"><div><b>~${esc(total)}</b><span>累计 Token</span></div><div><b>~${esc(usage.totalInputTokens)}</b><span>输入</span></div><div><b>~${esc(usage.totalOutputTokens)}</b><span>输出</span></div><div><b>${usage.calls.length}</b><span>调用次数</span></div></div>`
    + '<div class="nv-data-list">' + (calls.length ? calls.map(c => `<div><span>${esc(c.scenario)}</span><span>输入 ~${esc(c.inputTokens)} / 输出 ~${esc(c.outputTokens)}</span><time>${new Date(c.at).toLocaleString()}</time></div>`).join('') : '<p>尚未记录小说模块调用。</p>') + '</div>';
  modal.classList.add('open');
}

async function nvOpenContextPreview() {
  const modal = document.getElementById('nvContextPreviewModal');
  const body = document.getElementById('nvContextPreviewContent');
  if (!modal || !body) return;
  modal.classList.add('open');
  body.innerHTML = '<p class="hint">正在计算统一上下文…</p>';
  try {
    const envelope = await nvBuildContextEnvelope({ userPrompt: '预览：请继续创作下一段内容。', scenario: '上下文预览', maxOutputTokens: 4000, preview: true });
    const plan = envelope.budget || {};
    const modelLabel = envelope.modelContextTokens ? envelope.modelContextTokens.toLocaleString() + ' Token' : '未识别';
    const summary = `<div class="nv-context-preview-summary"><p>模型上下文：<b>${modelLabel}</b> · 计划输入：<b>${plan.effectiveInputLimit ? plan.effectiveInputLimit.toLocaleString() : '未限制'}</b> · 输出预留：<b>${(envelope.maxOutputTokens || 0).toLocaleString()}</b></p><p>实际输入估算：<b>${(envelope.estimatedInputTokens || 0).toLocaleString()}</b> Token · 预设：<b>${esc(envelope.presetResolution?.resolved || 'unknown')}</b></p></div>`;
    const rows = envelope.messages.map((message, index) => `<details><summary>消息 ${index + 1} · ${esc(message.kind || message.role)} · ~${nvEstimateTokens(message.content)} Token</summary><pre>${esc(message.content)}</pre></details>`);
    const traceRows = (envelope.trace || []).map(entry => `<li>${esc(entry.title || entry.kind)}：${entry.included ? '已纳入' : '未纳入'} · ~${entry.estimatedTokens || 0} Token${entry.clipped ? ' · 已裁剪' : ''}${entry.reason ? ' · ' + esc(entry.reason) : ''}</li>`).join('');
    body.innerHTML = summary + `<div class="nv-context-trace"><h4>上下文来源</h4><ul>${traceRows || '<li>暂无来源</li>'}</ul></div>${rows.join('') || '<p>当前没有可用上下文。</p>'}`;
  } catch (error) {
    const message = error?.message || '未知错误';
    body.innerHTML = `<p class="hint">上下文预览生成失败：${esc(message)}</p>`;
    window.showToast?.('上下文预览生成失败: ' + message, 'error');
  }
}

function nvOpenPipelineTasks() {
  const modal = document.getElementById('nvPipelineTasksModal');
  const body = document.getElementById('nvPipelineTasksContent');
  if (!modal || !body) return;
  const tasks = nv.usage.pipelineTasks;
  body.innerHTML = '<div class="nv-data-list">' + (tasks.length ? tasks.map(t => {
    const seconds = t.finishedAt ? ((t.finishedAt - t.startedAt) / 1000).toFixed(1) + ' 秒' : '运行中';
    return `<div><span>${esc(t.title)} · ${esc(t.status)}</span><span>${esc(t.outputChars || 0)} 字 · ${seconds}${t.error ? " · " + esc(t.error) : ""}${Array.isArray(t.failedStages) && t.failedStages.length ? ' · 降级阶段：' + esc(t.failedStages.join('、')) : ''}</span><time>${new Date(t.startedAt).toLocaleString()}</time></div>`;
  }).join('') : '<p>暂无流水线任务。</p>') + '</div>';
  modal.classList.add('open');
}

function nvCloseInsights(id) { document.getElementById(id)?.classList.remove('open'); }

// ===== EXPORT =====
function nvBuildExportContent(format) {
  let content = '';
  const title = nv.meta.projectName || '未命名小说';
  const author = nv.meta.author || '';
  const includeSummary = document.getElementById('novelWithSummary')?.checked !== false;
  if (nv.meta.mode === 'outline') {
    if (nv.outline.chapters.length === 0) {
      window.showToast?.('没有章节可导出', 'error');
      return null;
    }
    if (format === 'md') {
      content += '# ' + title + '\n\n';
      if (author) content += '作者：' + author + '\n\n';
      content += '---\n\n';
      nv.outline.chapters.forEach((ch, i) => {
        content += '## ' + (ch.title || '第 ' + (i + 1) + ' 章') + '\n\n';
        // Insert summary block
        const s = includeSummary && ch.chapterSummary;
        if (s && (s.brief || s.plotPoints.length > 0 || s.characterStates.length > 0 || s.sceneChanges.length > 0)) {
          if (s.brief) content += '> **简述**：' + s.brief + '\n';
          if (s.plotPoints.length > 0) content += '> **情节**：' + s.plotPoints.join(' · ') + '\n';
          if (s.characterStates.length > 0) content += '> **人物**：' + s.characterStates.join(' · ') + '\n';
          if (s.sceneChanges.length > 0) content += '> **场景**：' + s.sceneChanges.join(' · ') + '\n';
          content += '\n';
        }
        content += ch.content ? ch.content + '\n\n' : '*（本章尚未创作）*\n\n';
        content += '---\n\n';
      });
    } else {
      if (nv.meta.projectName || author) content += title + (author ? '  作者：' + author : '') + '\n\n';
      nv.outline.chapters.forEach((ch, i) => {
        content += (ch.title || '第 ' + (i + 1) + ' 章') + '\n\n';
        // Insert summary block
        const s = includeSummary && ch.chapterSummary;
        if (s && (s.brief || s.plotPoints.length > 0 || s.characterStates.length > 0 || s.sceneChanges.length > 0)) {
          if (s.brief) content += '  [简述] ' + s.brief + '\n';
          if (s.plotPoints.length > 0) content += '  [情节] ' + s.plotPoints.join(' · ') + '\n';
          if (s.characterStates.length > 0) content += '  [人物] ' + s.characterStates.join(' · ') + '\n';
          if (s.sceneChanges.length > 0) content += '  [场景] ' + s.sceneChanges.join(' · ') + '\n';
          content += '\n';
        }
        if (ch.content) content += ch.content + '\n\n';
        content += '════════════════════════════\n\n';
      });
    }
  } else {
    if (nv.freeform.segments.length === 0) {
      window.showToast?.('没有内容可导出', 'error');
      return null;
    }
    content = nv.freeform.segments.map(s => s.content || '').join('\n\n');
  }

  return content;
}

function nvExportMd() {
  const content = nvBuildExportContent('md');
  if (content !== null) nvDownloadFile(content, (nv.meta.projectName || 'novel') + '.md');
}

function nvExportTxt() {
  const content = nvBuildExportContent('txt');
  if (content !== null) nvDownloadFile(content, (nv.meta.projectName || 'novel') + '.txt');
}

function nvDownloadFile(text, filename) {
  return window.saveDesktopExport(filename, '\uFEFF' + text);
}

// ===== RENDER ALL =====
function nvRenderAll() {
  // Meta
  const nameEl = document.getElementById('nvProjectName');
  const authorEl = document.getElementById('nvAuthor');
  if (nameEl) nameEl.value = nv.meta.projectName || '';
  if (authorEl) authorEl.value = nv.meta.author || '';

  // Mode
  const draft = document.getElementById('nvSteerInput');
  if (draft) draft.value = typeof nv.ui.freeformDraft === 'string' ? nv.ui.freeformDraft : '';
  nvSwitchMode(nv.meta.mode, false);

  // Resources — sync tab highlight then render
  nvSwitchResTab(nv.ui.activeResourceTab, false);

  // Outline
  nvRenderChapterList();
  nvRenderLongMemories();
  nvRenderChapterEditor();
  nvRenderStoryOverview();

  // Freeform
  nvRenderFreeform();
}

// ===== INIT =====
function nvInit() {
  if (nvLoadFromStorage()) fileState = 'restored';
  try { nvRenderAll(); }
  catch (error) {
    if (fileState !== 'restored') throw error;
    unreadableDraft = true;
    nv = defaultState();
    fileState = 'empty';
    nvRenderAll();
    window.showToast?.('暂存内容无法显示，原文件未覆盖。请打开完整项目副本。', 'error');
  }
  nvShowSaveState();

  // Bind meta inputs
  document.getElementById('nvProjectName')?.addEventListener('input', e => {
    nv.meta.projectName = e.target.value;
    nvAutoSave();
  });
  document.getElementById('nvAuthor')?.addEventListener('input', e => {
    nv.meta.author = e.target.value;
    nvAutoSave();
  });

  // Bind chapter editor inputs
  document.getElementById('nvChapterTitle')?.addEventListener('input', e => {
    const ch = nv.outline.chapters.find(c => c.id === nv.outline.activeChapterId);
    if (ch) { ch.title = e.target.value; nvRenderChapterList(); nvAutoSave(); }
  });
  document.getElementById('nvChapterContent')?.addEventListener('input', nvApplyEdit);

  // Bind typography selects
  document.getElementById('nvTypoFont')?.addEventListener('change', e => {
    nvChangeTypography('fontFamily', e.target.value);
  });
  document.getElementById('nvTypoSize')?.addEventListener('change', e => {
    nvChangeTypography('fontSize', e.target.value);
  });
  document.getElementById('nvTypoLineHeight')?.addEventListener('change', e => {
    nvChangeTypography('lineHeight', e.target.value);
  });
  document.getElementById('nvTypoLetterSpacing')?.addEventListener('change', e => {
    nvChangeTypography('letterSpacing', e.target.value);
  });

  // Apply persisted typography
  nvApplyTypography();

  // Bind context config strategy change
  document.getElementById('nvCtxStrategy')?.addEventListener('change', nvUpdateConfigRows);
  document.getElementById('nvCtxMode')?.addEventListener('change', e => {
    if (e.target.value === 'advanced') {
      nv.contextConfig.configMode = 'advanced';
      nv.contextConfig.quickPreset = 'custom';
      nv.contextConfig.autoManaged = false;
    }
    nvUpdateConfigRows();
  });

  // Freeform segment edit/delete via delegated click
  document.getElementById('nvFreeformContent')?.addEventListener('click', async e => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const idx = parseInt(btn.dataset.idx);
    if (isNaN(idx)) return;

    if (btn.dataset.action === 'nv_deleteSegment') {
      nv.freeform.segments.splice(idx, 1);
      nvRenderFreeform();
      nvAutoSave();
    } else if (btn.dataset.action === 'nv_editSegment') {
      const seg = nv.freeform.segments[idx];
      if (!seg) return;
      const newContent = await nvPrompt('编辑内容：', seg.content);
      if (newContent !== null) {
        seg.content = newContent;
        seg.wordCount = newContent.length;
        nvRenderFreeform();
        nvAutoSave();
      }
    }
  });

  document.getElementById('nvSteerInput')?.addEventListener('input', e => {
    if (e.target.value) nv.ui.freeformDraft = e.target.value;
    else delete nv.ui.freeformDraft;
    nvAutoSave();
  });

  // Keyboard shortcuts
  document.getElementById('nvChapterContent')?.addEventListener('keydown', e => {
    if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      nvContinue();
    }
  });
  document.getElementById('nvSteerInput')?.addEventListener('keydown', e => {
    if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      nvFreeformContinue();
    }
  });
}

// ===== EXPOSE TO WINDOW =====
window.nvInit = nvInit;
window.nv_flushDraft = nvFlushDraft;
window.nv_beginChapter = nvBeginChapter;
window.nv_applyEdit = nvApplyEdit;
window.nv_chapterMemory = nvChapterMemory;
window.nv_newProject = nvNewProject;
window.nv_markFinal = nvMarkFinal;
window.nv_saveProject = nvSaveProject;
window.nv_loadProject = nvLoadProject;
window.nv_handleProjectLoad = nv_handleProjectLoad;
window.nv_exportMd = nvExportMd;
window.nv_exportTxt = nvExportTxt;
window.nv_switchMode = nvSwitchMode;
window.nv_switchResTab = nvSwitchResTab;
window.nv_toggleSidebar = nvToggleSidebar;
window.nv_toggleEditorPanel = nvToggleEditorPanel;
window.nv_addChapter = nvAddChapter;
window.nv_selectChapter = nvSelectChapter;
window.nv_deleteChapter = nvDeleteChapter;
window.nv_continue = nvContinue;
window.nv_polish = nvPolish;
window.nv_rewrite = nvRewrite;
window.nv_clearChapter = nvClearChapter;
window.nv_freeformContinue = nvFreeformContinue;
window.nv_freeformAddUser = nvFreeformAddUser;
window.nv_addCharacter = nvAddCharacter;
window.nv_addWorldBook = nvAddWorldBook;
window.nv_addNote = nvAddNote;
window.nv_importNotes = nvImportNotes;
window.nv_setNoteMode = nvSetNoteMode;
window.nv_openNotePicker = nvOpenNotePicker;
window.nv_closeNotePicker = nvCloseNotePicker;
window.nv_toggleNoteSelection = nvToggleNoteSelection;
window.nv_selectAllNotes = nvSelectAllNotes;
window.nv_resetNoteSelection = nvResetNoteSelection;
window.nv_setStyleWeight = nvSetStyleWeight;
window.nv_reanalyzeNoteStyles = nvReanalyzeNoteStyles;
window.nv_openStyleProfile = nvOpenStyleProfile;
window.nv_closeStyleProfile = nvCloseStyleProfile;
window.nv_setRetrievalTopK = nvSetRetrievalTopK;
window.nv_setRetrievalFragmentChars = nvSetRetrievalFragmentChars;
window.nv_addPreset = nvAddPreset;
window.nv_deleteResource = nvDeleteResource;
window.nv_toggleResource = nvToggleResource;
window.nv_toggleCollection = nvToggleCollection;
window.nv_handleCharImport = nv_handleCharImport;
window.nv_handleWBImport = nv_handleWBImport;
window.nv_handleNoteImport = nv_handleNoteImport;
window.nv_openContextConfig = nvOpenContextConfig;
window.nv_closeContextConfig = nvCloseContextConfig;
window.nv_saveContextConfig = nvSaveContextConfig;
window.nv_setQuickPreset = nvSetQuickPreset;
window.nv_restoreAutoContext = nvRestoreAutoContext;
window.nv_openUsage = nvOpenUsage;
window.nv_openPipelineTasks = nvOpenPipelineTasks;
window.nv_openContextPreview = nvOpenContextPreview;
window.nvBuildSharedContextPrefix = nvBuildSharedContextPrefix;
window.nvBuildContextEnvelope = nvBuildContextEnvelope;
window.nv_closeInsight = nvCloseInsights;
window.nv_generateSummary = nvGenerateSummary;
window.nv_toggleSummary = nvToggleSummary;
window.nv_batchGenSummaries = nvBatchGenerateSummaries;
window.nv_deleteLongMemory = nvDeleteLongMemory;
window.nv_generateAllLongMemories = nvGenerateAllLongMemories;
window.nv_changeTypography = nvChangeTypography;
window.nv_applyTypography = nvApplyTypography;
window.nv_pipeline = nvPipelineRun;
window.nv_freeformPipeline = nvFreeformPipeline;
window.nv_pipelineAccept = nvPipelineAccept;
window.nv_pipelineReject = nvPipelineReject;
window.nv_cancelPipeline = nvCancelPipeline;
// ===== 连续性中心（内化自 tavo-mini 小说编写框架）=====
window.nv_openContinuity = nvOpenContinuity;
window.nv_refreshContinuity = nvRefreshContinuity;
window.nv_runCheckpoint = nvRunCheckpointNow;
window.nv_runCanonExtract = nvRunCanonExtractNow;
window.nv_buildStyleProfileV2 = nvBuildStyleProfileV2Now;
window.nv_hasWritingTask = () => _nvGenerating || _nvPipelineRunning || _nvBatchRunning || nvOutboxRuns.has(nv);
window.nv_runOutboxNow = nvRunOutboxNow;
window.nv_batchPrepare = nvBatchPrepareFromUi;
window.nv_batchStart = nvBatchStart;
window.nv_batchStop = nvBatchStop;
window.nv_clearBatch = nvBatchClear;

})();
