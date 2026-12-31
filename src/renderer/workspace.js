// Desktop view only. The novelist module owns the manuscript and its save/replace decisions.
(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const small = window.matchMedia('(max-width: 880px)');
  const medium = window.matchMedia('(max-width: 1160px)');
  const panes = {
    outline: { panel: 'nvSidebar', trigger: 'bookOutlineToggle', breakpoint: small },
    material: { panel: 'nvEditorPanel', trigger: 'bookMaterialToggle', breakpoint: medium }
  };
  const hiddenWide = new Set();
  let drawer = '', mode = 'outline', bookmark, workspace = '';
  const modalStack = [];
  const triggers = new Map();

  function syncPanes() {
    const grid = document.querySelector('.nv-layout');
    for (const [key, { panel, trigger, breakpoint }] of Object.entries(panes)) {
      const available = key !== 'outline' || mode === 'outline';
      const overlay = breakpoint.matches;
      const open = available && (overlay ? drawer === key : !hiddenWide.has(key));
      const button = el(trigger), section = el(panel);
      section.classList.toggle('hidden', !open);
      button.classList.toggle('hidden', !available);
      button.setAttribute('aria-expanded', String(open));
      section.classList.toggle('book-drawer', overlay && open);
      grid.classList.toggle('without-' + key, overlay || !open);
    }
  }

  function closeDrawer(focus) {
    const prior = drawer;
    if (!prior) return;
    drawer = '';
    syncPanes();
    if (focus) el(panes[prior].trigger).focus();
  }

  function togglePane(key) {
    const { breakpoint, panel } = panes[key];
    if (breakpoint.matches) {
      drawer = drawer === key ? '' : key;
    } else if (hiddenWide.has(key)) hiddenWide.delete(key);
    else hiddenWide.add(key);
    syncPanes();
    if (drawer === key) el(panel).querySelector('button:not(:disabled)')?.focus();
  }

  function setMode(value, focus) {
    mode = value;
    drawer = '';
    syncPanes();
    if (focus) focusText();
  }

  function textControl() {
    return mode === 'freeform' ? el('nvSteerInput') :
      el('nvEditorActive').classList.contains('hidden') ? el('novelStart') : el('nvChapterContent');
  }
  function focusText() {
    closeDrawer(false);
    textControl()?.focus({ preventScroll: true });
  }

  function beforeTab(next) {
    if (workspace !== 'novelist' || next === workspace) return;
    const input = textControl();
    bookmark = { input, start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection,
      scroll: input.scrollTop, freeScroll: el('nvFreeformContent').scrollTop, value: input.value };
  }

  function afterTab(next) {
    const changed = workspace !== next;
    workspace = next;
    const writing = next === 'novelist';
    const hints = {
      card: '角色卡工具：导出 JSON 或 PNG 后，返回小说家，在本书资料的「人物卡」中导入。',
      lorebook: '世界书工具：导出 JSON 后，返回小说家，在本书资料的「世界书」中导入。',
      regex: '正则工具：独立编辑和导出规则，不会自动修改当前书稿。'
    };
    for (const button of document.querySelectorAll('.mode-tab[data-tab]')) {
      button.setAttribute('aria-pressed', String(button.dataset.tab === next));
    }
    el('novelistHome').textContent = writing ? '小说家' : '返回小说家';
    el('auxiliaryHint').textContent = hints[next] || '';
    el('auxiliaryHint').classList.toggle('hidden', writing);
    el('appShell').classList.toggle('writing', writing);
    el('sidebar').classList.remove('mobile-open');
    if (changed) el('editor').scrollTop = 0;
    closeDrawer(false);
    if (writing && changed && bookmark) {
      const current = textControl();
      if (bookmark.input === current && bookmark.value === current.value) {
        focusText();
        current.setSelectionRange?.(bookmark.start, bookmark.end, bookmark.direction);
        current.scrollTop = bookmark.scroll;
        el('nvFreeformContent').scrollTop = bookmark.freeScroll;
      }
      bookmark = null;
    }
  }

  function confirmReplace(kind) {
    const modal = el('novelReplace');
    if (modal.open) return Promise.resolve('cancel');
    el('novelReplaceTitle').textContent = kind + '前，要先另存当前项目吗？';
    return new Promise(resolve => {
      modal.returnValue = 'cancel';
      modal.addEventListener('close', () => resolve(modal.returnValue), { once: true });
      modal.showModal();
    });
  }

  function closeMenus(except) {
    for (const menu of document.querySelectorAll('details.book-menu[open]')) {
      if (menu !== except) menu.open = false;
    }
  }

  function syncModalLayers() {
    // Settings can be opened by a command inside any other dialog. Stacking,
    // focus and Escape must all point at the same (most recently opened) dialog.
    modalStack.forEach((current, index) => {
      current.style.zIndex = String(200 + index);
      current.inert = index !== modalStack.length - 1;
    });
  }

  function trackModals() {
    for (const modal of document.querySelectorAll('.modal-overlay')) {
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      const title = modal.querySelector('h3');
      if (title) {
        title.id ||= modal.id + 'Title';
        modal.setAttribute('aria-labelledby', title.id);
      }
      const close = modal.querySelector('.modal-header button');
      if (close && !close.getAttribute('aria-label')) close.setAttribute('aria-label', '关闭' + (title?.textContent || '窗口'));
      const observer = new MutationObserver(() => {
        const index = modalStack.indexOf(modal);
        if (modal.classList.contains('open')) {
          if (index >= 0) return;
          triggers.set(modal, document.activeElement);
          modalStack.push(modal);
          syncModalLayers();
          const body = modal.querySelector('.modal');
          if (body) {
            body.scrollTop = 0;
            body.tabIndex = -1;
            body.focus({ preventScroll: true });
          }
        } else if (index >= 0) {
          const wasTop = index === modalStack.length - 1;
          modalStack.splice(index, 1);
          modal.inert = false;
          modal.style.removeProperty('z-index');
          syncModalLayers();
          const trigger = triggers.get(modal);
          if (wasTop) {
            const parent = modalStack.at(-1);
            const next = trigger?.isConnected && (!parent || parent.contains(trigger))
              ? trigger : parent?.querySelector('.modal');
            next?.focus({ preventScroll: true });
          }
          triggers.delete(modal);
        }
      });
      observer.observe(modal, { attributes: true, attributeFilter: ['class'] });
    }
  }

  function keydown(event) {
    if (event.isComposing || event.defaultPrevented || el('novelReplace').open) return;
    const modal = modalStack.at(-1);
    if (modal) {
      if (event.key === 'Escape') {
        // Closing a dialog must never accept/reject a generated draft or stop an active job.
        const close = modal.querySelector('.modal-header [data-action^="nv_close"], .modal-header [data-action^="close"], .modal-header [data-action="nv_cancelPrompt"]');
        if (close) { event.preventDefault(); close.click(); }
      } else if (event.key === 'Tab') {
        const controls = [...modal.querySelectorAll('button, input, select, textarea, summary, [contenteditable="true"], [tabindex="0"]')]
          .filter(item => !item.disabled && item.getClientRects().length);
        if (!controls.length) { event.preventDefault(); return; }
        const first = controls[0], last = controls.at(-1);
        if (!controls.includes(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
      return;
    }
    if (event.key === 'Escape') {
      const menu = document.querySelector('details.book-menu[open]');
      if (menu) { closeMenus(); menu.querySelector('summary').focus(); }
      else closeDrawer(true);
      return;
    }
    if (workspace !== 'novelist' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key === 's' || key === 'o') {
      event.preventDefault();
      if (!event.repeat) (key === 's' ? window.nv_saveProject : window.nv_loadProject)();
    }
  }

  document.addEventListener('tavo-desktop-ready', () => {
    trackModals();
    for (const media of [small, medium]) media.addEventListener('change', () => {
      drawer = '';
      syncPanes();
    });
    document.addEventListener('keydown', keydown);
    document.addEventListener('click', event => {
      const menu = event.target.closest('details.book-menu');
      if (menu && event.target.closest('[data-action]')) {
        menu.open = false;
        menu.querySelector('summary').focus({ preventScroll: true });
      }
      closeMenus(menu);
      if (drawer && !el(panes[drawer].panel).contains(event.target) && !el(panes[drawer].trigger).contains(event.target)) {
        closeDrawer(false);
      }
    }, true);
  }, { once: true });

  window.TavoWorkspace = { setMode, togglePane, focusText, beforeTab, afterTab, confirmReplace };
})();
