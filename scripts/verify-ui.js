const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const indexPath = path.join(root, 'index.html');
const stylesPath = path.join(root, 'src', 'renderer', 'styles.css');
const appPath = path.join(root, 'src', 'renderer', 'app.js');
const uiPath = path.join(root, 'src', 'renderer', 'ui.js');
const contextPlannerPath = path.join(root, 'src', 'renderer', 'novelist-context-planner.js');
const noteEnginePath = path.join(root, 'src', 'renderer', 'novelist-note-engine.js');
const projectStatePath = path.join(root, 'src', 'renderer', 'novelist-project-state.js');
const novelistPath = path.join(root, 'src', 'renderer', 'novelist.js');

function read(filePath) {
    return fs.readFileSync(filePath, 'utf8');
}

function assert(condition, message) {
    if (!condition) {
        throw new Error(message);
    }
}

function count(pattern, text) {
    return (text.match(pattern) || []).length;
}

const index = read(indexPath);

assert(fs.existsSync(stylesPath), 'src/renderer/styles.css must exist');
assert(fs.existsSync(appPath), 'src/renderer/app.js must exist');
assert(fs.existsSync(uiPath), 'src/renderer/ui.js must exist');
assert(fs.existsSync(contextPlannerPath), 'novelist-context-planner.js must exist');
assert(fs.existsSync(noteEnginePath), 'novelist-note-engine.js must exist');
assert(fs.existsSync(projectStatePath), 'novelist-project-state.js must exist');
assert(fs.existsSync(novelistPath), 'novelist.js must exist');

assert(index.includes('src/renderer/styles.css'), 'index.html must link external renderer stylesheet');
assert(index.includes('src/renderer/ui.js'), 'index.html must load ui.js');
assert(index.includes('src/renderer/app.js'), 'index.html must load app.js');
assert(!/<style[\s>]/i.test(index), 'index.html must not contain inline <style> blocks');
assert(!/<script(?![^>]+src=)/i.test(index), 'index.html must not contain inline <script> blocks');
assert(count(/\son[a-z]+=/gi, index) <= 4, 'index.html should have at most 4 inline event attributes for unavoidable file inputs');
assert(count(/\sstyle=/gi, index) <= 4, 'index.html should have at most 4 inline style attributes for unavoidable hidden inputs');

const scriptOrder = [
    'src/renderer/ui.js',
    'src/renderer/local-qwen.js',
    'src/renderer/app.js',
    'src/renderer/novelist-context-planner.js',
    'src/renderer/novelist-note-engine.js',
    'src/renderer/novelist-project-state.js',
    'src/renderer/workspace.js',
    'src/renderer/novelist.js',
];
let previousScriptIndex = -1;
scriptOrder.forEach((script) => {
    const currentScriptIndex = index.indexOf(`src="${script}"`);
    assert(currentScriptIndex > previousScriptIndex, `index.html script order must include ${script}`);
    previousScriptIndex = currentScriptIndex;
});

[
    'id="completionScore"',
    'id="saveState"',
    'id="fieldChecklist"',
].forEach((needle) => assert(index.includes(needle), `index.html missing ${needle}`));

[
    /class="[^"]*\bapp-shell\b[^"]*"/,
    /class="[^"]*\btopbar\b[^"]*"/,
    /class="[^"]*\bworkspace-nav\b[^"]*"/,
    /class="[^"]*\bworkspace-main\b[^"]*"/,
    /class="[^"]*\binspector-panel\b[^"]*"/,
].forEach((pattern) => assert(pattern.test(index), `index.html missing ${pattern}`));

const styles = read(stylesPath);
[
    '--surface-canvas',
    '--surface-panel',
    '--accent-primary',
    '--accent-secondary',
    '--radius-md',
    '.command-button',
    '.section-card',
    '.inspector-panel',
    '.completion-meter',
].forEach((needle) => assert(styles.includes(needle), `styles.css missing ${needle}`));

[
    '#1F4A48',
    '#C9A87C',
    '#F5F1EB',
].forEach((needle) => assert(styles.includes(needle), `styles.css must use brand color ${needle}`));

[
    '#4da3ff',
    '#58d68d',
    '#b68cff',
].forEach((needle) => assert(!styles.toLowerCase().includes(needle), `styles.css should not keep legacy accent ${needle}`));

const app = read(appPath);
[
    'function switchTab',
    'function updatePreview',
    'function exportJSON',
    'function exportPNG',
    'function openAIGenerate',
    'function updateWorkspaceStatus',
].forEach((needle) => assert(app.includes(needle), `app.js missing ${needle}`));

const ui = read(uiPath);
[
    'function bindStaticActions',
    'window.TavoUI',
].forEach((needle) => assert(ui.includes(needle), `ui.js missing ${needle}`));

[
    'detectModelContextWindow',
    'nv_setQuickPreset',
    'nv_restoreAutoContext',
    'nv_setNoteMode',
    'nv_openNotePicker',
    'nv_toggleNoteSelection',
    'nv_setStyleWeight',
    'nv_reanalyzeNoteStyles',
    'nv_openStyleProfile',
    'nv_setRetrievalTopK',
    'nv_setRetrievalFragmentChars',
].forEach((action) => assert(ui.includes(`${action}:`), `ui.js action map missing ${action}`));

const novelist = read(novelistPath);
assert(novelist.includes('async function nvBuildContextEnvelope'), 'novelist.js must expose the unified async context envelope');
assert(novelist.includes('trimMessagesToContextLimit'), 'novelist.js must hard-trim provider messages');
assert(novelist.includes('nvBuildStyleNoteContext'), 'novelist.js must integrate note style context');
assert(novelist.includes('nvBuildRetrievedNoteContext'), 'novelist.js must integrate note retrieval context');

[
    'nvCtxModelName',
    'nvCtxModelTokens',
    'nvCtxPresetGrid',
    'nvCtxAdvancedPanel',
    'nvNotePickerModal',
    'nvStyleProfileModal',
].forEach((id) => assert(index.includes(`id="${id}"`), `index.html missing ${id}`));

// The package contains the desktop renderer, not a second independently bootable web UI.
const shell = index.match(/<template id="desktopWorkspace">([\s\S]+?)<\/template>/);
const desktop = index.match(/<template id="desktopModules">([\s\S]+?)<\/template>/);
assert(shell && shell[1].includes('id="appShell"'), 'workspace must be inert without the Electron preload');
assert(desktop && !/<script\b/.test(index.replace(desktop[0], '')), 'no executable script outside desktopModules');
assert(!index.replace(shell[0], '').includes('data-action='), 'no controls outside desktopWorkspace');
const preload = read(path.join(root, 'src/preload/preload.js'));
assert(preload.includes('desktop:save-export') && preload.includes('tavo-desktop-ready'), 'missing desktop bridge or initialization');
assert(!/\.download\s*=/.test(app + novelist), 'native export must not fall back to browser downloads');
assert(app.includes("switchTab('novelist')") && index.includes('id="novelistHome"'), 'start at the novelist desk');
assert(index.includes('src/renderer/workspace.css'), 'include the desktop panel layout');
for (const rel of [...scriptOrder, 'src/renderer/workspace.css']) {
    assert(fs.existsSync(path.join(root, rel)), rel + ' must exist in the desktop bundle');
}
assert(count(/data-action="nv_refreshContinuity"/g, index) === 1, 'only one continuity refresh action');
assert(index.includes('id="localQwenAction"') && preload.includes('tavoQwen'), 'local model controls require the preload bridge');

console.log('UI verification passed');
