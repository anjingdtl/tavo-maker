// ===== CONSTANTS =====
const POSITION_BEFORE_CHAR = 'before_char';
const POSITION_AFTER_CHAR = 'after_char';
const POSITION_AFTER_CHAR_NUM = 3;

const REGEX_SCOPES = [
  {value:0, label:'用户消息'},
  {value:1, label:'角色消息'},
  {value:2, label:'思维链'},
  {value:3, label:'世界书'}
];
const REGEX_TIMINGS = [
  {value:0, label:'显示时'},
  {value:1, label:'发送时'},
  {value:2, label:'发送和显示时'},
  {value:3, label:'接收时'},
  {value:4, label:'接收和改写时'}
];
const REGEX_MODES = [
  {value:0, label:'不替换'},
  {value:1, label:'原文替换'},
  {value:2, label:'转义替换'}
];

// ===== TOKEN ESTIMATION =====
function estimateTokens(text){
  if(!text) return 0;
  let tokens=0;
  for(let i=0;i<text.length;i++){
    const code=text.charCodeAt(i);
    if(code>=0x4E00&&code<=0x9FFF||code>=0x3400&&code<=0x4DBF||
       code>=0xF900&&code<=0xFAFF||code>=0x3040&&code<=0x309F||
       code>=0x30A0&&code<=0x30FF||code>=0xAC00&&code<=0xD7AF){
      tokens+=1.5;
    } else {
      tokens+=0.25;
    }
  }
  return Math.ceil(tokens);
}

window.estimateTokens = estimateTokens;

// #20 - data-field whitelist for safe binding
const ALLOWED_FIELDS = new Set([
  'name','nickname','character_version','description','personality','scenario',
  'first_mes','mes_example','system_prompt','post_history_instructions',
  'creator','creator_notes','lb_scan_depth','lb_token_budget','lb_recursive_scanning'
]);

// ===== UTILS (shared, safe) =====
// #7 - Unified esc() for HTML context and attribute context
function esc(s){ return String(s||'').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/'/g,'&#39;'); }
function escAttr(s){ return esc(s); }

// ===== STATE =====
const state = {
  data: {
    name:'', nickname:'', character_version:'1.0',
    description:'', personality:'', scenario:'',
    first_mes:'', mes_example:'',
    alternate_greetings:[], group_only_greetings:[],
    system_prompt:'', post_history_instructions:'',
    tags:[], creator:'', creator_notes:'', source:[],
    extensions:{},
    character_book:{ name:'', description:'', scan_depth:50, token_budget:500, recursive_scanning:false, entries:[] }
  },
  ui: {
    tags:[],
    altGreetings:[''],
    firstMesList:[''],
    groupGreetings:[''],
    sources:[''],
    dialogueBlocks:[],
    exampleMode:'visual',
    regexEntries:[]
  }
};

let saveTimer = null;
let previewTimer = null;

// ===== LOCAL STORAGE =====
let cardDraftState = 'empty';
function reportCardDraft(){
  const status=document.getElementById('saveState');
  if(status) status.textContent=({empty:'尚未编辑',pending:'正在暂存',saved:'草稿已在本机暂存',failed:'本机暂存失败，请导出角色卡'})[cardDraftState];
}
function persistCardDraft(){
  clearTimeout(saveTimer);
  saveTimer=null;
  try{
    localStorage.setItem('tavo-draft',JSON.stringify(state));
    cardDraftState='saved';
  }catch{cardDraftState='failed';}
  reportCardDraft();
  return cardDraftState==='saved';
}
function saveDraft(){
  clearTimeout(saveTimer);
  cardDraftState='pending';
  reportCardDraft();
  saveTimer=setTimeout(persistCardDraft,2000);
}
function loadDraft(){
  try{
    const d=localStorage.getItem('tavo-draft');
    if(d){ Object.assign(state, JSON.parse(d)); return true; }
  }catch(e){}
  return false;
}

// ===== FIELD BINDING =====
document.addEventListener('input', e=>{
  const f=e.target.dataset.field;
  if(!f) return;
  // #20 - whitelist validation
  if(!ALLOWED_FIELDS.has(f)) return;
  if(f.startsWith('lb_')){
    const key=f.replace('lb_','');
    state.data.character_book[key] = e.target.type==='number'?Number(e.target.value):e.target.value;
    if(key==='token_budget') updateCardLBTokenDisplay();
  } else {
    state.data[f]=e.target.value;
  }
  updatePreview();
  saveDraft();
});
document.addEventListener('change', e=>{
  const f=e.target.dataset.field;
  if(!f) return;
  if(!ALLOWED_FIELDS.has(f)) return;
  if(f.startsWith('lb_') && e.target.type==='checkbox'){
    state.data.character_book[f.replace('lb_','')]=e.target.checked;
    updatePreview(); saveDraft();
  }
});

// ===== DIALOGUE EXAMPLES =====
function switchExampleMode(mode){
  state.ui.exampleMode=mode;
  document.getElementById('modeVisual').classList.toggle('active',mode==='visual');
  document.getElementById('modeRaw').classList.toggle('active',mode==='raw');
  document.getElementById('exampleVisual').classList.toggle('hidden',mode!=='visual');
  document.getElementById('exampleRaw').classList.toggle('hidden',mode!=='raw');
  if(mode==='raw') visualToRaw();
  else rawToVisual();
}
function visualToRaw(){
  if(!state.ui.dialogueBlocks.length) return;
  let parts=[];
  let currentBlock=[];
  state.ui.dialogueBlocks.forEach(b=>{
    if(b.role==='start'){
      if(currentBlock.length) parts.push(currentBlock.join('\n'));
      currentBlock=[];
    }
    const prefix = b.role==='char'?'{{char}}':'{{user}}';
    currentBlock.push(`${prefix}：${b.text}`);
  });
  if(currentBlock.length) parts.push(currentBlock.join('\n'));
  const raw = '<START>\n'+parts.join('\n\n<START>\n');
  state.data.mes_example=raw;
  const ta=document.querySelector('[data-field="mes_example_raw"]');
  if(ta) ta.value=raw;
  updatePreview(); saveDraft();
}
function rawToVisual(){
  const raw = state.data.mes_example || document.querySelector('[data-field="mes_example_raw"]')?.value || '';
  if(!raw.trim()){ state.ui.dialogueBlocks=[]; renderDialogueBlocks(); return; }
  const blocks=raw.split(/<START>/i).filter(s=>s.trim());
  state.ui.dialogueBlocks=[];
  blocks.forEach(block=>{
    state.ui.dialogueBlocks.push({role:'start',text:''});
    const lines=block.trim().split('\n');
    lines.forEach(line=>{
      const trimmed=line.trim();
      if(!trimmed) return;
      if(trimmed.startsWith('{{char}}')||trimmed.startsWith('{{char}}：')||trimmed.startsWith('{{char}}:')){
        state.ui.dialogueBlocks.push({role:'char',text:trimmed.replace(/^\{\{char\}\}[：:]\s*/,'')});
      } else if(trimmed.startsWith('{{user}}')||trimmed.startsWith('{{user}}：')||trimmed.startsWith('{{user}}:')){
        state.ui.dialogueBlocks.push({role:'user',text:trimmed.replace(/^\{\{user\}\}[：:]\s*/,'')});
      } else {
        const last=state.ui.dialogueBlocks[state.ui.dialogueBlocks.length-1];
        if(last && last.role!=='start') last.text+='\n'+trimmed;
      }
    });
  });
  renderDialogueBlocks();
}
function addDialogueBlock(){
  if(!state.ui.dialogueBlocks.length) state.ui.dialogueBlocks.push({role:'start',text:''});
  state.ui.dialogueBlocks.push({role:'char',text:''});
  renderDialogueBlocks();
  updateExampleFromVisual();
}
function removeDialogueBlock(i){
  state.ui.dialogueBlocks.splice(i,1);
  if(state.ui.dialogueBlocks.length===1 && state.ui.dialogueBlocks[0].role!=='start'){
    state.ui.dialogueBlocks=[];
  }
  renderDialogueBlocks();
  updateExampleFromVisual();
}
function updateDialogueBlock(i,field,value){
  state.ui.dialogueBlocks[i][field]=value;
  if(field==='role' && value==='start'){
    // ensure only one start at beginning of block
  }
  updateExampleFromVisual();
}
function updateExampleFromVisual(){
  let parts=[];let currentBlock=[];
  state.ui.dialogueBlocks.forEach(b=>{
    if(b.role==='start'){
      if(currentBlock.length) parts.push(currentBlock.join('\n'));
      currentBlock=[];
    } else {
      const prefix=b.role==='char'?'{{char}}':'{{user}}';
      currentBlock.push(`${prefix}：${b.text}`);
    }
  });
  if(currentBlock.length) parts.push(currentBlock.join('\n'));
  state.data.mes_example = parts.length ? '<START>\n'+parts.join('\n\n<START>\n') : '';
  updatePreview(); saveDraft();
}
function renderDialogueBlocks(){
  const c=document.getElementById('dialogueBlocks');
  if(!state.ui.dialogueBlocks.length){ c.innerHTML='<div class="hint" style="text-align:center;padding:20px">点击下方按钮添加对话轮次</div>'; return; }
  // #1 - use event delegation via data attributes instead of inline onclick with string interpolation
  c.innerHTML=state.ui.dialogueBlocks.map((b,i)=>`
    <div class="dialogue-block">
      <select data-dlg-action="role" data-dlg-idx="${i}">
        <option value="start" ${b.role==='start'?'selected':''}>── 段落分隔 ──</option>
        <option value="char" ${b.role==='char'?'selected':''}>{{char}} 角色</option>
        <option value="user" ${b.role==='user'?'selected':''}>{{user}} 用户</option>
      </select>
      ${b.role==='start'?'<div class="hint" style="align-self:center">&lt;START&gt; 新对话段</div>':
      `<textarea rows="3" placeholder="输入对话内容..." data-dlg-action="text" data-dlg-idx="${i}">${esc(b.text)}</textarea>`}
      <button class="btn-icon btn-danger" data-dlg-action="remove" data-dlg-idx="${i}" title="删除">×</button>
    </div>
  `).join('');
}

// #1 - Event delegation for dialogue blocks (replaces inline onclick)
document.addEventListener('click', e=>{
  const t = e.target.closest('[data-dlg-action]');
  if(!t) return;
  const action = t.dataset.dlgAction;
  const idx = parseInt(t.dataset.dlgIdx);
  if(isNaN(idx)) return;
  if(action==='remove') removeDialogueBlock(idx);
});
document.addEventListener('input', e=>{
  const t = e.target.closest('[data-dlg-action]');
  if(!t) return;
  const action = t.dataset.dlgAction;
  const idx = parseInt(t.dataset.dlgIdx);
  if(isNaN(idx)) return;
  if(action==='text') updateDialogueBlock(idx,'text',t.value);
});
document.addEventListener('change', e=>{
  const t = e.target.closest('[data-dlg-action]');
  if(!t) return;
  const action = t.dataset.dlgAction;
  const idx = parseInt(t.dataset.dlgIdx);
  if(isNaN(idx)) return;
  if(action==='role') updateDialogueBlock(idx,'role',t.value);
});

// ===== DYNAMIC LISTS =====
// #1 - Safe tag pill rendering (replaces inline onclick)
function addFirstMes(){ state.ui.firstMesList.push(''); renderFirstMes(); }
function removeFirstMes(i){ if(state.ui.firstMesList.length<=1) return; state.ui.firstMesList.splice(i,1); renderFirstMes(); syncFirstMes(); }
function updateFirstMes(i,v){ state.ui.firstMesList[i]=v; syncFirstMes(); }
function syncFirstMes(){
  state.data.first_mes=state.ui.firstMesList[0]||'';
  state.data.alternate_greetings=state.ui.firstMesList.slice(1).filter(s=>s.trim());
  updatePreview(); saveDraft();
}
function renderFirstMes(){
  const c=document.getElementById('firstMesList');
  if(!c) return;
  c.innerHTML=state.ui.firstMesList.map((g,i)=>{
    const label=i===0?'主问候（first_mes）':'替代问候 #'+i;
    const badge=i===0?'<span class="badge" style="margin-left:4px">主</span>':'';
    return `
    <div style="margin-bottom:8px" data-fm-idx="${i}">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
        <span style="font-size:11px;color:var(--text-muted)">${label}${badge}</span>
        <button class="ai-btn ai-btn-sm" data-fm-action="aiOpt" data-fm-idx="${i}">✨ AI优化</button>
        ${i>0?`<button class="btn-icon btn-danger" data-fm-action="remove" data-fm-idx="${i}" title="删除" style="margin-left:auto">×</button>`:''}
      </div>
      <textarea rows="4" placeholder="${i===0?'输入第一条消息内容...':'输入替代问候内容...'}" data-fm-action="input" data-fm-idx="${i}">${esc(g)}</textarea>
    </div>`;
  }).join('');
}

// #1 - Event delegation for firstMesList
document.addEventListener('click', e=>{
  const t = e.target.closest('[data-fm-action]');
  if(!t) return;
  const action = t.dataset.fmAction;
  const idx = parseInt(t.dataset.fmIdx);
  if(isNaN(idx)) return;
  if(action==='remove') removeFirstMes(idx);
  if(action==='aiOpt') aiOptimizeFirstMes(idx);
});
document.addEventListener('input', e=>{
  const t = e.target.closest('[data-fm-action]');
  if(!t) return;
  if(t.dataset.fmAction!=='input') return;
  const idx = parseInt(t.dataset.fmIdx);
  if(isNaN(idx)) return;
  updateFirstMes(idx, t.value);
});

async function aiOptimizeFirstMes(i){
  const text=state.ui.firstMesList[i]||'';
  if(!text.trim()){showToast('请先输入内容再进行 AI 优化','error');return;}
  const container=document.querySelector(`[data-fm-idx="${i}"]`);
  const btn=container?.querySelector('[data-fm-action="aiOpt"]');
  if(btn){btn.disabled=true;btn.classList.add('loading');btn.textContent='优化中...';}
  try{
    const label=i===0?'第一条消息':'替代问候';
    const result=await callLLM([
      {role:'system',content:'你是一位专业的 Tavo AI 角色卡编写专家，精通 Character Card V3 规范。\n\n当前角色名称：'+(state.data.name||'角色')+'\n\n'+FIELD_PROMPTS.first_mes.prompt},
      {role:'user',content:'请优化以下'+label+'内容：\n\n'+text}
    ]);
    if(result){state.ui.firstMesList[i]=result;renderFirstMes();syncFirstMes();showToast(label+' AI 优化完成','success');}
  }catch(e){showToast('AI 优化失败: '+e.message,'error');}
  finally{
    const container2=document.querySelector(`[data-fm-idx="${i}"]`);
    const btn2=container2?.querySelector('[data-fm-action="aiOpt"]');
    if(btn2){btn2.disabled=false;btn2.classList.remove('loading');btn2.textContent='✨ AI优化';}
  }
}
function addGroupGreeting(){ state.ui.groupGreetings.push(''); renderGroupGreetings(); }
function removeGroupGreeting(i){ state.ui.groupGreetings.splice(i,1); renderGroupGreetings(); syncGroupGreetings(); }
function updateGroupGreeting(i,v){ state.ui.groupGreetings[i]=v; syncGroupGreetings(); }
function syncGroupGreetings(){ state.data.group_only_greetings=state.ui.groupGreetings.filter(s=>s.trim()); updatePreview(); saveDraft(); }
function renderGroupGreetings(){
  document.getElementById('groupGreetList').innerHTML=state.ui.groupGreetings.map((g,i)=>`
    <div class="dynamic-item">
      <textarea rows="2" placeholder="输入群聊开场白..." data-gg-action="input" data-gg-idx="${i}">${esc(g)}</textarea>
      <button class="btn-icon btn-danger" data-gg-action="remove" data-gg-idx="${i}">×</button>
    </div>
  `).join('');
}

// Event delegation for group greetings
document.addEventListener('click', e=>{
  const t = e.target.closest('[data-gg-action]');
  if(!t || t.dataset.ggAction!=='remove') return;
  const idx = parseInt(t.dataset.ggIdx);
  if(!isNaN(idx)) removeGroupGreeting(idx);
});
document.addEventListener('input', e=>{
  const t = e.target.closest('[data-gg-action]');
  if(!t || t.dataset.ggAction!=='input') return;
  const idx = parseInt(t.dataset.ggIdx);
  if(!isNaN(idx)) updateGroupGreeting(idx, t.value);
});

function addSource(){ state.ui.sources.push(''); renderSources(); }
function removeSource(i){ state.ui.sources.splice(i,1); renderSources(); syncSources(); }
function updateSource(i,v){ state.ui.sources[i]=v; syncSources(); }
function syncSources(){ state.data.source=state.ui.sources.filter(s=>s.trim()); updatePreview(); saveDraft(); }
function renderSources(){
  document.getElementById('sourceList').innerHTML=state.ui.sources.map((s,i)=>`
    <div class="dynamic-item">
      <input type="text" value="${esc(s)}" placeholder="https://..." data-src-action="input" data-src-idx="${i}">
      <button class="btn-icon btn-danger" data-src-action="remove" data-src-idx="${i}">×</button>
    </div>
  `).join('');
}

// Event delegation for sources
document.addEventListener('click', e=>{
  const t = e.target.closest('[data-src-action]');
  if(!t || t.dataset.srcAction!=='remove') return;
  const idx = parseInt(t.dataset.srcIdx);
  if(!isNaN(idx)) removeSource(idx);
});
document.addEventListener('input', e=>{
  const t = e.target.closest('[data-src-action]');
  if(!t || t.dataset.srcAction!=='input') return;
  const idx = parseInt(t.dataset.srcIdx);
  if(!isNaN(idx)) updateSource(idx, t.value);
});

// ===== TAGS =====
// #1 - Safe tag pill rendering using event delegation
function initTags(){
  const wrap=document.getElementById('tagWrap');
  const input=document.getElementById('tagInput');
  state.data.tags.forEach(t=>addTagPill(t));
  input.addEventListener('keydown',e=>{
    if(e.key==='Enter'||e.key===','){
      e.preventDefault();
      const v=input.value.trim().replace(/[,，;；]/g,'');
      if(v && !state.data.tags.includes(v)){
        state.data.tags.push(v);
        addTagPill(v);
        input.value='';
        updatePreview(); saveDraft();
      }
    }
    if(e.key==='Backspace' && !input.value && state.data.tags.length){
      state.data.tags.pop();
      const pills=wrap.querySelectorAll('.tag-pill');
      if(pills.length) pills[pills.length-1].remove();
      updatePreview(); saveDraft();
    }
  });
}
function addTagPill(text){
  const wrap=document.getElementById('tagWrap');
  const input=document.getElementById('tagInput');
  const pill=document.createElement('span');
  pill.className='tag-pill';
  pill.dataset.tagText=text;
  pill.innerHTML=`${esc(text)} <span class="remove" data-tag-action="remove" data-tag-text="${escAttr(text)}">×</span>`;
  wrap.insertBefore(pill,input);
}

// #1 - Event delegation for tag removal
document.addEventListener('click', e=>{
  const t = e.target.closest('[data-tag-action]');
  if(!t) return;
  if(t.dataset.tagAction==='remove'){
    const text=t.dataset.tagText;
    state.data.tags=state.data.tags.filter(x=>x!==text);
    t.closest('.tag-pill').remove();
    updatePreview(); saveDraft();
  }
});

// ===== SHARED LOREBOOK HELPERS (#12 - deduplicated) =====
function renderLBEntryHTML(entry, i, prefix){
  return `
    <div class="lb-entry" data-lb-prefix="${prefix}" data-lb-idx="${i}">
      <div class="lb-entry-header">
        <span class="entry-name">#${i+1} ${esc(entry.name||entry.comment||'未命名条目')}</span>
        <span class="entry-token-count">~${estimateTokens(entry.content||'')} tokens</span>
        <label class="checkbox-row" style="font-size:12px">
          <input type="checkbox" ${entry.enabled?'checked':''} data-lb-field="enabled" data-lb-idx="${i}"> 启用
        </label>
        <button class="ai-btn ai-btn-sm" data-lb-action="aiOpt" data-lb-idx="${i}">✨ AI优化</button>
        <button class="btn-icon btn-danger" data-lb-action="remove" data-lb-idx="${i}" title="删除">×</button>
      </div>
      <div class="lb-entry-grid">
        <div>
          <label>条目名称
            <span class="tip" data-tip="便于管理的备注名，不影响触发">?</span>
          </label>
          <input type="text" value="${esc(entry.name||'')}" data-lb-field="name" data-lb-idx="${i}" placeholder="例：身体-皮肤">
        </div>
        <div>
          <label>备注 (comment)</label>
          <input type="text" value="${esc(entry.comment||'')}" data-lb-field="comment" data-lb-idx="${i}" placeholder="可选备注">
        </div>
        <div class="full-width">
          <label>触发关键词
            <span class="tip" data-tip="对话中出现这些词时触发此条目。逗号分隔。">?</span>
          </label>
          <input type="text" value="${esc((entry.keys||[]).join(', '))}" data-lb-field="keys" data-lb-idx="${i}" placeholder="用逗号分隔，例：皮肤, 外表, 触摸">
        </div>
        <div class="full-width">
          <label>次要关键词
            <span class="tip" data-tip="需要与主关键词同时出现才触发。逗号分隔。">?</span>
          </label>
          <input type="text" value="${esc((entry.secondary_keys||[]).join(', '))}" data-lb-field="secondary_keys" data-lb-idx="${i}" placeholder="可选，逗号分隔">
        </div>
        <div class="full-width">
          <label>条目内容</label>
          <textarea rows="5" data-lb-field="content" data-lb-idx="${i}" placeholder="当关键词触发时注入的文本内容...">${esc(entry.content||'')}</textarea>
        </div>
        <div>
          <label>插入位置
            <span class="tip" data-tip="before_char: 角色描述前&#10;after_char: 角色描述后">?</span>
          </label>
          <select data-lb-field="position" data-lb-idx="${i}">
            <option value="${POSITION_BEFORE_CHAR}" ${entry.position===POSITION_BEFORE_CHAR?'selected':''}>角色描述前 (before_char)</option>
            <option value="${POSITION_AFTER_CHAR}" ${entry.position===POSITION_AFTER_CHAR||entry.position===POSITION_AFTER_CHAR_NUM?'selected':''}>角色描述后 (after_char)</option>
          </select>
        </div>
        <div>
          <label>插入顺序</label>
          <input type="number" value="${entry.insertion_order||i+1}" min="0" data-lb-field="insertion_order" data-lb-idx="${i}">
        </div>
        <div>
          <label>触发概率 (%)</label>
          <input type="number" value="${entry.probability??100}" min="0" max="100" data-lb-field="probability" data-lb-idx="${i}">
        </div>
        <div>
          <label>选择性
            <span class="tip" data-tip="启用后需同时匹配次要关键词">?</span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" ${entry.selective?'checked':''} data-lb-field="selective" data-lb-idx="${i}"> 启用选择性触发
          </label>
        </div>
        <div>
          <label>常驻条目
            <span class="tip" data-tip="常驻条目始终注入，不需要关键词触发">?</span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" ${entry.constant?'checked':''} data-lb-field="constant" data-lb-idx="${i}"> 始终注入
          </label>
        </div>
      </div>
    </div>`;
}

function updateLBEntryField(entry, field, value){
  if(field==='keys'||field==='secondary_keys'){
    entry[field]=value.split(/[,，]/).map(s=>s.trim()).filter(Boolean);
  } else if(field==='probability'||field==='insertion_order'){
    entry[field]=Number(value);
  } else if(field==='enabled'||field==='constant'||field==='selective'){
    entry[field]=!!value;
  } else {
    entry[field]=value;
  }
}

// ===== CARD LOREBOOK =====
function addLorebookEntry(){
  state.data.character_book.entries.push({
    keys:[], secondary_keys:[], content:'', extensions:{},
    enabled:true, insertion_order:state.data.character_book.entries.length+1,
    name:'', comment:'', constant:false, selective:false,
    selectiveLogic:0, position:POSITION_BEFORE_CHAR, probability:100
  });
  renderLorebookEntries();
  updatePreview(); saveDraft();
}
function removeLorebookEntry(i){
  state.data.character_book.entries.splice(i,1);
  renderLorebookEntries();
  updatePreview(); saveDraft();
}

function renderLorebookEntries(){
  const c=document.getElementById('lorebookEntries');
  c.innerHTML=state.data.character_book.entries.map((e,i)=>renderLBEntryHTML(e,i,'card')).join('');
  updateCardLBTokenDisplay();
}

function updateCardLBTokenDisplay(){
  const el=document.getElementById('cardLB_tokenInfo');
  if(!el) return;
  const entries=state.data.character_book.entries;
  const total=entries.reduce((sum,e)=>sum+estimateTokens(e.content||''),0);
  const budget=state.data.character_book.token_budget||500;
  const over=total>budget;
  el.innerHTML='<span class="token-count'+(over?' token-over':'')+'">世界书总 Token: ~'+total+' / '+budget+'</span>'+(over?'<span class="token-warn">超出预算</span>':'');
}

// ===== REGEX (shared helper) =====
function renderRXEntryHTML(entry, i, prefix){
  return `
    <div class="rx-entry" data-rx-prefix="${prefix}" data-rx-idx="${i}">
      <div class="rx-entry-header">
        <span class="entry-name">正则 #${i+1}: ${esc(entry.name||'未命名')}</span>
        ${prefix==='stRX'?`<button class="ai-btn ai-btn-sm" data-rx-action="aiOpt" data-rx-idx="${i}">✨ AI优化</button>`:''}
        <label class="checkbox-row" style="font-size:12px">
          <input type="checkbox" ${entry.enabled?'checked':''} data-rx-field="enabled" data-rx-idx="${i}"> 启用
        </label>
        <button class="btn-icon btn-danger" data-rx-action="remove" data-rx-idx="${i}" title="删除">×</button>
      </div>
      <div class="form-row">
        <label>规则名称</label>
        <input type="text" value="${esc(entry.name)}" data-rx-field="name" data-rx-idx="${i}" placeholder="例：清理系统提示">
      </div>
      <div class="form-row">
        <label>正则表达式 (Find Regex)
          <span class="tip" data-tip="要匹配的文本模式。支持标准正则语法。">?</span>
        </label>
        <input type="text" value="${esc(entry.findRegex)}" data-rx-field="findRegex" data-rx-idx="${i}" placeholder="例：^\\[系统提示\\]：(.+)$">
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <div class="form-row">
          <label>替换内容 (Replace With)</label>
          <input type="text" value="${esc(entry.replaceWith)}" data-rx-field="replaceWith" data-rx-idx="${i}" placeholder="例：$1">
          <div class="hint">可用 $1,$2 引用捕获组，{{match}} 引用完整匹配</div>
        </div>
        <div class="form-row">
          <label>替换前修剪 (Trim Strings)
            <span class="tip" data-tip="执行替换前先移除匹配内容中的这些文本，每行一个">?</span>
          </label>
          <textarea rows="2" data-rx-field="trimStrings" data-rx-idx="${i}" placeholder="每行一个要移除的文本">${esc((entry.trimStrings||[]).join('\n'))}</textarea>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
        <div class="form-row">
          <label>作用范围</label>
          <select data-rx-field="scope" data-rx-idx="${i}">
            ${REGEX_SCOPES.map(s=>`<option value="${s.value}" ${(entry.scope||[]).includes(s.value)?'selected':''}>${s.label}</option>`).join('')}
          </select>
        </div>
        <div class="form-row">
          <label>执行时机</label>
          <select data-rx-field="timing" data-rx-idx="${i}">
            ${REGEX_TIMINGS.map(t=>`<option value="${t.value}" ${entry.timing===t.value?'selected':''}>${t.label}</option>`).join('')}
          </select>
        </div>
        <div class="form-row">
          <label>替换参数</label>
          <select data-rx-field="replaceMode" data-rx-idx="${i}">
            ${REGEX_MODES.map(m=>`<option value="${m.value}" ${entry.replaceMode===m.value?'selected':''}>${m.label}</option>`).join('')}
          </select>
        </div>
      </div>
    </div>`;
}

function addRegexEntry(){
  state.ui.regexEntries.push({
    name:'', findRegex:'', replaceWith:'', trimStrings:[],
    scope:[0], timing:0, replaceMode:1, enabled:true
  });
  renderRegexEntries();
  updatePreview(); saveDraft();
}
function removeRegexEntry(i){
  state.ui.regexEntries.splice(i,1);
  renderRegexEntries();
  updatePreview(); saveDraft();
}
function updateRXField(i,field,value){
  state.ui.regexEntries[i][field]=value;
  updatePreview(); saveDraft();
}
function renderRegexEntries(){
  const c=document.getElementById('regexEntries');
  c.innerHTML=state.ui.regexEntries.map((r,i)=>renderRXEntryHTML(r,i,'card')).join('');
}

// ===== SHARED EVENT DELEGATION FOR LOREBOOK & REGEX (#1, #8) =====
document.addEventListener('click', e=>{
  // Lorebook actions
  const lbBtn = e.target.closest('[data-lb-action]');
  if(lbBtn){
    const idx = parseInt(lbBtn.dataset.lbIdx);
    if(!isNaN(idx)){
      if(lbBtn.dataset.lbAction==='remove'){
        // Determine context: card vs standalone
        const prefix = lbBtn.closest('[data-lb-prefix]')?.dataset.lbPrefix;
        if(prefix==='stLB') stLB_removeEntry(idx);
        else removeLorebookEntry(idx);
      }
      if(lbBtn.dataset.lbAction==='aiOpt'){
        const prefix = lbBtn.closest('[data-lb-prefix]')?.dataset.lbPrefix;
        if(prefix==='stLB') stLB_aiOptimize(idx);
        else aiOptimizeLBContent(idx);
      }
    }
  }
  // Regex actions
  const rxBtn = e.target.closest('[data-rx-action]');
  if(rxBtn){
    const idx = parseInt(rxBtn.dataset.rxIdx);
    if(!isNaN(idx)){
      if(rxBtn.dataset.rxAction==='remove'){
        const prefix = rxBtn.closest('[data-rx-prefix]')?.dataset.rxPrefix;
        if(prefix==='stRX') stRX_removeEntry(idx);
        else removeRegexEntry(idx);
      }
      if(rxBtn.dataset.rxAction==='aiOpt'){
        const prefix = rxBtn.closest('[data-rx-prefix]')?.dataset.rxPrefix;
        if(prefix==='stRX') stRX_aiOptimize(idx);
      }
    }
  }
});

// #8 - Lorebook field update via event delegation (no full re-render on each keystroke)
document.addEventListener('input', e=>{
  const el = e.target.closest('[data-lb-field]');
  if(el){
    const idx = parseInt(el.dataset.lbIdx);
    const field = el.dataset.lbField;
    if(isNaN(idx)) return;
    const prefix = el.closest('[data-lb-prefix]')?.dataset.lbPrefix;
    const entries = prefix==='stLB' ? stLB_state.entries : state.data.character_book.entries;
    if(entries[idx]){
      updateLBEntryField(entries[idx], field, el.value);
      if(field==='content'){
        if(prefix==='stLB') stLB_updateTokenDisplay();
        else updateCardLBTokenDisplay();
      }
      updatePreview(); saveDraft();
    }
    return;
  }
  // Regex field update
  const rxEl = e.target.closest('[data-rx-field]');
  if(rxEl){
    const idx = parseInt(rxEl.dataset.rxIdx);
    const field = rxEl.dataset.rxField;
    if(isNaN(idx)) return;
    const prefix = rxEl.closest('[data-rx-prefix]')?.dataset.rxPrefix;
    const entries = prefix==='stRX' ? stRX_state.entries : state.ui.regexEntries;
    if(entries[idx]){
      if(field==='trimStrings'){
        entries[idx][field]=rxEl.value.split('\n').filter(Boolean);
      } else {
        entries[idx][field]=rxEl.value;
      }
      updatePreview(); saveDraft();
    }
  }
});

document.addEventListener('change', e=>{
  const el = e.target.closest('[data-lb-field]');
  if(el && (el.type==='checkbox' || el.tagName==='SELECT')){
    const idx = parseInt(el.dataset.lbIdx);
    const field = el.dataset.lbField;
    if(isNaN(idx)) return;
    const prefix = el.closest('[data-lb-prefix]')?.dataset.lbPrefix;
    const entries = prefix==='stLB' ? stLB_state.entries : state.data.character_book.entries;
    if(entries[idx]){
      if(el.type==='checkbox') updateLBEntryField(entries[idx], field, el.checked);
      else updateLBEntryField(entries[idx], field, el.value);
      updatePreview(); saveDraft();
    }
  }
  const rxEl = e.target.closest('[data-rx-field]');
  if(rxEl && (rxEl.type==='checkbox' || rxEl.tagName==='SELECT')){
    const idx = parseInt(rxEl.dataset.rxIdx);
    const field = rxEl.dataset.rxField;
    if(isNaN(idx)) return;
    const prefix = rxEl.closest('[data-rx-prefix]')?.dataset.rxPrefix;
    const entries = prefix==='stRX' ? stRX_state.entries : state.ui.regexEntries;
    if(entries[idx]){
      if(rxEl.type==='checkbox') entries[idx][field]=!!rxEl.checked;
      else if(field==='scope') entries[idx][field]=[Number(rxEl.value)];
      else if(field==='timing'||field==='replaceMode') entries[idx][field]=Number(rxEl.value);
      else entries[idx][field]=rxEl.value;
      updatePreview(); saveDraft();
    }
  }
});

// ===== LOREBOOK IMPORT/EXPORT =====
function importLorebook(){
  const inp=document.createElement('input');
  inp.type='file'; inp.accept='.json';
  inp.onchange=e=>{
    const file=e.target.files[0];
    if(!file) return;
    const reader=new FileReader();
    reader.onload=ev=>{
      try{
        const raw=JSON.parse(ev.target.result);
        const data=raw.spec==='lorebook_v3'&&raw.data?raw.data:raw;
        const entries=data.entries||[];
        const parsed=Array.isArray(entries)?entries.map(e=>parseLBEntry(e)):Object.values(entries).map(e=>parseLBEntry(e));
        state.data.character_book.entries.push(...parsed);
        if(data.scan_depth) state.data.character_book.scan_depth=data.scan_depth;
        if(data.token_budget) state.data.character_book.token_budget=data.token_budget;
        if(data.recursive_scanning!==undefined) state.data.character_book.recursive_scanning=data.recursive_scanning;
        const sd=document.querySelector('[data-field="lb_scan_depth"]');
        if(sd) sd.value=state.data.character_book.scan_depth;
        const tb=document.querySelector('[data-field="lb_token_budget"]');
        if(tb) tb.value=state.data.character_book.token_budget;
        const rs=document.querySelector('[data-field="lb_recursive_scanning"]');
        if(rs) rs.checked=state.data.character_book.recursive_scanning;
        renderLorebookEntries();
        updatePreview(); saveDraft();
        showToast(`已导入 ${parsed.length} 个世界书条目`,'success');
      }catch(err){ showToast('世界书 JSON 解析失败: '+err.message,'error'); }
    };
    reader.readAsText(file);
  };
  inp.click();
}
function exportLorebook(){
  const lb=state.data.character_book;
  const data={
    name:lb.name||state.data.name||'',
    description:lb.description||'',
    scan_depth:lb.scan_depth,
    token_budget:lb.token_budget,
    recursive_scanning:lb.recursive_scanning,
    entries:{}
  };
  lb.entries.forEach((e,i)=>{
    data.entries[i+1]={
      uid:i+1,
      key:e.keys||[],
      keysecondary:e.secondary_keys||[],
      comment:e.comment||e.name||'',
      content:e.content||'',
      constant:!!e.constant,
      selective:!!e.selective,
      selectiveLogic:e.selectiveLogic||0,
      order:e.insertion_order??(i+1),
      position:e.position===POSITION_AFTER_CHAR?POSITION_AFTER_CHAR_NUM:0,
      disable:!e.enabled,
      probability:e.probability??100,
      useProbability:true,
      displayIndex:i+1,
      name:e.name||'',
      case_sensitive:!!e.case_sensitive,
      use_regex:!!e.use_regex,
      enabled:e.enabled!==false,
      extensions:{depth:4,weight:10,addMemo:true,displayIndex:i+1,useProbability:true}
    };
  });
  const json=JSON.stringify(data,null,2);
  return saveDesktopExport((state.data.name||'lorebook')+'_world_info.json',json);
}

// ===== COLLAPSE =====
// #6 - Use ID-based lookup instead of fragile DOM traversal
function toggleCollapse(el){
  el.classList.toggle('open');
  const body = el.closest('.section-card')?.querySelector('.collapse-body');
  if(body) body.classList.toggle('open');
}

// ===== PREVIEW =====
let currentPreviewTab='json';
function switchPreview(tab,btn){
  currentPreviewTab=tab;
  document.querySelectorAll('.preview-tab').forEach(t=>t.classList.remove('active'));
  if(btn) btn.classList.add('active');
  updatePreview();
}
function updatePreview(){
  clearTimeout(previewTimer);
  updateWorkspaceStatus();
  previewTimer=setTimeout(_renderPreview, 300);
}
function _renderPreview(){
  const el=document.getElementById('previewContent');
  if(!el) return;
  if(currentPreviewTab==='json'){
    const card=buildV3Card();
    const json=JSON.stringify(card,null,2);
    el.innerHTML=syntaxHighlight(json);
  } else {
    const d=state.data;
    el.innerHTML=`
<div class="card-preview">
<h3>${esc(d.name||'未命名角色')}</h3>
${d.description?`<p class="card-preview-desc">${esc(d.description.substring(0,500))}${d.description.length>500?'...':''}</p>`:''}
${d.personality?`<p><b>性格：</b>${esc(d.personality)}</p>`:''}
${d.scenario?`<p><b>场景：</b>${esc(d.scenario.substring(0,200))}</p>`:''}
${d.tags.length?`<p><b>标签：</b>${d.tags.map(t=>`<span class="preview-tag">${esc(t)}</span>`).join('')}</p>`:''}
${d.character_book?.entries?.length?`<p class="card-preview-meta"><b>世界书：</b>${d.character_book.entries.length} 个条目</p>`:''}
</div>`;
  }
}
function updateWorkspaceStatus(){
  const required = [
    { key:'name', label:'角色名称', done:!!state.data.name?.trim() },
    { key:'description', label:'角色描述', done:!!state.data.description?.trim() },
    { key:'personality', label:'性格特点', done:!!state.data.personality?.trim() },
    { key:'scenario', label:'情景设定', done:!!state.data.scenario?.trim() },
    { key:'first_mes', label:'开场消息', done:!!state.data.first_mes?.trim() },
    { key:'mes_example', label:'对话示例', done:!!state.data.mes_example?.trim() },
  ];
  const doneCount = required.filter(item=>item.done).length;
  const score = Math.round((doneCount / required.length) * 100);
  const scoreText = score + '%';
  const completionScore=document.getElementById('completionScore');
  const heroCompletion=document.getElementById('heroCompletion');
  const fieldChecklist=document.getElementById('fieldChecklist');
  if(completionScore) completionScore.textContent=scoreText;
  if(heroCompletion) heroCompletion.textContent=scoreText;
  reportCardDraft();
  if(fieldChecklist){
    fieldChecklist.innerHTML=required.map(item=>`
      <div class="check-item ${item.done?'complete':''}">
        <span>${item.label}</span>
        <strong>${item.done?'已填':'待填'}</strong>
      </div>`).join('');
  }
  document.querySelectorAll('.workspace-nav [data-required]').forEach(link=>{
    const key=link.dataset.required;
    const item=required.find(r=>r.key===key);
    link.classList.toggle('complete',!!item?.done);
  });
  updateCardTokenDisplay();
}

function updateCardTokenDisplay(){
  const el=document.getElementById('cardTokenInfo');
  if(!el) return;
  const d=state.data;
  const fields=[
    {label:'描述',val:d.description||''},
    {label:'性格',val:d.personality||''},
    {label:'场景',val:d.scenario||''},
    {label:'开场',val:d.first_mes||''},
    {label:'示例',val:d.mes_example||''},
    {label:'系统提示',val:d.system_prompt||''},
    {label:'后历史',val:d.post_history_instructions||''},
  ];
  let total=0;
  const parts=[];
  fields.forEach(f=>{
    const t=estimateTokens(f.val);
    if(t>0){ parts.push(f.label+': '+t); total+=t; }
  });
  const lbEntries=d.character_book?.entries||[];
  if(lbEntries.length){
    const lbTotal=lbEntries.reduce((s,e)=>s+estimateTokens(e.content||''),0);
    parts.push('世界书: '+lbTotal);
    total+=lbTotal;
  }
  el.innerHTML=total>0?'<span class="hero-token-label">Token</span><span class="hero-token-value">~'+total+'</span><span class="hero-token-detail" title="'+esc(parts.join(' / '))+'">'+parts.length+' 项</span>':'';
}
function syntaxHighlight(json){
  return json.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?/g, m=>{
      let cls='json-string';
      if(m.endsWith(':')){ cls='json-key'; m=m.replace(/:$/,''); return `<span class="${cls}">${m}</span>:`; }
      return `<span class="${cls}">${m}</span>`;
    })
    .replace(/\b(true|false)\b/g,'<span class="json-bool">$1</span>')
    .replace(/\bnull\b/g,'<span class="json-null">null</span>')
    .replace(/\b(-?\d+\.?\d*)\b/g,'<span class="json-number">$1</span>');
}

// ===== BUILD V3 CARD =====
function buildV3Card(){
  const d=state.data;
  const sysPrompt = d.system_prompt||'';
  const postHist = d.post_history_instructions||'';

  const card = {
    spec:'chara_card_v3',
    spec_version:'3.0',
    data:{
      name: d.name,
      description: d.description,
      personality: d.personality,
      scenario: d.scenario,
      first_mes: d.first_mes,
      mes_example: d.mes_example,
      alternate_greetings: d.alternate_greetings||[],
      group_only_greetings: d.group_only_greetings||[],
      system_prompt: document.getElementById('sysOriginal').checked && sysPrompt ? '{{original}}\n'+sysPrompt : sysPrompt,
      post_history_instructions: document.getElementById('postOriginal').checked && postHist ? '{{original}}\n'+postHist : postHist,
      tags: d.tags||[],
      creator: d.creator,
      character_version: d.character_version,
      creator_notes: d.creator_notes,
      extensions: {...(d.extensions||{})},
      source: d.source||[],
      creation_date: d.creation_date||Math.floor(Date.now()/1000),
      modification_date: Math.floor(Date.now()/1000)
    }
  };

  if(d.nickname) card.data.nickname = d.nickname;

  if(d.character_book && d.character_book.entries && d.character_book.entries.length){
    card.data.character_book = {
      name: d.character_book.name||d.name||'',
      description: d.character_book.description||'',
      scan_depth: d.character_book.scan_depth||50,
      token_budget: d.character_book.token_budget||500,
      recursive_scanning: !!d.character_book.recursive_scanning,
      entries: d.character_book.entries.map((e,i)=>({
        keys: e.keys||[],
        secondary_keys: e.secondary_keys||[],
        content: e.content||'',
        extensions: e.extensions||{},
        enabled: e.enabled!==false,
        insertion_order: e.insertion_order??(i+1),
        name: e.name||'',
        comment: e.comment||'',
        constant: !!e.constant,
        selective: !!e.selective,
        selectiveLogic: e.selectiveLogic||0,
        position: e.position||POSITION_BEFORE_CHAR,
        probability: e.probability??100,
        case_sensitive: e.case_sensitive||false,
        use_regex: !!e.use_regex,
        id: e.id??(i+1),
        priority: e.priority??e.insertion_order??(i+1)
      }))
    };
  }

  if(state.ui.regexEntries.length){
    card.data.extensions.regex = state.ui.regexEntries.filter(r=>r.enabled).map(r=>({
      scriptName: r.name||'未命名',
      findRegex: r.findRegex,
      replaceString: r.replaceWith,
      trimStrings: r.trimStrings||[],
      placement: r.scope||[0],
      disabled: !r.enabled,
      markdownOnly: false,
      promptOnly: false,
      runOnEdit: true,
      substituteRegex: true,
      minDepth: null,
      maxDepth: null
    }));
  }

  return card;
}

// ===== EXPORT =====
async function saveDesktopExport(filename, contents){
  try {
    const saved = await window.tavoDesktop.saveExport(filename, contents);
    if (!saved.canceled) showToast('已保存 ' + saved.filename, 'success');
    return !saved.canceled;
  } catch (error) {
    showToast('未能保存，请检查文件名、目录权限或文件占用', 'error');
    return false;
  }
}

function exportJSON(){
  const card=buildV3Card();
  const json=JSON.stringify(card,null,2);
  return saveDesktopExport((state.data.name||'character')+'.json',json);
}
function exportPNG(){
  const card=buildV3Card();
  const json=JSON.stringify(card);
  // #5 - Safe encoding with error handling
  let encoded;
  try {
    encoded=btoa(unescape(encodeURIComponent(json)));
  } catch(e) {
    showToast('PNG 导出编码失败: '+e.message,'error');
    return;
  }

  const canvas=document.createElement('canvas');
  canvas.width=256; canvas.height=256;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#1a1a2e';
  ctx.fillRect(0,0,256,256);
  ctx.fillStyle='#6c5ce7';
  ctx.font='bold 24px sans-serif';
  ctx.textAlign='center';
  ctx.fillText(state.data.name||'角色',128,120);
  ctx.font='14px sans-serif';
  ctx.fillStyle='#8b949e';
  ctx.fillText('Tavo Character Card',128,150);

  canvas.toBlob(blob=>{
    const reader=new FileReader();
    reader.onload=function(){
      const pngData=new Uint8Array(reader.result);
      const signature=pngData.slice(0,8);
      const chunks=[];
      let pos=8;
      while(pos<pngData.length){
        // #4 - Bounds check for PNG chunk parsing
        if(pos+8>pngData.length) break;
        const len=(pngData[pos]<<24)|(pngData[pos+1]<<16)|(pngData[pos+2]<<8)|pngData[pos+3];
        if(pos+12+len>pngData.length) break;
        const type=String.fromCharCode(pngData[pos+4],pngData[pos+5],pngData[pos+6],pngData[pos+7]);
        const data=pngData.slice(pos,pos+12+len);
        chunks.push(data);
        pos+=12+len;
        if(type==='IEND') break;
      }

      const crcTable=(function(){
        const t=new Uint32Array(256);
        for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++){if(c&1)c=0xEDB88320^(c>>>1);else c=c>>>1;}t[n]=c;}
        return t;
      })();
      function crc32(buf){
        let c=0xFFFFFFFF;
        for(let i=0;i<buf.length;i++) c=crcTable[(c^buf[i])&0xFF]^(c>>>8);
        return (c^0xFFFFFFFF)>>>0;
      }
      function buildTextChunk(keyword,value){
        const kwBytes=new TextEncoder().encode(keyword);
        const valBytes=new TextEncoder().encode(value);
        const textData=new Uint8Array(kwBytes.length+1+valBytes.length);
        textData.set(kwBytes,0);textData[kwBytes.length]=0;textData.set(valBytes,kwBytes.length+1);
        const typeBytes=new TextEncoder().encode('tEXt');
        const lenBytes=new Uint8Array(4);
        lenBytes[0]=(textData.length>>24)&0xFF;lenBytes[1]=(textData.length>>16)&0xFF;
        lenBytes[2]=(textData.length>>8)&0xFF;lenBytes[3]=textData.length&0xFF;
        const crcBuf=new Uint8Array(4+textData.length);
        crcBuf.set(typeBytes,0);crcBuf.set(textData,4);
        const crcVal=crc32(crcBuf);
        const crcBytes=new Uint8Array(4);
        crcBytes[0]=(crcVal>>24)&0xFF;crcBytes[1]=(crcVal>>16)&0xFF;
        crcBytes[2]=(crcVal>>8)&0xFF;crcBytes[3]=crcVal&0xFF;
        return {lenBytes,typeBytes,textData,crcBytes,size:4+4+textData.length+4};
      }
      const ccv3Chunk=buildTextChunk('ccv3',encoded);
      const charaChunk=buildTextChunk('chara',encoded);

      const iend=chunks.pop();
      const result=new Uint8Array(signature.length+
        chunks.reduce((s,c)=>s+c.length,0)+
        ccv3Chunk.size+charaChunk.size+iend.length);
      let offset=0;
      result.set(signature,offset);offset+=signature.length;
      for(let i=0;i<chunks.length;i++){result.set(chunks[i],offset);offset+=chunks[i].length;}
      result.set(ccv3Chunk.lenBytes,offset);offset+=4;
      result.set(ccv3Chunk.typeBytes,offset);offset+=4;
      result.set(ccv3Chunk.textData,offset);offset+=ccv3Chunk.textData.length;
      result.set(ccv3Chunk.crcBytes,offset);offset+=4;
      result.set(charaChunk.lenBytes,offset);offset+=4;
      result.set(charaChunk.typeBytes,offset);offset+=4;
      result.set(charaChunk.textData,offset);offset+=charaChunk.textData.length;
      result.set(charaChunk.crcBytes,offset);offset+=4;
      result.set(iend,offset);

      saveDesktopExport((state.data.name||'character')+'.png',result);
    };
    reader.readAsArrayBuffer(blob);
  },'image/png');
}

// ===== IMPORT =====
// #4 - Safe PNG parsing with bounds checks
function importCard(){ document.getElementById('fileInput').click(); }
function handleFileImport(e){
  const file=e.target.files[0];
  if(!file) return;

  if(file.name.endsWith('.json')||file.name.endsWith('.charx')){
    const reader=new FileReader();
    reader.onload=ev=>{
      try{
        const data=JSON.parse(ev.target.result);
        loadCard(data);
        showToast('JSON 导入成功','success');
      }catch(err){ showToast('JSON 解析失败: '+err.message,'error'); }
    };
    reader.readAsText(file);
  } else if(file.name.endsWith('.png')){
    const reader=new FileReader();
    reader.onload=ev=>{
      try{
        const buf=new Uint8Array(ev.target.result);
        let pos=8;
        while(pos+8<=buf.length){
          const len=(buf[pos]<<24)|(buf[pos+1]<<16)|(buf[pos+2]<<8)|buf[pos+3];
          // #4 - Bounds check
          if(pos+12+len>buf.length) break;
          const type=String.fromCharCode(buf[pos+4],buf[pos+5],buf[pos+6],buf[pos+7]);
          if(type==='tEXt'){
            const data=buf.slice(pos+8,pos+8+len);
            const ni=data.indexOf(0);
            if(ni<0){ pos+=12+len; continue; }
            const kw=new TextDecoder('iso-8859-1').decode(data.slice(0,ni));
            if(kw==='ccv3'||kw==='chara'){
              const encoded=new TextDecoder('iso-8859-1').decode(data.slice(ni+1));
              const decoded=decodeURIComponent(escape(atob(encoded)));
              const card=JSON.parse(decoded);
              loadCard(card);
              showToast('PNG 角色卡导入成功'+(kw==='ccv3'?' (V3)':' (V2 兼容)'),'success');
              break;
            }
          }
          if(type==='IEND') break;
          pos+=12+len;
        }
      }catch(err){ showToast('PNG 解析失败: '+err.message,'error'); }
    };
    reader.readAsArrayBuffer(file);
  }
  e.target.value='';
}

// --- TXT / Markdown 资料导入 → AI 生成角色卡 ---
const MAX_TXT_IMPORT_CHARS = 50000;

function prepareTextImport(text){
  const source = text || '';
  if(source.length <= MAX_TXT_IMPORT_CHARS){
    return { text: source, truncated: false };
  }
  return {
    text: source.slice(0, MAX_TXT_IMPORT_CHARS),
    truncated: true
  };
}

function importTxt(){ document.getElementById('txtFileInput').click(); }

function handleTxtImport(e){
  const file=e.target.files[0];
  if(!file) return;

  const fileName=file.name.toLowerCase();
  if(!(fileName.endsWith('.txt')||fileName.endsWith('.md'))){
    showToast('仅支持 .txt 或 .md 文件','error');
    e.target.value='';
    return;
  }

  const reader=new FileReader();
  reader.onload=ev=>{
    const prepared=prepareTextImport(String(ev.target.result||''));

    if(!prepared.text.trim()){
      showToast('文本文件为空，无法生成角色卡','error');
      e.target.value='';
      return;
    }

    // 打开 modal 并预填文本
    openAIGenerate('txtToCard');
    const desc=document.getElementById('aiGenDesc');
    if(desc) desc.value=prepared.text;

    if(prepared.truncated){
      showToast('文本过长，已截取前 '+MAX_TXT_IMPORT_CHARS+' 字生成','warning');
      const statusEl=document.getElementById('aiGenStatus');
      if(statusEl) statusEl.textContent='文本过长，已截取前 '+MAX_TXT_IMPORT_CHARS+' 字';
    }

    // 自动开始生成
    aiGenerateAll();
  };
  reader.onerror=()=>{
    showToast('文本文件读取失败','error');
    e.target.value='';
  };
  reader.readAsText(file);
  e.target.value='';
}

function parseLBEntry(e){
  return {
    keys:e.keys||e.key||[],
    secondary_keys:e.secondary_keys||e.keysecondary||[],
    content:e.content||'',
    extensions:e.extensions||{},
    enabled:e.enabled!==false&&e.disable!==true,
    insertion_order:e.insertion_order??e.order??0,
    name:e.name||'',
    comment:e.comment||'',
    constant:!!e.constant,
    selective:!!e.selective,
    selectiveLogic:e.selectiveLogic||0,
    position:typeof e.position==='number'?(e.position===POSITION_AFTER_CHAR_NUM?POSITION_AFTER_CHAR:POSITION_BEFORE_CHAR):(e.position||POSITION_BEFORE_CHAR),
    probability:e.probability??100,
    case_sensitive:!!e.case_sensitive
  };
}

// #10 - Stricter V1 format detection
function loadCard(card){
  // Detect standalone world_info JSON (has 'entries' at top level, no spec)
  const isWorldInfo = !card.spec && card.entries && typeof card.entries==='object';
  if(isWorldInfo){
    state.data.character_book={
      name:card.name||'',
      description:card.description||'',
      scan_depth:card.scan_depth||50,
      token_budget:card.token_budget||500,
      recursive_scanning:!!card.recursive_scanning,
      entries:[]
    };
    const rawEntries=card.entries;
    if(Array.isArray(rawEntries)){
      state.data.character_book.entries=rawEntries.map(e=>parseLBEntry(e));
    } else {
      state.data.character_book.entries=Object.values(rawEntries).map(e=>parseLBEntry(e));
    }
    const sd=document.querySelector('[data-field="lb_scan_depth"]');
    if(sd) sd.value=state.data.character_book.scan_depth;
    const tb=document.querySelector('[data-field="lb_token_budget"]');
    if(tb) tb.value=state.data.character_book.token_budget;
    const rs=document.querySelector('[data-field="lb_recursive_scanning"]');
    if(rs) rs.checked=state.data.character_book.recursive_scanning;
    renderLorebookEntries();
    updatePreview(); saveDraft();
    showToast('世界书 JSON 导入成功（已合并到世界书模块）','success');
    return;
  }

  const isV2 = card.spec==='chara_card_v2' && card.data;
  const isV3 = card.spec==='chara_card_v3' && card.data;
  // #10 - Stricter V1 check: require at least one core character field
  const isV1 = !card.spec && card.name && (card.description || card.first_mes || card.personality || card.scenario);

  let d;
  if(isV2||isV3) d=card.data;
  else if(isV1) d=card;
  else { showToast('无法识别的格式。支持 CCv1/v2/v3 角色卡、世界书 JSON。','error'); return; }

  const fields=['name','nickname','description','personality','scenario',
    'mes_example','system_prompt','post_history_instructions','creator','creator_notes',
    'character_version'];
  fields.forEach(f=>{
    if(d[f]!==undefined){
      state.data[f]=d[f]||'';
      const el=document.querySelector(`[data-field="${f}"]`);
      if(el) el.value=state.data[f];
    }
  });

  const fm=d.first_mes||'';
  const altG=d.alternate_greetings||[];
  state.data.first_mes=fm;
  state.data.alternate_greetings=altG;
  state.ui.firstMesList=fm?[fm,...altG]:altG.length?[altG[0],...altG.slice(1)]:[''];
  renderFirstMes();

  if(state.data.system_prompt.startsWith('{{original}}')){
    state.data.system_prompt=state.data.system_prompt.replace(/^\{\{original\}\}\n?/,'');
    document.getElementById('sysOriginal').checked=true;
    const el=document.querySelector('[data-field="system_prompt"]');
    if(el) el.value=state.data.system_prompt;
  }
  if(state.data.post_history_instructions.startsWith('{{original}}')){
    state.data.post_history_instructions=state.data.post_history_instructions.replace(/^\{\{original\}\}\n?/,'');
    document.getElementById('postOriginal').checked=true;
    const el=document.querySelector('[data-field="post_history_instructions"]');
    if(el) el.value=state.data.post_history_instructions;
  }

  state.data.tags=d.tags||[];
  document.getElementById('tagWrap').querySelectorAll('.tag-pill').forEach(p=>p.remove());
  state.data.tags.forEach(t=>addTagPill(t));

  state.ui.groupGreetings=(d.group_only_greetings||['']);
  if(!state.ui.groupGreetings.length) state.ui.groupGreetings=[''];
  renderGroupGreetings();

  state.data.source=d.source||[];
  state.ui.sources=state.data.source.length?[...state.data.source]:[''];
  renderSources();

  if(state.data.mes_example){
    rawToVisual();
    const rawEl=document.querySelector('[data-field="mes_example_raw"]');
    if(rawEl) rawEl.value=state.data.mes_example;
  }

  if(d.character_book){
    state.data.character_book={
      name:d.character_book.name||'',
      description:d.character_book.description||'',
      scan_depth:d.character_book.scan_depth||50,
      token_budget:d.character_book.token_budget||500,
      recursive_scanning:!!d.character_book.recursive_scanning,
      entries:[]
    };
    const rawEntries=d.character_book.entries||[];
    if(Array.isArray(rawEntries)){
      state.data.character_book.entries=rawEntries.map(e=>parseLBEntry(e));
    } else {
      state.data.character_book.entries=Object.values(rawEntries).map(e=>parseLBEntry(e));
    }
    const sd=document.querySelector('[data-field="lb_scan_depth"]');
    if(sd) sd.value=state.data.character_book.scan_depth;
    const tb=document.querySelector('[data-field="lb_token_budget"]');
    if(tb) tb.value=state.data.character_book.token_budget;
    const rs=document.querySelector('[data-field="lb_recursive_scanning"]');
    if(rs) rs.checked=state.data.character_book.recursive_scanning;
  }
  renderLorebookEntries();

  if(d.extensions?.regex){
    state.ui.regexEntries=d.extensions.regex.map(r=>({
      name:r.scriptName||'',
      findRegex:r.findRegex||'',
      replaceWith:r.replaceString||'',
      trimStrings:r.trimStrings||[],
      scope:r.placement||[0],
      timing:r.timing||0,
      replaceMode:r.substituteRegex?1:0,
      enabled:!r.disabled
    }));
    renderRegexEntries();
  }

  updatePreview();
  saveDraft();
}

// ===== NEW CARD =====
// #23 - Reset state properly instead of full page reload
function newCard(){
  if(!confirm('确定要新建角色卡吗？当前内容将被清除。')) return;
  localStorage.removeItem('tavo-draft');
  // Reset state to defaults
  state.data = {
    name:'', nickname:'', character_version:'1.0',
    description:'', personality:'', scenario:'',
    first_mes:'', mes_example:'',
    alternate_greetings:[], group_only_greetings:[],
    system_prompt:'', post_history_instructions:'',
    tags:[], creator:'', creator_notes:'', source:[],
    extensions:{},
    character_book:{ name:'', description:'', scan_depth:50, token_budget:500, recursive_scanning:false, entries:[] }
  };
  state.ui = {
    tags:[], altGreetings:[''], firstMesList:[''],
    groupGreetings:[''], sources:[''],
    dialogueBlocks:[], exampleMode:'visual', regexEntries:[]
  };
  // Clear form fields
  const fields=['name','nickname','description','personality','scenario',
    'mes_example','system_prompt','post_history_instructions','creator','creator_notes',
    'character_version'];
  fields.forEach(f=>{
    const el=document.querySelector(`[data-field="${f}"]`);
    if(el) el.value = f==='character_version'?'1.0':'';
  });
  const rawEl=document.querySelector('[data-field="mes_example_raw"]');
  if(rawEl) rawEl.value='';
  document.getElementById('tagWrap').querySelectorAll('.tag-pill').forEach(p=>p.remove());
  document.getElementById('sysOriginal').checked=true;
  document.getElementById('postOriginal').checked=true;
  renderFirstMes();
  renderGroupGreetings();
  renderSources();
  renderDialogueBlocks();
  renderLorebookEntries();
  renderRegexEntries();
  updatePreview();
}

// ===== COPY JSON =====
function copyJSON(){
  const card=buildV3Card();
  const json=JSON.stringify(card,null,2);
  navigator.clipboard.writeText(json).then(()=>showToast('JSON 已复制到剪贴板','success'))
    .catch(()=>showToast('复制失败','error'));
}

function togglePreview(){
  document.getElementById('previewPanel').classList.toggle('mobile-open');
}

// ===== TOAST =====
function showToast(msg,type){
  const t=document.getElementById('toast');
  t.textContent=msg;
  t.className='toast toast-'+(type||'success')+' show';
  if (showToast.timer) clearTimeout(showToast.timer);
  showToast.timer=setTimeout(()=>t.classList.remove('show'),type==='warning'||type==='error'?4500:2500);
}

// ===== SIDEBAR ACTIVE =====
// #24 - Throttled scroll handler
let scrollTick=false;
document.querySelector('.editor')?.addEventListener('scroll',()=>{
  if(scrollTick) return;
  scrollTick=true;
  requestAnimationFrame(()=>{
    const sections=document.querySelectorAll('.section-anchor');
    let active='';
    sections.forEach(s=>{
      const rect=s.getBoundingClientRect();
      if(rect.top<200) active=s.id;
    });
    document.querySelectorAll('.workspace-nav a').forEach(a=>{
      a.classList.toggle('active',a.getAttribute('href')==='#'+active);
    });
    scrollTick=false;
  });
});

// ===== INIT =====
document.addEventListener('tavo-desktop-ready',()=>{
  const hasDraft = loadDraft();
  if(hasDraft) cardDraftState='saved';

  if(hasDraft){
    const fields=['name','nickname','description','personality','scenario',
      'mes_example','system_prompt','post_history_instructions','creator','creator_notes',
      'character_version'];
    fields.forEach(f=>{
      const el=document.querySelector(`[data-field="${f}"]`);
      if(el && state.data[f]) el.value=state.data[f];
    });

    document.getElementById('tagWrap').querySelectorAll('.tag-pill').forEach(p=>p.remove());
    (state.data.tags||[]).forEach(t=>addTagPill(t));

    state.ui.firstMesList = state.ui.firstMesList?.length ? state.ui.firstMesList :
      (state.data.first_mes ? [state.data.first_mes, ...(state.data.alternate_greetings||[])] : ['']);
    state.ui.groupGreetings = state.ui.groupGreetings?.length ? state.ui.groupGreetings : [''];
    state.ui.sources = state.ui.sources?.length ? state.ui.sources : [''];
    renderFirstMes();
    renderGroupGreetings();
    renderSources();

    if(state.data.mes_example){
      rawToVisual();
      const rawEl=document.querySelector('[data-field="mes_example_raw"]');
      if(rawEl) rawEl.value=state.data.mes_example;
    }

    if(state.data.character_book){
      const sd=document.querySelector('[data-field="lb_scan_depth"]');
      if(sd) sd.value=state.data.character_book.scan_depth||50;
      const tb=document.querySelector('[data-field="lb_token_budget"]');
      if(tb) tb.value=state.data.character_book.token_budget||500;
      const rs=document.querySelector('[data-field="lb_recursive_scanning"]');
      if(rs) rs.checked=!!state.data.character_book.recursive_scanning;
    }
    renderLorebookEntries();

    if(state.ui.regexEntries?.length) renderRegexEntries();

    if(state.data.system_prompt?.startsWith('{{original}}')){
      document.getElementById('sysOriginal').checked=true;
    }
    if(state.data.post_history_instructions?.startsWith('{{original}}')){
      document.getElementById('postOriginal').checked=true;
    }
  } else {
    state.ui.firstMesList=[''];
    renderFirstMes();
    renderGroupGreetings();
    renderSources();
    renderDialogueBlocks();
    renderLorebookEntries();
    renderRegexEntries();
  }

  initTags();
  injectAIButtons();
  updatePreview();
  switchTab('novelist');

  window.addEventListener('beforeunload',e=>{
    const cardOk = !['pending','failed'].includes(cardDraftState) || persistCardDraft();
    const novelOk = window.nv_flushDraft?.() !== false;
    if (!cardOk || !novelOk) {
      e.preventDefault();
      e.returnValue='';
    }
  });
});

// ===== TAB SWITCHING =====
let currentTab='novelist';
function switchTab(tab){
  if(!['novelist','card','lorebook','regex'].includes(tab)) return;
  window.TavoWorkspace?.beforeTab(tab);
  currentTab=tab;
  document.querySelectorAll('.mode-tab').forEach(b=>b.classList.remove('active'));
  document.querySelector(`.mode-tab[data-tab="${tab}"]`)?.classList.add('active');
  const app=document.querySelector('.app-shell');
  const cardSections=document.getElementById('cardSections');
  const stLB=document.getElementById('standaloneLorebook');
  const stRX=document.getElementById('standaloneRegex');
  const stNV=document.getElementById('standaloneNovelist');
  cardSections.classList.toggle('hidden',tab!=='card');
  stLB.classList.toggle('active',tab==='lorebook');
  stRX.classList.toggle('active',tab==='regex');
  stNV.classList.toggle('active',tab==='novelist');
  app.classList.toggle('standalone',tab!=='card');
  const heroMode=document.getElementById('heroMode');
  const modeNames={card:'角色卡模式',lorebook:'独立世界书模式',regex:'独立正则模式',novelist:'小说家模式'};
  if(heroMode) heroMode.textContent=modeNames[tab]||'';
  if(tab==='lorebook'&&!stLB.dataset.init){stLB_syncUI();stLB.dataset.init='1';}
  if(tab==='regex'&&!stRX.dataset.init){stRX_renderEntries();stRX.dataset.init='1';}
  if(tab==='novelist'&&!stNV.dataset.init){window.nvInit?.();stNV.dataset.init='1';}
  updateWorkspaceStatus();
  window.TavoWorkspace?.afterTab(tab);
}

// ===== STANDALONE LOREBOOK =====
const stLB_state={name:'',description:'',scan_depth:50,token_budget:1024,recursive_scanning:false,entries:[]};
window.stLB_state = stLB_state;
window.stLB_updateTokenDisplay = stLB_updateTokenDisplay;

function stLB_new(){
  if(stLB_state.entries.length&&!confirm('确定新建？当前内容将被清除。'))return;
  stLB_state.name='';stLB_state.description='';stLB_state.scan_depth=50;stLB_state.token_budget=1024;stLB_state.recursive_scanning=false;stLB_state.entries=[];
  stLB_syncUI();showToast('已新建','success');
}

function stLB_syncUI(){
  document.getElementById('stLB_name').value=stLB_state.name;
  document.getElementById('stLB_desc').value=stLB_state.description;
  document.getElementById('stLB_scan').value=stLB_state.scan_depth;
  document.getElementById('stLB_budget').value=stLB_state.token_budget;
  document.getElementById('stLB_recursive').checked=stLB_state.recursive_scanning;
  stLB_renderEntries();
  stLB_updateTokenDisplay();
}

function stLB_calcTokens(){
  return stLB_state.entries.reduce((sum,e)=>sum+estimateTokens(e.content||''),0);
}

function stLB_updateTokenDisplay(){
  const el=document.getElementById('stLB_tokenInfo');
  if(!el) return;
  const total=stLB_calcTokens();
  const budget=stLB_state.token_budget||1024;
  const over=total>budget;
  el.innerHTML='<span class="token-count'+(over?' token-over':'')+'">~'+total+' / '+budget+' tokens</span>'+(over?'<span class="token-warn">超出预算</span>':'');
}

function stLB_addEntry(){
  stLB_state.entries.push({keys:[],secondary_keys:[],content:'',name:'',comment:'',constant:false,selective:false,selectiveLogic:0,position:POSITION_BEFORE_CHAR,probability:100,insertion_order:stLB_state.entries.length+1,enabled:true,case_sensitive:false,extensions:{}});
  stLB_renderEntries();
}

function stLB_removeEntry(i){stLB_state.entries.splice(i,1);stLB_renderEntries();}

// #12 - Uses shared updateLBEntryField
function stLB_updateField(i,f,v){
  const e=stLB_state.entries[i];if(!e)return;
  updateLBEntryField(e,f,v);
  stLB_updateTokenDisplay();
  saveDraft();
}

function stLB_renderEntries(){
  const c=document.getElementById('stLB_entries');
  document.getElementById('stLB_count').textContent=`(${stLB_state.entries.length} 条)`;
  if(!stLB_state.entries.length){c.innerHTML='<div class="hint" style="text-align:center;padding:20px">暂无条目，点击下方按钮添加</div>';return;}
  c.innerHTML=stLB_state.entries.map((e,i)=>renderLBEntryHTML(e,i,'stLB')).join('');
}

function stLB_import(){document.getElementById('stLBFileInput').click();}
function stLB_handleImport(e){
  const file=e.target.files[0];if(!file)return;
  const reader=new FileReader();
  reader.onload=ev=>{
    try{
      const data=JSON.parse(ev.target.result);
      const lb=data.spec==='lorebook_v3'&&data.data?data.data:data;
      stLB_state.name=lb.name||'';
      stLB_state.description=lb.description||'';
      stLB_state.scan_depth=lb.scan_depth||50;
      stLB_state.token_budget=lb.token_budget||1024;
      stLB_state.recursive_scanning=!!lb.recursive_scanning;
      const raw=lb.entries||[];
      stLB_state.entries=Array.isArray(raw)?raw.map(e=>parseLBEntry(e)):Object.values(raw).map(e=>parseLBEntry(e));
      stLB_syncUI();
      showToast(`已导入 ${stLB_state.entries.length} 个条目`,'success');
    }catch(err){showToast('导入失败: '+err.message,'error');}
  };
  reader.readAsText(file);e.target.value='';
}

function stLB_export(){
  const data={
    name:stLB_state.name||'',
    description:stLB_state.description||'',
    scan_depth:stLB_state.scan_depth,
    token_budget:stLB_state.token_budget,
    recursive_scanning:stLB_state.recursive_scanning,
    entries:{},
    extensions:{}
  };
  stLB_state.entries.forEach((e,i)=>{
    data.entries[i+1]={
      uid:i+1,
      key:e.keys||[],
      keysecondary:e.secondary_keys||[],
      comment:e.comment||e.name||'',
      content:e.content||'',
      constant:!!e.constant,
      selective:!!e.selective,
      selectiveLogic:e.selectiveLogic||0,
      order:e.insertion_order??(i+1),
      position:e.position===POSITION_AFTER_CHAR?POSITION_AFTER_CHAR_NUM:0,
      disable:!e.enabled,
      probability:e.probability??100,
      useProbability:true,
      displayIndex:i+1,
      name:e.name||'',
      case_sensitive:!!e.case_sensitive,
      enabled:e.enabled!==false,
      id:i+1,
      insertion_order:e.insertion_order??(i+1),
      priority:e.insertion_order??(i+1),
      use_regex:!!e.use_regex,
      extensions:{depth:4,weight:10,addMemo:true,displayIndex:i+1,useProbability:true,characterFilter:null,excludeRecursion:true}
    };
  });
  const json=JSON.stringify(data,null,2);
  return saveDesktopExport((stLB_state.name||'world_info')+'_world_info.json',json);
}

async function stLB_aiOptimize(index){
  const entry=stLB_state.entries[index];
  if(!entry||!entry.content?.trim()){showToast('请先输入条目内容','error');return;}
  const el=document.querySelector(`[data-lb-prefix="stLB"] [data-lb-idx="${index}"] [data-lb-action="aiOpt"]`);
  if(el){el.disabled=true;el.classList.add('loading');el.textContent='优化中...';}
  try{
    const result=await callLLM([
      {role:'system',content:'你是一位专业的 Tavo AI 角色卡编写专家，精通世界书（Lorebook）编写。\n\n'+FIELD_PROMPTS.lorebook_content.prompt},
      {role:'user',content:'请优化以下世界书条目内容（触发关键词：'+(entry.keys||[]).join(', ')+'）：\n\n'+entry.content}
    ]);
    if(result){entry.content=result;stLB_renderEntries();showToast('条目 AI 优化完成','success');}
  }catch(e){showToast('AI 优化失败: '+e.message,'error');}
}

// ===== STANDALONE REGEX =====
const stRX_state={entries:[]};

function stRX_new(){
  if(stRX_state.entries.length&&!confirm('确定新建？当前内容将被清除。'))return;
  stRX_state.entries=[];stRX_renderEntries();showToast('已新建','success');
}

function stRX_addEntry(){
  stRX_state.entries.push({name:'',findRegex:'',replaceWith:'',trimStrings:[],scope:[0],timing:0,replaceMode:1,enabled:true});
  stRX_renderEntries();
}

function stRX_removeEntry(i){stRX_state.entries.splice(i,1);stRX_renderEntries();}

function stRX_updateField(i,f,v){stRX_state.entries[i][f]=v;}

function stRX_renderEntries(){
  const c=document.getElementById('stRX_entries');
  document.getElementById('stRX_count').textContent=`(${stRX_state.entries.length} 条)`;
  if(!stRX_state.entries.length){c.innerHTML='<div class="hint" style="text-align:center;padding:20px">暂无规则，点击下方按钮添加</div>';return;}
  c.innerHTML=stRX_state.entries.map((r,i)=>renderRXEntryHTML(r,i,'stRX')).join('');
}

function stRX_import(){document.getElementById('stRXFileInput').click();}
function stRX_handleImport(e){
  const file=e.target.files[0];if(!file)return;
  const reader=new FileReader();
  reader.onload=ev=>{
    try{
      const data=JSON.parse(ev.target.result);
      let entries=[];
      if(Array.isArray(data)){entries=data;}
      else if(data.entries&&Array.isArray(data.entries)){entries=data.entries;}
      else if(data.extensions&&data.extensions.regex){entries=data.extensions.regex;}
      else if(data.data&&data.data.extensions&&data.data.extensions.regex){entries=data.data.extensions.regex;}
      stRX_state.entries=entries.map(r=>({
        name:r.scriptName||r.name||'',
        findRegex:r.findRegex||'',
        replaceWith:r.replaceString||r.replaceWith||'',
        trimStrings:r.trimStrings||[],
        scope:r.placement||r.scope||[0],
        timing:r.timing||0,
        replaceMode:r.substituteRegex?1:(r.replaceMode||1),
        enabled:!r.disabled&&r.enabled!==false
      }));
      stRX_renderEntries();
      showToast(`已导入 ${stRX_state.entries.length} 条规则`,'success');
    }catch(err){showToast('导入失败: '+err.message,'error');}
  };
  reader.readAsText(file);e.target.value='';
}

function stRX_export(){
  const data=stRX_state.entries.filter(r=>r.enabled).map((r,i)=>({
    scriptName:r.name||'规则'+(i+1),
    findRegex:r.findRegex,
    replaceString:r.replaceWith,
    trimStrings:r.trimStrings||[],
    placement:r.scope||[0],
    disabled:!r.enabled,
    markdownOnly:false,
    promptOnly:false,
    runOnEdit:true,
    substituteRegex:r.replaceMode===1,
    minDepth:null,
    maxDepth:null
  }));
  const json=JSON.stringify(data,null,2);
  return saveDesktopExport('regex_rules.json',json);
}

async function stRX_aiOptimize(index){
  const r=stRX_state.entries[index];
  if(!r){return;}
  const target=r.findRegex||r.replaceWith;
  if(!target){showToast('请先填写正则表达式','error');return;}
  const el=document.querySelector(`[data-rx-prefix="stRX"] [data-rx-idx="${index}"] [data-rx-action="aiOpt"]`);
  if(el){el.disabled=true;el.classList.add('loading');el.textContent='优化中...';}
  try{
    const desc=r.name?'规则"'+r.name+'"':'第'+(index+1)+'条规则';
    const result=await callLLM([
      {role:'system',content:'你是一位正则表达式专家。用户会给出一条正则规则，你需要优化它使其更准确、高效、健壮。\n\n请严格按照以下 JSON 格式输出，不要包含其他文字：\n{"findRegex":"优化后的正则表达式","replaceWith":"优化后的替换内容","explanation":"简短说明优化了什么"}\n\n注意：只输出 JSON。'},
      {role:'user',content:'请优化以下正则规则：\n名称：'+r.name+'\n正则：'+r.findRegex+'\n替换：'+r.replaceWith}
    ]);
    if(result){
      const opt=JSON.parse(extractJSON(result));
      if(opt.findRegex){r.findRegex=opt.findRegex;}
      if(opt.replaceWith!==undefined){r.replaceWith=opt.replaceWith;}
      stRX_renderEntries();
      showToast('正则规则优化完成'+(opt.explanation?' — '+opt.explanation:''),'success');
    }
  }catch(e){showToast('AI 优化失败: '+e.message,'error');}
  finally{
    const el2=document.querySelector(`[data-rx-prefix="stRX"] [data-rx-idx="${index}"] [data-rx-action="aiOpt"]`);
    if(el2){el2.disabled=false;el2.classList.remove('loading');el2.textContent='✨ AI优化';}
  }
}

// ===== AI / LLM INTEGRATION =====
const AI_OPTIMIZABLE = ['description','personality','scenario','system_prompt','post_history_instructions','creator_notes','mes_example'];

const FIELD_PROMPTS = {
  description: {
    label:'角色描述',
    prompt:'优化这段角色描述，使其更符合 Tavo 角色卡规范。必须达到 1200 字以上，按以下四大维度展开：\n\n【外貌身材】面部轮廓与五官细节（眼形瞳色、鼻梁、唇形）、发型发色与发质、身高（给出具体数字，如168cm）、体型描述（骨架大小、曲线轮廓）、肤色质感（瓷白/蜜色/小麦色等）、气味/体香等感官描写（若有特殊体质如体温偏高、皮肤冰凉等也要提及）\n\n【穿衣风格】日常穿搭偏好与风格定位（甜美/利落/慵懒/华丽等）、色彩倾向、标志性配饰（首饰/帽子/眼镜/包包等）、不同场合（工作/休闲/正式/居家）的着装变化、随身携带的物品\n\n【背景故事】家庭出身与成长环境、成长经历中的关键节点（转折事件）、职业轨迹与现状、社会关系网络（朋友/同事/对手等）\n\n【情感心理】当前情感状态（单身/暗恋/失恋等）、过往感情经历及其对角色的影响、内心矛盾与性格中的反差面（如外冷内热、表面坚强内心脆弱）、隐藏的恐惧或渴望\n\n通用要求：\n1. 使用 {{char}} 代替角色名，{{user}} 代替用户名\n2. 多用感官细节（视觉、嗅觉、触觉、听觉）\n3. 用换行分段，每段聚焦一个维度，段落间可空行\n4. 在已有设定基础上合理扩展细节，不改变核心设定\n5. 描写风格：像小说人物小传，而非刻板的属性罗列\n\n直接输出优化后的文本，不加任何解释或标注。'
  },
  personality: {
    label:'性格特点',
    prompt:'优化这段性格描述，使其更符合 Tavo 角色卡规范：\n1. 用精炼的关键词或短句描述核心性格特征\n2. 突出矛盾面（如外冷内热）使角色更立体\n3. 保持原文意图不变\n4. 控制在1-3句话以内\n直接输出优化后的文本，不加任何解释。'
  },
  scenario: {
    label:'情景设定',
    prompt:'优化这段情景设定，使其更符合 Tavo 角色卡规范：\n1. 清晰描述环境、氛围和关键细节\n2. 使用感官描写（光影、声音、温度、气味等）增强沉浸感\n3. 突出场景中的关键道具或象征物\n4. 适当使用 {{char}} 和 {{user}} 宏\n5. 保持原文设定不变，只优化表达\n直接输出优化后的文本，不加任何解释。'
  },
  first_mes: {
    label:'第一条消息',
    prompt:'优化这条开场消息，使其更符合 Tavo 角色卡规范：\n1. 用 （动作）或 *动作* 格式描写角色的行为和表情\n2. 对话内容体现角色独特性格\n3. 建立场景氛围，暗示故事背景\n4. 适当留白，给用户回应空间\n5. 使用 {{char}} 和 {{user}} 宏\n6. 保持原文意图和核心内容不变\n直接输出优化后的文本，不加任何解释。'
  },
  mes_example: {
    label:'对话示例',
    prompt:'优化这段对话示例，使其更符合 Tavo 角色卡规范：\n1. 使用 <START> 分隔不同的对话段\n2. 用 {{char}}： 表示角色说话，{{user}}： 表示用户说话\n3. 每段对话包含丰富的动作描写和情感表达\n4. 保持原文角色性格和互动风格\n5. 可以适当扩写对话细节和描写\n直接输出优化后的文本（保持 <START> 和 {{char}}：/{{user}}：格式），不加任何解释。'
  },
  system_prompt: {
    label:'系统提示词',
    prompt:'优化这段系统提示词，使其更符合 Tavo 角色卡规范：\n1. 像是在悄悄告诉角色"如何做一个人"，而不是列规则清单\n2. 强调角色的情绪鲜明、说话自然、有生活气息\n3. 明确角色不应像 AI，不解释自己是模型\n4. 语气简短有力，每条指令一句话\n5. 保持原文核心指令不变\n直接输出优化后的文本，不加任何解释。'
  },
  post_history_instructions: {
    label:'后历史指令',
    prompt:'优化这段后历史指令，使其更符合 Tavo 角色卡规范：\n1. 提醒角色保持关系的一致性和连续性\n2. 强调暧昧、信任、亲密是累积的，不会突然重置\n3. 指令简洁明确，1-3句话即可\n4. 保持原文意图不变\n直接输出优化后的文本，不加任何解释。'
  },
  creator_notes: {
    label:'备注',
    prompt:'优化这段创作者备注，使其更专业和实用：\n1. 写得像创作者的便条，不是规则手册\n2. 包含角色最佳体验方式、推荐模型、注意事项\n3. 语气友好，简洁实用\n4. 保持原文意图不变\n直接输出优化后的文本，不加任何解释。'
  },
  lorebook_content: {
    label:'世界书条目',
    prompt:'优化这条世界书条目内容，使其更符合 Tavo 世界书规范：\n1. 用陈述句写下不容置疑的客观事实，像百科全书或档案\n2. 覆盖所有相关细节和规则\n3. 适当使用 {{char}} 和 {{user}} 宏\n4. 保持原文设定不变，只优化表达\n5. 条目内容应当是AI需要记住并运用的客观信息\n6. 将条目内容扩写到 800 字以上\n7. 补充历史背景：该设定的起源和演变过程、关键转折事件\n8. 补充案例场景：具体的典型场景描述、相关人物互动、生动细节\n9. 补充量化数据：具体数字、规模、对比参照（如面积、人口、持续时间等）\n直接输出优化后的文本，不加任何解释。'
  }
};

const BUILTIN_MODEL_CONTEXT_WINDOWS = Object.freeze([
  { pattern: /^gpt-4\.1(?:-|$)/i, tokens: 1048576, label: '内置模型表' },
  { pattern: /^gpt-4o(?:-|$)/i, tokens: 128000, label: '内置模型表' },
  { pattern: /^gpt-4o-mini(?:-|$)/i, tokens: 128000, label: '内置模型表' },
  { pattern: /^claude-3(?:\.5|\.7)?-(?:sonnet|opus|haiku)/i, tokens: 200000, label: '内置模型表' },
  { pattern: /^gemini-1\.5-pro/i, tokens: 2000000, label: '内置模型表' },
  { pattern: /^gemini-2\.5-(?:pro|flash)/i, tokens: 1000000, label: '内置模型表' },
  { pattern: /^deepseek-(?:chat|reasoner)$/i, tokens: 128000, label: '内置模型表' }
]);

function llmContextDetectionKey(config){
  const cfg = config || {};
  return [cfg.provider || '', cfg.url || '', cfg.model || '', cfg.grok?.model || ''].join('|');
}

function normalizeContextTokens(value){
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const normalized = Math.floor(number);
  return normalized >= 16000 && normalized <= 4000000 ? normalized : null;
}

function getDefaultLLMConfig(){
  return {
    provider:'openai_compat',
    url:'',
    apiKey:'',
    model:'',
    contextWindow:{
      mode:'auto',
      manualTokens:null,
      detectedTokens:null,
      detectionSource:'unknown',
      detectedModel:null,
      detectedAt:null,
      detectionKey:null
    },
    grok:{
      enabled:false,
      executablePath:'',
      model:'grok-4.5',
      reasoningEffort:'',
      browserLoginEnabled:true,
      deviceLoginEnabled:true,
      disableWebSearch:true,
      disableSubagents:true,
      disableMemory:true
    }
  };
}

// A local session shadows the selected provider but never overwrites its saved config.
function getLLMConfig(){
  return window.localQwen?.config() || getPrimaryLLMConfig();
}

function getPrimaryLLMConfig(){
  try{
    const raw=JSON.parse(localStorage.getItem('tavo-llm-config')||'{}');
    const def=getDefaultLLMConfig();
    const config = {
      ...def,
      ...raw,
      grok:{...def.grok,...(raw.grok||{})},
      contextWindow:{...def.contextWindow,...(raw.contextWindow||{})}
    };
    if (config.contextWindow.detectionKey && config.contextWindow.detectionKey !== llmContextDetectionKey(config)) {
      config.contextWindow = {
        ...config.contextWindow,
        detectedTokens:null,
        detectionSource:'unknown',
        detectedModel:null,
        detectedAt:null,
        detectionKey:null
      };
    }
    return config;
  }catch{
    return getDefaultLLMConfig();
  }
}

function isGrokProvider(cfg){
  return !!(cfg && (cfg.provider==='grok_cli' || (cfg.grok&&cfg.grok.enabled&&cfg.provider==='grok_cli')));
}

function hasGrokBridge(){
  return !!(window.tavoGrok && typeof window.tavoGrok.prompt==='function');
}

function readAISettingsFromForm(){
  const providerEl=document.getElementById('llmProvider');
  const provider=providerEl?providerEl.value:'openai_compat';
  const prev=getPrimaryLLMConfig();
  const contextMode = document.getElementById('llmContextWindowMode')?.value === 'manual' ? 'manual' : 'auto';
  const manualTokens = normalizeContextTokens(document.getElementById('llmContextWindowTokens')?.value);
  const next = {
    provider,
    url:document.getElementById('llmUrl')?.value.trim()||'',
    apiKey:document.getElementById('llmApiKey')?.value.trim()||'',
    model:document.getElementById('llmModel')?.value.trim()||'',
    contextWindow:{
      ...prev.contextWindow,
      mode:contextMode,
      manualTokens:contextMode === 'manual' ? manualTokens : null
    },
    grok:{
      ...prev.grok,
      enabled:provider==='grok_cli',
      executablePath:document.getElementById('grokCliPath')?.value.trim()||'',
      model:document.getElementById('grokModel')?.value.trim()||'grok-4.5',
      reasoningEffort:document.getElementById('grokReasoning')?.value.trim()||''
    }
  };
  const previousKey = llmContextDetectionKey(prev);
  const nextKey = llmContextDetectionKey(next);
  if (previousKey !== nextKey) {
    next.contextWindow.detectedTokens = null;
    next.contextWindow.detectionSource = 'unknown';
    next.contextWindow.detectedModel = null;
    next.contextWindow.detectedAt = null;
    next.contextWindow.detectionKey = null;
  }
  return next;
}

function saveAISettings(){
  if (window.localQwen?.config()) return { ok:false };
  const cfg=readAISettingsFromForm();
  try {
    localStorage.setItem('tavo-llm-config',JSON.stringify(cfg));
  } catch (error) {
    showToast('AI 设置保存失败: ' + (error.message || '本地存储不可用'),'error');
    return { ok:false, error };
  }
  // Sync Grok main-process config (no tokens)
  if(hasGrokBridge()){
    window.tavoGrok.updateConfig({
      provider:cfg.provider,
      enabled:cfg.provider==='grok_cli',
      executablePath:cfg.grok.executablePath,
      model:cfg.grok.model||'grok-4.5',
      reasoningEffort:cfg.grok.reasoningEffort||'',
      disableWebSearch:cfg.grok.disableWebSearch!==false,
      disableSubagents:cfg.grok.disableSubagents!==false,
      disableMemory:cfg.grok.disableMemory!==false
    }).catch(()=>{});
  }
  if (cfg.contextWindow.mode === 'manual' && !cfg.contextWindow.manualTokens) {
    showToast('其他设置已保存。手工窗口未生效，请填写 16,000 至 4,000,000 Token 或改为自动识别。', 'warning');
  } else {
    showToast('AI 设置已保存','success');
  }
  updateGrokSettingsUI();
  updateContextWindowModeUI();
  return { ok:true, config:cfg };
}

function openAISettings(){
  const cfg=getPrimaryLLMConfig();
  const providerEl=document.getElementById('llmProvider');
  if(providerEl) providerEl.value=cfg.provider||'openai_compat';
  document.getElementById('llmUrl').value=cfg.url||'';
  document.getElementById('llmApiKey').value=cfg.apiKey||'';
  document.getElementById('llmModel').value=cfg.model||'';
  const contextModeEl=document.getElementById('llmContextWindowMode');
  const contextTokensEl=document.getElementById('llmContextWindowTokens');
  if(contextModeEl) contextModeEl.value=cfg.contextWindow?.mode==='manual'?'manual':'auto';
  if(contextTokensEl) contextTokensEl.value=cfg.contextWindow?.manualTokens||'';
  const pathEl=document.getElementById('grokCliPath');
  if(pathEl) pathEl.value=cfg.grok?.executablePath||'';
  const modelEl=document.getElementById('grokModel');
  if(modelEl) modelEl.value=cfg.grok?.model||'grok-4.5';
  const reasonEl=document.getElementById('grokReasoning');
  if(reasonEl) reasonEl.value=cfg.grok?.reasoningEffort||'';
  document.getElementById('aiSettingsModal').classList.add('open');
  updateProviderPanels();
  updateGrokSettingsUI();
  updateContextWindowModeUI();
  renderContextWindowDetection(cfg);
  if(hasGrokBridge() && cfg.provider==='grok_cli' && !window.localQwen?.config()){
    window.tavoGrok.detect(false).then(refreshGrokStatusView).catch(()=>refreshGrokStatusView());
  }
}

function readContextWindowField(config){
  const cfg = config || getLLMConfig();
  if (cfg.contextWindow?.mode === 'manual') return normalizeContextTokens(cfg.contextWindow.manualTokens);
  return normalizeContextTokens(cfg.contextWindow?.detectedTokens);
}

function extractContextWindowFromMetadata(payload){
  if (!payload || typeof payload !== 'object') return null;
  const candidates = [
    payload.context_length,
    payload.context_window,
    payload.max_context_length,
    payload.max_model_len,
    payload.input_token_limit,
    payload.data?.context_length,
    payload.data?.context_window,
    payload.data?.max_context_length,
    payload.model?.context_length,
    payload.model?.context_window
  ];
  for (const candidate of candidates) {
    const value = normalizeContextTokens(candidate);
    if (value) return value;
  }
  return null;
}

function lookupBuiltinModelContext(model){
  const name = String(model || '').trim();
  if (!name) return null;
  const match = BUILTIN_MODEL_CONTEXT_WINDOWS.find(item => item.pattern.test(name));
  return match ? { tokens:match.tokens, source:match.label } : null;
}

function buildModelMetadataUrl(base, model){
  const raw = String(base || '').trim().replace(/\/+$/,'');
  if (!raw || !model) return '';
  const root = raw.replace(/\/chat\/completions$/i,'').replace(/\/models\/[^/]+$/i,'');
  const normalizedRoot = root.endsWith('/v1') ? root : root + '/v1';
  return normalizedRoot + '/models/' + encodeURIComponent(model);
}

function renderContextWindowDetection(config){
  const cfg = config || getLLMConfig();
  const value = readContextWindowField(cfg);
  const detectedEl=document.getElementById('llmContextWindowDetected');
  const sourceEl=document.getElementById('llmContextWindowSource');
  if(detectedEl) detectedEl.textContent=value ? (value.toLocaleString() + ' Token') : '未识别';
  const manual = cfg.contextWindow?.mode === 'manual';
  const source = manual ? '手工确认' : cfg.contextWindow?.detectionSource;
  if(sourceEl) sourceEl.textContent=value && source ? '识别来源：' + source : '暂无识别来源';
  const hint = document.getElementById('modelWindowHint');
  if(hint) hint.textContent = (manual ? '手工' : '自动') + (value ? ' · ' + value.toLocaleString() + ' Token' : '');
}

function updateContextWindowModeUI(){
  const mode=document.getElementById('llmContextWindowMode')?.value||'auto';
  const input=document.getElementById('llmContextWindowTokens');
  const button=document.querySelector('[data-action="detectModelContextWindow"]');
  if(input) input.disabled=mode!=='manual';
  if(button) button.disabled=mode==='manual';
  renderContextWindowDetection(getPrimaryLLMConfig());
}

async function detectModelContextWindow(){
  const cfg = readAISettingsFromForm();
  if (window.localQwen?.config()) return;
  const current = getPrimaryLLMConfig();
  if (cfg.contextWindow.mode === 'manual') {
    cfg.contextWindow.detectionSource = '手工确认';
    cfg.contextWindow.detectedTokens = cfg.contextWindow.manualTokens;
    cfg.contextWindow.detectedModel = cfg.model || cfg.grok?.model || null;
    cfg.contextWindow.detectedAt = Date.now();
    cfg.contextWindow.detectionKey = llmContextDetectionKey(cfg);
    try { localStorage.setItem('tavo-llm-config', JSON.stringify(cfg)); } catch {}
    renderContextWindowDetection(cfg);
    showToast(cfg.contextWindow.manualTokens ? '已使用手工上下文值' : '手工上下文值无效','warning');
    return cfg.contextWindow.manualTokens;
  }

  const model = cfg.provider === 'grok_cli' ? cfg.grok?.model : cfg.model;
  let result = null;
  if (cfg.provider === 'openai_compat' && cfg.url && model) {
    try {
      const response = await fetch(buildModelMetadataUrl(cfg.url, model), {
        method:'GET',
        headers: cfg.apiKey ? { Authorization:'Bearer ' + cfg.apiKey } : {}
      });
      if (response.ok) {
        result = extractContextWindowFromMetadata(await response.json());
      }
    } catch (_) {
      // Provider 元数据是尽力探测，失败时继续使用保守内置映射。
    }
  }
  if (result) {
    cfg.contextWindow.detectedTokens = result;
    cfg.contextWindow.detectionSource = 'Provider 元数据';
  } else {
    const builtin = lookupBuiltinModelContext(model);
    cfg.contextWindow.detectedTokens = builtin?.tokens || null;
    cfg.contextWindow.detectionSource = builtin?.source || 'unknown';
  }
  cfg.contextWindow.detectedModel = model || null;
  cfg.contextWindow.detectedAt = cfg.contextWindow.detectedTokens ? Date.now() : null;
  cfg.contextWindow.detectionKey = cfg.contextWindow.detectedTokens ? llmContextDetectionKey(cfg) : null;
  try {
    localStorage.setItem('tavo-llm-config', JSON.stringify({ ...current, ...cfg, contextWindow:cfg.contextWindow }));
  } catch (_) {}
  renderContextWindowDetection(cfg);
  if (cfg.contextWindow.detectedTokens) {
    showToast('已识别模型最大上下文：' + cfg.contextWindow.detectedTokens.toLocaleString() + ' Token','success');
  } else {
    showToast('未识别模型最大上下文，请手工填写或在小说上下文配置中选择预设','warning');
  }
  return cfg.contextWindow.detectedTokens;
}
function closeAISettings(){document.getElementById('aiSettingsModal').classList.remove('open');}

function updateProviderPanels(){
  const provider=document.getElementById('llmProvider')?.value||'openai_compat';
  const openaiPanel=document.getElementById('openaiCompatPanel');
  const grokPanel=document.getElementById('grokCliPanel');
  if(openaiPanel) openaiPanel.classList.toggle('hidden',provider!=='openai_compat');
  if(grokPanel) grokPanel.classList.toggle('hidden',provider!=='grok_cli');
}

function grokStatusLabel(status){
  if(!status) return '未知';
  const cli=status.cli||{};
  const auth=status.auth||{};
  const acp=status.acp||{};
  if(cli.state==='not_installed') return '未安装';
  if(cli.state==='unsupported') return '版本不兼容';
  if(cli.state==='error') return '连接异常';
  if(cli.state==='checking') return '检测中…';
  if(auth.state==='logging_in') return '正在登录';
  if(auth.state==='logged_out'||auth.state==='unknown'){
    if(acp.state==='ready') return '已连接';
    return '已安装，未登录';
  }
  if(auth.state==='authenticated'){
    if(acp.state==='connecting'||acp.state==='starting'||acp.state==='initializing'||acp.state==='authenticating') return '正在连接';
    if(acp.state==='ready') return '已连接';
    if(acp.state==='failed') return '连接异常';
    return '已登录，未连接';
  }
  if(acp.state==='failed') return '连接异常';
  return '已安装，未登录';
}

function refreshGrokStatusView(status){
  const el=document.getElementById('grokStatusText');
  const detail=document.getElementById('grokStatusDetail');
  if(!hasGrokBridge()){
    if(el) el.textContent='Grok 桌面组件未连接，请重新启动应用';
    return;
  }
  const apply=(st)=>{
    if(el) el.textContent=grokStatusLabel(st);
    if(detail){
      const parts=[];
      if(st.cli?.version) parts.push('CLI: '+st.cli.version);
      if(st.cli?.executablePath) parts.push('路径: '+st.cli.executablePath);
      if(st.model) parts.push('模型: '+st.model);
      if(st.acp?.state) parts.push('ACP: '+st.acp.state);
      detail.textContent=parts.join(' · ');
    }
    const installBox=document.getElementById('grokInstallHints');
    if(installBox){
      installBox.classList.toggle('hidden', st.cli?.state!=='not_installed' && st.cli?.state!=='error');
    }
  };
  if(status){apply(status);return;}
  window.tavoGrok.getStatus().then(apply).catch(()=>{if(el) el.textContent='状态读取失败';});
}

function updateGrokSettingsUI(){
  refreshGrokStatusView();
}

async function grokDetectCli(){
  if(!hasGrokBridge()){showToast('Grok 桌面组件未连接，请重新启动应用','error');return;}
  try{
    saveAISettings();
    const st=await window.tavoGrok.detect(true);
    refreshGrokStatusView(await window.tavoGrok.getStatus());
    if(st.state==='installed') showToast('已检测到 Grok CLI: '+(st.version||''),'success');
    else if(st.state==='not_installed') showToast('未检测到 Grok CLI','error');
    else showToast('检测结果: '+st.state,'error');
  }catch(e){showToast(e.message||'检测失败','error');}
}

async function grokLoginBrowser(){
  if(!hasGrokBridge()){showToast('Grok 桌面组件未连接，请重新启动应用','error');return;}
  try{
    saveAISettings();
    showToast('正在打开 Grok 浏览器登录…','success');
    await window.tavoGrok.loginBrowser();
    refreshGrokStatusView(await window.tavoGrok.getStatus());
    showToast('Grok 登录成功','success');
  }catch(e){showToast(e.message||'登录失败','error');refreshGrokStatusView();}
}

async function grokLoginDevice(){
  if(!hasGrokBridge()){showToast('Grok 桌面组件未连接，请重新启动应用','error');return;}
  const logEl=document.getElementById('grokLoginLog');
  if(logEl){logEl.classList.remove('hidden');logEl.textContent='';}
  const unsub=window.tavoGrok.onLoginOutput?.((payload)=>{
    if(logEl && payload?.line){
      logEl.textContent=(logEl.textContent+payload.line+'\n').slice(-4000);
      logEl.scrollTop=logEl.scrollHeight;
    }
  });
  try{
    saveAISettings();
    showToast('正在启动设备码登录…','success');
    await window.tavoGrok.loginDevice();
    showToast('Grok 设备码登录成功','success');
  }catch(e){showToast(e.message||'登录失败','error');}
  finally{
    if(typeof unsub==='function') unsub();
    refreshGrokStatusView();
  }
}

async function grokCancelLogin(){
  if(!hasGrokBridge()) return;
  try{await window.tavoGrok.cancelLogin();showToast('已取消登录','success');}
  catch(e){showToast(e.message||'取消失败','error');}
  refreshGrokStatusView();
}

async function grokLogout(){
  if(!hasGrokBridge()) return;
  try{
    await window.tavoGrok.logout();
    showToast('已退出 Grok 登录（小说数据未删除）','success');
  }catch(e){showToast(e.message||'退出失败','error');}
  refreshGrokStatusView();
}

async function grokTestConnection(){
  if(!hasGrokBridge()){showToast('Grok 桌面组件未连接，请重新启动应用','error');return;}
  try{
    saveAISettings();
    showToast('正在测试 Grok 连接…','success');
    const r=await window.tavoGrok.testConnection();
    showToast(`连接成功 · 首字节 ${r.firstByteMs??'-'}ms · 总 ${r.totalMs}ms · ${r.sample||''}`,'success');
    refreshGrokStatusView();
  }catch(e){showToast(e.message||'测试失败','error');refreshGrokStatusView();}
}

async function grokShowDiagnostics(){
  if(!hasGrokBridge()){showToast('Grok 桌面组件未连接，请重新启动应用','error');return;}
  try{
    const d=await window.tavoGrok.getDiagnostics();
    const logEl=document.getElementById('grokLoginLog');
    if(logEl){
      logEl.classList.remove('hidden');
      logEl.textContent=JSON.stringify(d,null,2);
    }
  }catch(e){showToast(e.message||'诊断失败','error');}
}

function copyGrokInstallCmd(kind){
  const map={
    windows:'irm https://x.ai/cli/install.ps1 | iex',
    unix:'curl -fsSL https://x.ai/cli/install.sh | bash',
    npm:'npm install -g @xai-official/grok'
  };
  const text=map[kind]||map.windows;
  navigator.clipboard?.writeText(text).then(()=>showToast('安装命令已复制','success')).catch(()=>showToast(text,'success'));
}

function buildApiUrl(base){
  let u=base.trim().replace(/\/+$/,'');
  if(u.includes('/chat/completions')) return u;
  if(u.endsWith('/v1')) return u+'/chat/completions';
  return u+'/v1/chat/completions';
}

// Used by the settings probe and both request transports. Missing settings are
// not an empty completion, and reopening an existing dialog must not erase edits.
function llmConfigProblem(cfg) {
  const missing = [!cfg?.url && 'API 地址', !cfg?.apiKey && 'API Key', !cfg?.model && '模型名称'].filter(Boolean);
  return missing.length ? '请在 AI 设置中补全' + missing.join('、') + '，或启用本机模型' : '';
}
function requireRemoteModel(cfg) {
  const issue = llmConfigProblem(cfg);
  if (!issue) return;
  if (!document.getElementById('aiSettingsModal')?.classList.contains('open')) openAISettings();
  throw new Error(issue);
}
window.requireRemoteModel = requireRemoteModel;

async function testAIConnection(){
  if (window.localQwen?.config()) return window.localQwen.trial();
  if (!saveAISettings()?.ok) return;
  const cfg=getLLMConfig();
  if(cfg.provider==='grok_cli'){
    return grokTestConnection();
  }
  const issue = llmConfigProblem(cfg);
  if (issue) { showToast(issue, 'error'); return; }
  try{
    const r=await fetch(buildApiUrl(cfg.url),{
      method:'POST',
      headers:{'Content-Type':'application/json','Authorization':'Bearer '+cfg.apiKey},
      body:JSON.stringify({model:cfg.model,messages:[{role:'user',content:'你好，请回复"连接成功"'}],max_tokens:20})
    });
    if(r.ok){
      const d=await r.json();
      showToast('连接成功！'+((d.choices&&d.choices[0]&&d.choices[0].message&&d.choices[0].message.content)||''),'success');
    }else{
      const t=await r.text();showToast('连接失败: '+r.status+' '+t.substring(0,100),'error');
    }
  }catch(e){showToast('连接失败: '+e.message,'error');}
}

let _grokActiveRequestId=null;

async function callGrokLLM(messages,maxTokens,onChunk,options={}){
  if(!hasGrokBridge()){
    showToast('Grok 桌面组件未连接，请重新启动应用','error');
    openAISettings();
    return null;
  }
  const requestId='req_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
  _grokActiveRequestId=requestId;
  let full='';
  const unsub=window.tavoGrok.onStream?.((ev)=>{
    if(!ev||ev.requestId!==requestId) return;
    if(ev.type==='text_delta'&&ev.text){
      full+=ev.text;
      onChunk?.(ev.text, full);
    }
  });
  try{
    const result=await window.tavoGrok.prompt({
      requestId,
      agentThreadId:'tavo-main',
      projectId:'tavo-maker',
      messages:messages||[],
      maxTokens
    });
    const text=result?.text||full||'';
    if(text&&onChunk&&text!==full) onChunk(text.slice(full.length), text);
    return text||null;
  }catch(e){
    if(e.code==='PROMPT_CANCELLED') return full||null;
    throw new Error(e.message||'Grok 生成失败');
  }finally{
    if(typeof unsub==='function') unsub();
    if(_grokActiveRequestId===requestId) _grokActiveRequestId=null;
  }
}

async function cancelGrokGeneration(){
  if(!hasGrokBridge()||!_grokActiveRequestId) return;
  try{await window.tavoGrok.cancel(_grokActiveRequestId);}catch{/* ignore */}
}

async function callLLM(messages,maxTokens,options={}){
  const cfg=getLLMConfig();
  if(cfg.provider==='qwen_local'){
    return window.localQwen.generate(messages,maxTokens,options);
  }
  if(cfg.provider==='grok_cli'){
    return callGrokLLM(messages,maxTokens,null,options);
  }
  requireRemoteModel(cfg);
  const requestBody={
    model:cfg.model,
    messages,
    temperature:options.temperature ?? 0.7,
    max_tokens:maxTokens||3000
  };
  if(options.responseFormat) requestBody.response_format=options.responseFormat;
  const r=await fetch(buildApiUrl(cfg.url),{
    method:'POST',
    headers:{'Content-Type':'application/json','Authorization':'Bearer '+cfg.apiKey},
    body:JSON.stringify(requestBody)
  });
  if(!r.ok){const t=await r.text();throw new Error('API 请求失败 ('+r.status+'): '+t.substring(0,200));}
  const d=await r.json();
  options.onResponseMeta?.({finishReason:d.choices?.[0]?.finish_reason,usage:d.usage});
  return d.choices[0].message.content;
}

// Expose for novelist module and optional streaming
window.getLLMConfig=getLLMConfig;
window.getDefaultLLMConfig=getDefaultLLMConfig;
window.buildApiUrl=buildApiUrl;
window.callLLM=callLLM;
window.callGrokLLM=callGrokLLM;
window.cancelGrokGeneration=cancelGrokGeneration;
window.openAISettings=openAISettings;
window.closeAISettings=closeAISettings;
window.saveAISettings=saveAISettings;
window.testAIConnection=testAIConnection;
window.detectModelContextWindow=detectModelContextWindow;
window.updateContextWindowModeUI=updateContextWindowModeUI;
window.updateProviderPanels=updateProviderPanels;
window.grokDetectCli=grokDetectCli;
window.grokLoginBrowser=grokLoginBrowser;
window.grokLoginDevice=grokLoginDevice;
window.grokCancelLogin=grokCancelLogin;
window.grokLogout=grokLogout;
window.grokTestConnection=grokTestConnection;
window.grokShowDiagnostics=grokShowDiagnostics;
window.copyGrokInstallCmd=copyGrokInstallCmd;

function injectAIButtons(){
  AI_OPTIMIZABLE.forEach(field=>{
    const ta=document.querySelector('[data-field="'+field+'"]');
    if(!ta)return;
    const card=ta.closest('.card');
    if(!card)return;
    const title=card.querySelector('.card-title');
    if(!title||title.querySelector('.ai-btn'))return;
    const btn=document.createElement('button');
    btn.className='ai-btn';
    btn.dataset.aiField=field;
    btn.innerHTML='✨ AI优化';
    btn.onclick=()=>aiOptimize(field);
    title.appendChild(btn);
  });
}

async function aiOptimize(field){
  const info=FIELD_PROMPTS[field];
  if(!info)return;
  let text=state.data[field]||'';
  if(field==='mes_example'){if(state.ui.exampleMode==='visual')updateExampleFromVisual();text=state.data.mes_example||'';}
  if(!text.trim()){showToast('请先输入内容再进行 AI 优化','error');return;}
  const btn=document.querySelector('[data-ai-field="'+field+'"]');
  if(btn){btn.disabled=true;btn.classList.add('loading');btn.textContent='优化中...';}
  try{
    const result=await callLLM([
      {role:'system',content:'你是一位专业的 Tavo AI 角色卡编写专家，精通 Character Card V3 规范。\n\n当前角色名称：'+(state.data.name||'角色')+'\n\n'+info.prompt},
      {role:'user',content:'请优化以下'+info.label+'内容：\n\n'+text}
    ]);
    if(result){
      state.data[field]=result;
      const el=document.querySelector('[data-field="'+field+'"]');
      if(el)el.value=result;
      if(field==='mes_example'){
        const rawEl=document.querySelector('[data-field="mes_example_raw"]');
        if(rawEl)rawEl.value=result;
        rawToVisual();
      }
      updatePreview();saveDraft();
      showToast(info.label+' AI 优化完成','success');
    }
  }catch(e){showToast('AI 优化失败: '+e.message,'error');}
  finally{if(btn){btn.disabled=false;btn.classList.remove('loading');btn.textContent='✨ AI优化';}}
}

async function aiOptimizeLBContent(index){
  const entry=state.data.character_book&&state.data.character_book.entries[index];
  if(!entry||!entry.content||!entry.content.trim()){showToast('请先输入条目内容','error');return;}
  const el=document.querySelector(`[data-lb-prefix="card"] [data-lb-idx="${index}"] [data-lb-action="aiOpt"]`);
  if(el){el.disabled=true;el.classList.add('loading');el.textContent='优化中...';}
  try{
    const result=await callLLM([
      {role:'system',content:'你是一位专业的 Tavo AI 角色卡编写专家，精通世界书（Lorebook）编写。\n\n当前角色名称：'+(state.data.name||'角色')+'\n\n'+FIELD_PROMPTS.lorebook_content.prompt},
      {role:'user',content:'请优化以下世界书条目内容（触发关键词：'+(entry.keys||[]).join(', ')+'）：\n\n'+entry.content}
    ]);
    if(result){
      entry.content=result;
      renderLorebookEntries();
      updatePreview();saveDraft();
      showToast('世界书条目 AI 优化完成','success');
    }
  }catch(e){showToast('AI 优化失败: '+e.message,'error');}
}

// --- AI One-Click Generate ---
const GEN_MODES = {
  card: { title:'🤖 AI 一键生成角色卡', label:'角色简介', placeholder:'用一段话描述你想要的角色。\n例：一个腹黑傲娇的猫娘女仆，表面冷淡内心温柔，在豪门家庭中服务。' },
  lorebook: { title:'🤖 AI 一键生成世界书条目', label:'世界观描述', placeholder:'描述你的世界观和需要覆盖的知识点。\n例：一个没有金属的奇幻世界，所有工具由水晶制造，有三大学派彼此竞争...' },
  regex: { title:'🤖 AI 一键生成正则规则', label:'文本处理需求', placeholder:'描述你想要自动处理的文本变换。\n例：去掉角色消息中的[系统提示]前缀，统一对话格式为中文标点...' },
  txtToCard: { title:'🤖 从文本生成角色卡', label:'文本内容', placeholder:'已导入文本内容，AI 将根据内容生成完整角色卡。' }
};

let _aiGenMode = 'generate';
let _aiGenInFlight = false;
function openAIGenerate(mode){
  _aiGenMode = mode || 'generate';

  // 隐藏上一轮的原始回复，避免残留诊断信息
  const raw = document.getElementById('aiGenRaw');
  if(raw) raw.style.display = 'none';

  if(_aiGenMode==='optimize'){
    document.getElementById('aiGenTitle').textContent = '✨ AI 一键优化角色卡';
    document.getElementById('aiGenInputArea').classList.add('hidden');
    document.getElementById('aiGenOptimizeHint').classList.remove('hidden');
  } else {
    const modeCfg = _aiGenMode==='txtToCard'
      ? GEN_MODES.txtToCard
      : (GEN_MODES[currentTab] || GEN_MODES.card);
    document.getElementById('aiGenTitle').textContent = modeCfg.title;
    document.getElementById('aiGenLabel').textContent = modeCfg.label;
    document.getElementById('aiGenDesc').placeholder = modeCfg.placeholder;
    document.getElementById('aiGenInputArea').classList.remove('hidden');
    document.getElementById('aiGenOptimizeHint').classList.add('hidden');
  }
  document.getElementById('aiGenProgress').classList.add('hidden');
  document.getElementById('aiGenerateModal').classList.add('open');
}
function closeAIGenerate(){
  stopProgress();
  _aiGenInFlight=false;
  const startBtn=document.getElementById('aiGenStartBtn');
  if(startBtn) startBtn.disabled=false;
  document.getElementById('aiGenerateModal').classList.remove('open');
}

// --- Progress Bar ---
let _progressTimer = null;
function startProgress(statusText){
  const prog = document.getElementById('aiGenProgress');
  const bar = document.getElementById('aiGenBar');
  const pctEl = document.getElementById('aiGenPct');
  const statusEl = document.getElementById('aiGenStatus');
  prog.classList.remove('hidden');
  bar.style.width = '0%';
  pctEl.textContent = '0%';
  statusEl.textContent = statusText || '正在生成...';
  let pct = 0;
  clearInterval(_progressTimer);
  _progressTimer = setInterval(()=>{
    pct += (90 - pct) * 0.03;
    if(pct > 95) pct = 95;
    bar.style.width = pct.toFixed(1) + '%';
    pctEl.textContent = Math.floor(pct) + '%';
  }, 300);
}
function stopProgress(){
  clearInterval(_progressTimer);
  const bar = document.getElementById('aiGenBar');
  const pctEl = document.getElementById('aiGenPct');
  if(bar) bar.style.width = '100%';
  if(pctEl) pctEl.textContent = '100%';
}

// #9 - Robust JSON extractor (enhanced)
function extractJSON(text){
  let s = text.trim();

  s = s.replace(/<think[\s\S]*?<\/think\s*>/gi, '');
  s = s.replace(/<thought[\s\S]*?<\/thought\s*>/gi, '');
  s = s.replace(/<reasoning[\s\S]*?<\/reasoning\s*>/gi, '');
  s = s.trim();

  const m = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if(m) s = m[1].trim();

  let start = -1;
  for(let i = 0; i < s.length; i++){
    if(s[i] === '[' || s[i] === '{'){ start = i; break; }
  }
  if(start < 0){
    throw new Error('AI 未返回 JSON 数据。原始回复前200字：\n' + text.substring(0, 200));
  }

  let depth = 0, inStr = false;
  for(let i = start; i < s.length; i++){
    const c = s[i];
    if(c === '\\' && inStr){ i++; continue; }
    if(c === '"'){ inStr = !inStr; continue; }
    if(inStr) continue;
    if(c === '[' || c === '{') depth++;
    if(c === ']' || c === '}'){ depth--; if(depth === 0) return s.substring(start, i + 1); }
  }

  throw new Error('JSON 截断不完整。原始回复前200字：\n' + text.substring(0, 200));
}

function showRawResponse(text){
  let el = document.getElementById('aiGenRaw');
  if(!el){
    el = document.createElement('div');
    el.id = 'aiGenRaw';
    el.className = 'gen-raw';
    const prog = document.getElementById('aiGenProgress');
    prog.parentNode.insertBefore(el, prog.nextSibling);
  }
  el.style.display = 'block';
  el.textContent = 'AI 原始回复（前500字）：\n' + text.substring(0, 500);
}

async function aiGenerateAll(){
  const status=document.getElementById('aiGenStatus');

  // 单飞守卫：防止自动触发或重复点击导致并发 LLM 请求与状态竞争
  if(_aiGenInFlight){showToast('生成进行中，请稍候','warning');return;}
  _aiGenInFlight=true;
  const startBtn=document.getElementById('aiGenStartBtn');
  if(startBtn) startBtn.disabled=true;

  try{
    if(_aiGenMode==='optimize') return await aiOptimizeAllFields(status);

    const desc=document.getElementById('aiGenDesc').value.trim();
    if(!desc){showToast('请输入内容','error');return;}

    if(_aiGenMode==='txtToCard') return await aiGenerateTxtToCard(desc,status);

    if(currentTab==='lorebook') return await aiGenStandaloneLB(desc,status);
    if(currentTab==='regex') return await aiGenStandaloneRX(desc,status);

  startProgress('正在生成角色卡，请稍候...');
  let rawResult='';
  try{
    rawResult=await callLLM([
      {role:'system',content:CARD_GENERATION_SYSTEM_PROMPT},
      {role:'user',content:'请根据以下简介生成完整的 Tavo 角色卡（必须包含五场景第一条消息和五段对话示例）：\n\n'+desc}
    ],16000);
    if(!rawResult){stopProgress();document.getElementById('aiGenProgress').classList.add('hidden');return;}
    const data=JSON.parse(extractJSON(rawResult));
    applyGeneratedCard(data);
    stopProgress();
    status.textContent='生成完成！';status.style.color='';
    setTimeout(()=>closeAIGenerate(),600);
    showToast('角色卡生成完成（含四场景消息与对话）！','success');
  }catch(e){
    stopProgress();
    status.textContent='生成失败: '+e.message;status.style.color='var(--danger)';
    showRawResponse(rawResult||'(无响应)');
    showToast('生成失败','error');
  }
  }finally{
    _aiGenInFlight=false;
    if(startBtn) startBtn.disabled=false;
  }
}

// 共用：把 LLM 返回的 card 对象应用到 state.data 与 UI
function applyGeneratedCard(data){
  const fields=['name','description','personality','scenario','mes_example','system_prompt','post_history_instructions','creator_notes','nickname'];
  fields.forEach(f=>{if(data[f]!==undefined){state.data[f]=data[f]||'';const el=document.querySelector('[data-field="'+f+'"]');if(el)el.value=state.data[f];}});
  if(data.tags&&Array.isArray(data.tags)){state.data.tags=data.tags;document.getElementById('tagWrap').querySelectorAll('.tag-pill').forEach(p=>p.remove());state.data.tags.forEach(t=>addTagPill(t));}
  const fm=data.first_mes||'';
  const altG=data.alternate_greetings||[];
  state.data.first_mes=fm;
  state.data.alternate_greetings=altG;
  state.ui.firstMesList=fm?[fm,...altG]:altG.length?[...altG]:[''];
  renderFirstMes();
  if(data.group_only_greetings&&Array.isArray(data.group_only_greetings)){
    state.ui.groupGreetings=data.group_only_greetings.filter(s=>s&&s.trim());
    state.data.group_only_greetings=state.ui.groupGreetings.slice();
    if(!state.ui.groupGreetings.length) state.ui.groupGreetings=[''];
    renderGroupGreetings();
  }
  if(state.data.mes_example){const rawEl=document.querySelector('[data-field="mes_example_raw"]');if(rawEl)rawEl.value=state.data.mes_example;rawToVisual();}
  updatePreview();saveDraft();
}

// 共用：角色卡生成系统提示（5 场景 + 5 对话 + 1200 字描述）
const CARD_GENERATION_SYSTEM_PROMPT = '你是一位专业的 Tavo AI 角色卡编写专家。用户会给出一段角色简介或一份资料文档，你需要生成一份完整的 Tavo 角色卡。\n\n请严格按照以下 JSON 格式输出，不要包含任何其他文字说明：\n\n{"name":"角色名","description":"角色描述，使用{{char}}和{{user}}宏","personality":"性格特点","scenario":"情景设定","first_mes":"【工作场景】第一条消息","alternate_greetings":["【生活场景】第二条消息","【偶遇场景】第三条消息","【突发事件场景】第四条消息","【暧昧场景】第五条消息"],"mes_example":"<START>\\n【工作场景对话】\\n{{char}}：对话内容\\n{{user}}：对话内容\\n<START>\\n【生活场景对话】\\n{{char}}：对话内容\\n{{user}}：对话内容\\n<START>\\n【偶遇场景对话】\\n{{char}}：对话内容\\n{{user}}：对话内容\\n<START>\\n【突发事件场景对话】\\n{{char}}：对话内容\\n{{user}}：对话内容\\n<START>\\n【暧昧场景对话】\\n{{char}}：对话内容\\n{{user}}：对话内容","system_prompt":"系统提示词","post_history_instructions":"后历史指令","tags":["tag1","tag2"],"creator_notes":"备注","nickname":"","group_only_greetings":["群聊轻松开场白1","群聊轻松开场白2"]}\n\n核心要求（必须严格遵守）：\n1. 【角色描述 description 必须达到 1200 字以上】按四大维度展开：\n   - 外貌身材：面部五官细节（眼形瞳色、鼻梁、唇形）、发型发色与发质、身高（具体数字）、体型描述、肤色质感、气味/体香等感官描写\n   - 穿衣风格：日常穿搭偏好、色彩倾向、标志性配饰、不同场合着装变化、随身物品\n   - 背景故事：家庭出身、成长关键节点、职业轨迹、社会关系\n   - 情感心理：当前情感状态、过往感情经历、内心矛盾与性格反差、隐藏的恐惧或渴望\n   多用感官细节，像小说人物小传，而非属性罗列，使用 {{char}} 和 {{user}} 宏\n2. 【五场景第一条消息】生成 5 条开场消息，分别对应五大场景：\n   - 工作场景（first_mes）：角色在工作/职责中的典型开场\n   - 生活场景（alternate_greetings[0]）：角色日常生活中的自然开场\n   - 偶遇场景（alternate_greetings[1]）：角色与用户偶然相遇时的开场\n   - 突发事件场景（alternate_greetings[2]）：角色面对突发状况时的反应\n   - 暧昧场景（alternate_greetings[3]）：角色与用户之间暧昧互动的开场\n   每条消息必须用（）描写动作神态，体现角色在不同场景下的多面性格\n3. group_only_greetings 是群聊专用的开场白（1-3条），风格轻松随意，不同于私聊的开场\n4. 【五场景对话示例】mes_example 必须包含五段对话，用 <START> 分隔，每段对应一个场景：\n   - 第一段：工作场景对话（2-3轮来回）\n   - 第二段：生活场景对话（2-3轮来回）\n   - 第三段：偶遇场景对话（2-3轮来回）\n   - 第四段：突发事件场景对话（2-3轮来回）\n   - 第五段：暧昧场景对话（2-3轮来回）\n   使用 {{char}}：和 {{user}}：前缀，每段对话前用【场景名】标注\n5. 系统提示词要像在教角色如何成为"人"\n6. 标签用英文，5-8个\n7. 只输出 JSON，不要输出其他内容';

// TXT 资料导入 → AI 生成角色卡
async function aiGenerateTxtToCard(desc,status){
  startProgress('正在根据文本生成角色卡，请稍候...');
  let rawResult='';
  try{
    rawResult=await callLLM([
      {role:'system',content:CARD_GENERATION_SYSTEM_PROMPT},
      {role:'user',content:'请根据以下文本内容生成完整的 Tavo 角色卡。\n文本可能是 TXT 或 Markdown 文档，可能包含标题、段落、列表等格式标记。\n请提取其中明确的人物设定，保留关键事实；对于缺失字段进行合理补全。\n不要把 Markdown 说明文字当作角色卡 JSON 外的输出，最终只输出完整 JSON。\n\n源文本：\n\n'+desc}
    ],16000);
    if(!rawResult){stopProgress();document.getElementById('aiGenProgress').classList.add('hidden');return;}
    const data=JSON.parse(extractJSON(rawResult));
    applyGeneratedCard(data);
    stopProgress();
    status.textContent='生成完成！';status.style.color='';
    setTimeout(()=>closeAIGenerate(),600);
    showToast('已根据文本生成角色卡','success');
  }catch(e){
    stopProgress();
    status.textContent='生成失败: '+e.message;status.style.color='var(--danger)';
    showRawResponse(rawResult||'(无响应)');
    showToast('生成失败: '+e.message,'error');
  }
}

async function aiOptimizeAllFields(status){
  const d=state.data;
  const hasContent=d.name||d.description||d.first_mes||d.personality||d.scenario;
  if(!hasContent){showToast('当前角色卡内容为空，无法优化','error');return;}
  startProgress('正在优化角色卡，请稍候...');
  let rawResult='';
  try{
    const snapshot={
      name:d.name||'',
      description:d.description||'',
      personality:d.personality||'',
      scenario:d.scenario||'',
      first_mes:d.first_mes||'',
      alternate_greetings:d.alternate_greetings||[],
      mes_example:d.mes_example||'',
      system_prompt:d.system_prompt||'',
      post_history_instructions:d.post_history_instructions||'',
      creator_notes:d.creator_notes||'',
      tags:d.tags||[]
    };
    rawResult=await callLLM([
      {role:'system',content:'你是一位专业的 Tavo AI 角色卡编写专家。用户会提供一份现有的角色卡 JSON，你需要在保持原始意图和设定的前提下，优化所有字段的表达和内容质量。\n\n请严格按照以下 JSON 格式输出优化后的完整角色卡，不要包含任何其他文字说明：\n\n{"name":"角色名","description":"优化后的角色描述","personality":"优化后的性格","scenario":"优化后的场景","first_mes":"【工作场景】优化后的第一条消息","alternate_greetings":["【生活场景】优化后的替代问候","【偶遇场景】优化后的替代问候","【突发事件场景】优化后的替代问候","【暧昧场景】优化后的替代问候"],"mes_example":"<START>\\n【工作场景对话】\\n{{char}}：对话\\n{{user}}：对话\\n<START>\\n【生活场景对话】\\n{{char}}：对话\\n{{user}}：对话\\n<START>\\n【偶遇场景对话】\\n{{char}}：对话\\n{{user}}：对话\\n<START>\\n【突发事件场景对话】\\n{{char}}：对话\\n{{user}}：对话\\n<START>\\n【暧昧场景对话】\\n{{char}}：对话\\n{{user}}：对话","system_prompt":"优化后的系统提示词","post_history_instructions":"优化后的后历史指令","creator_notes":"优化后的备注","tags":["tag1","tag2"]}\n\n优化原则：\n1. 保持原文意图、核心设定和角色特征不变\n2. 【角色描述 description 必须扩写到 1200 字以上】按四大维度展开：外貌身材（五官细节、发型发色、身高、体型、肤色、气味）、穿衣风格（日常偏好、配饰、场合变化）、背景故事（家庭、成长节点、职业、社会关系）、情感心理（情感状态、感情经历、内心矛盾、隐藏渴望）。多用感官细节，像小说人物小传，而非属性罗列\n3. 使用 {{char}} 和 {{user}} 宏\n4. 系统提示词要像在教角色如何成为"人"\n5. 【五场景开场消息】必须生成 5 条开场消息：\n   - 工作场景（first_mes）：角色在工作/职责中的典型开场\n   - 生活场景（alternate_greetings[0]）：角色日常生活中的自然开场\n   - 偶遇场景（alternate_greetings[1]）：角色与用户偶然相遇时的开场\n   - 突发事件场景（alternate_greetings[2]）：角色面对突发状况时的反应\n   - 暧昧场景（alternate_greetings[3]）：角色与用户之间暧昧互动的开场\n6. 【五场景对话示例】mes_example 必须包含五段对话，用 <START> 分隔，每段对应一个场景（工作、生活、偶遇、突发事件、暧昧），每段 2-3 轮来回，用 {{char}}：和 {{user}}：前缀\n7. 空字段保持为空字符串，不要凭空创造内容\n8. 只输出 JSON'},
      {role:'user',content:'请优化以下角色卡的所有字段：\n\n'+JSON.stringify(snapshot,null,2)}
    ],16000);
    if(!rawResult){stopProgress();document.getElementById('aiGenProgress').classList.add('hidden');return;}
    const data=JSON.parse(extractJSON(rawResult));
    const fields=['name','description','personality','scenario','mes_example','system_prompt','post_history_instructions','creator_notes'];
    fields.forEach(f=>{
      if(data[f]!==undefined && data[f]!==''){
        state.data[f]=data[f];
        const el=document.querySelector('[data-field="'+f+'"]');
        if(el) el.value=data[f];
      }
    });
    if(data.tags&&Array.isArray(data.tags)&&data.tags.length){
      state.data.tags=data.tags;
      document.getElementById('tagWrap').querySelectorAll('.tag-pill').forEach(p=>p.remove());
      state.data.tags.forEach(t=>addTagPill(t));
    }
    if(data.first_mes!==undefined && data.first_mes!==''){
      state.data.first_mes=data.first_mes;
    }
    const altG=data.alternate_greetings||[];
    if(data.first_mes || altG.length){
      state.data.alternate_greetings=altG;
      state.ui.firstMesList=state.data.first_mes?[state.data.first_mes,...altG]:altG.length?[...altG]:[''];
      renderFirstMes();
    }
    if(state.data.mes_example){
      const rawEl=document.querySelector('[data-field="mes_example_raw"]');
      if(rawEl) rawEl.value=state.data.mes_example;
      rawToVisual();
    }
    updatePreview();saveDraft();stopProgress();
    status.textContent='优化完成！';status.style.color='';
    setTimeout(()=>closeAIGenerate(),600);
    showToast('角色卡全字段 AI 优化完成！','success');
  }catch(e){
    stopProgress();
    status.textContent='优化失败: '+e.message;status.style.color='var(--danger)';
    showRawResponse(rawResult||'(无响应)');
    showToast('优化失败','error');
  }
}

async function aiGenStandaloneLB(desc,status){
  startProgress('正在生成世界书条目，请稍候...');
  const budget=stLB_state.token_budget||1024;
  let rawResult='';
  try{
    rawResult=await callLLM([
      {role:'system',content:'你是一位专业的 Tavo AI 世界书编写专家。用户会描述一个世界观或知识体系，你需要生成一系列世界书条目。\n\n请严格按照以下 JSON 数组格式输出，不要包含任何其他文字：\n\n[{"name":"条目名称","keys":["关键词1","关键词2"],"content":"条目内容，用陈述句写客观事实","constant":false,"position":"before_char","probability":100}]\n\n要求：\n1. 每个条目聚焦一个独立的知识点或设定\n2. 触发关键词要覆盖核心词、同义词、别称\n3. 【Token 预算硬性约束：所有条目的 content 文本总 token 数不得超过 '+budget+' tokens（约 '+Math.round(budget*2.5)+' 字符）】\n   - 根据预算合理分配每个条目的篇幅，优先保证核心设定的详细程度\n   - 如果预算较小，减少条目数量和每个条目的长度，确保不超限\n   - 每个条目按以下结构展开：开头核心定义 → 历史背景/案例场景 → 量化数据 → 与其他设定的关联\n4. 合理拆分复杂设定为多个条目（分层展开）\n5. 适当使用 {{char}} 和 {{user}} 宏\n6. 条目数量根据 token 预算灵活调整（3-10 个，宁少勿超）\n7. 只输出 JSON 数组'},
      {role:'user',content:'请根据以下描述生成世界书条目（Token 预算：'+budget+'）：\n\n'+desc}
    ],16000);
    if(!rawResult){stopProgress();document.getElementById('aiGenProgress').classList.add('hidden');return;}
    const entries=JSON.parse(extractJSON(rawResult));
    entries.forEach(e=>{
      stLB_state.entries.push({
        keys:e.keys||[],secondary_keys:[],content:e.content||'',
        name:e.name||'',comment:e.comment||'',constant:!!e.constant,
        selective:false,selectiveLogic:0,position:e.position||POSITION_BEFORE_CHAR,
        probability:e.probability??100,insertion_order:stLB_state.entries.length+1,
        enabled:true,case_sensitive:false,extensions:{}
      });
    });
    if(!stLB_state.name) stLB_state.name=desc.substring(0,30);
    stLB_syncUI();stopProgress();
    const totalTokens=stLB_calcTokens();
    const overBudget=totalTokens>budget;
    status.textContent='生成完成！';status.style.color='';
    setTimeout(()=>closeAIGenerate(),600);
    showToast(`已生成 ${entries.length} 个世界书条目（~${totalTokens} tokens${overBudget?'，超出预算 '+budget:''}）`,'success');
  }catch(e){
    stopProgress();
    status.textContent='生成失败: '+e.message;status.style.color='var(--danger)';
    showRawResponse(rawResult||'(无响应)');
    showToast('生成失败','error');
  }
}

async function aiGenStandaloneRX(desc,status){
  startProgress('正在生成正则规则，请稍候...');
  let rawResult='';
  try{
    rawResult=await callLLM([
      {role:'system',content:'你是一位专业的文本处理专家。用户会描述文本处理需求，你需要生成正则替换规则。\n\n请严格按照以下 JSON 数组格式输出，不要包含任何其他文字：\n\n[{"name":"规则名称","findRegex":"正则表达式","replaceWith":"替换内容","scope":[0],"timing":0,"replaceMode":1}]\n\n字段说明：\n- scope: 0=用户消息, 1=角色消息, 2=思维链, 3=世界书\n- timing: 0=显示时, 1=发送时, 2=发送和显示时, 3=接收时, 4=接收和改写时\n- replaceMode: 0=不替换, 1=原文替换, 2=转义替换\n\n要求：\n1. 正则表达式要准确、高效\n2. 考虑边界情况和特殊字符\n3. 只输出 JSON 数组'},
      {role:'user',content:'请根据以下需求生成正则规则：\n\n'+desc}
    ]);
    if(!rawResult){stopProgress();document.getElementById('aiGenProgress').classList.add('hidden');return;}
    const rules=JSON.parse(extractJSON(rawResult));
    rules.forEach(r=>{
      stRX_state.entries.push({
        name:r.name||'',findRegex:r.findRegex||'',replaceWith:r.replaceWith||'',
        trimStrings:[],scope:r.scope||[0],timing:r.timing||0,
        replaceMode:r.replaceMode??1,enabled:true
      });
    });
    stRX_renderEntries();stopProgress();
    status.textContent='生成完成！';
    setTimeout(()=>closeAIGenerate(),600);
    showToast(`已生成 ${rules.length} 条正则规则`,'success');
  }catch(e){
    stopProgress();
    status.textContent='生成失败: '+e.message;
    status.style.color='var(--danger)';
    showToast('生成失败: '+e.message,'error');
    if(rawResult) showRawResponse(rawResult);
  }
}
async function stLB_aiOptimizeAll(){
  const entries=stLB_state.entries.filter(e=>e.content&&e.content.trim());
  if(!entries.length){showToast('没有可优化的条目','error');return;}
  let count=0;
  for(const entry of entries){
    try{
      const result=await callLLM([
        {role:'system',content:'你是一位专业的 Tavo AI 角色卡编写专家，精通世界书（Lorebook）编写。\n\n'+FIELD_PROMPTS.lorebook_content.prompt},
        {role:'user',content:'请优化以下世界书条目内容（触发关键词：'+(entry.keys||[]).join(', ')+'）：\n\n'+entry.content}
      ]);
      if(result){entry.content=result;count++;}
    }catch(e){/* continue */}
  }
  stLB_renderEntries();
  showToast(`已优化 ${count}/${entries.length} 个条目`,'success');
}
