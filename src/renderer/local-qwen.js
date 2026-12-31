(() => {
  'use strict';
  const bridge = window.tavoQwen;
  if (!bridge) return;
  const element = id => document.getElementById(id);
  let state = bridge.initial;
  let switching = false, requestingLocal = false;
  const writing = new Set();

  function visible(id, show) { element(id)?.classList.toggle('hidden', !show); }
  function render(next) {
    if (next) state = next;
    if (!element('localQwen')) return;
    const { installed, selected, phase, supported, error, received, bytes } = state;
    const ready = phase === 'ready', downloading = phase === 'downloading';
    const starting = phase === 'checking' || phase === 'starting';
    const active = downloading || starting;
    const hint = element('localQwenHelp'), action = element('localQwenAction');
    const progress = element('localQwenProgress');
    progress.max = bytes;
    progress.value = received;
    const labels = {
      downloading: '下载中 ' + Math.floor(received * 100 / bytes) + '%',
      checking: '校验文件中', starting: '正在载入', ready: '本次使用中', stopping: '停止中'
    };
    element('localQwenState').textContent = !supported ? '仅 Windows x64' :
      labels[phase] || (installed ? '已下载' : '未下载');
    hint.dataset.error = String(!!error);
    hint.textContent = error || (ready ? '当前写作将使用本机 CPU。退出应用或手动停用后恢复原模型，原设置不变。' :
      downloading ? '从魔搭国内节点下载，校验完成才会安装。取消会丢弃本次临时文件。' :
      installed ? '启动时核验文件。只切换本次会话，不自动启动。' :
      '可选，从魔搭国内节点下载约 469 MB。不会自动切换原模型。');
    visible('localQwenProgress', downloading);
    visible('localQwenAction', !ready);
    visible('localQwenStop', selected && !active);
    visible('localQwenTrial', ready);
    action.disabled = !supported || phase === 'stopping';
    action.textContent = active ? '取消' + (downloading ? '下载' : '启动') :
      installed ? '本次启用 Qwen' : (error ? '重新下载' : '从魔搭下载');
    for (const id of ['primaryProviderSettings', 'savePrimarySettings', 'testPrimarySettings']) {
      visible(id, !selected && !starting);
    }
    if (!ready) {
      element('localQwenResult').textContent = '';
      visible('localQwenResult', false);
    }
    const badge = element('localQwenBadge');
    if (badge) {
      badge.textContent = ready ? '本机 · Qwen' : starting ? '本机 · 启动中' : '本机已断开';
      visible('localQwenBadge', selected || starting);
    }
  }

  function config() {
    // This session contains no remote URL, credentials, inherited overrides or fallback route.
    const local = requestingLocal || state.selected || state.phase === 'checking' || state.phase === 'starting';
    return local ? { provider: 'qwen_local', model: state.alias,
      contextWindow: { mode: 'manual', manualTokens: state.windowSize } } : null;
  }

  function explain(error) {
    const text = String(error?.message || '').split('Error: ').pop();
    return /^[\u3400-\u9fff]/.test(text) ? text : '本地模型操作失败，请重试';
  }

  async function transition(method) {
    if (switching) return;
    if (method !== 'download' && (writing.size || window.nv_hasWritingTask?.())) {
      window.showToast?.('写作进行中，结束或取消后再切换模型', 'warning');
      return;
    }
    switching = true;
    requestingLocal = method === 'activate';
    try {
      const status = await bridge[method]();
      render(status);
      if (!status.error && status.phase === 'ready') window.showToast?.('本次已启用本机 Qwen', 'success');
      if (method === 'stop') window.showToast?.('已恢复原来的模型设置', 'success');
    } catch (error) {
      window.showToast?.(explain(error), 'error');
    } finally { switching = false; requestingLocal = false; }
  }

  async function action() {
    if (['downloading', 'checking', 'starting'].includes(state.phase)) {
      await bridge.cancel();
      return;
    }
    return transition(state.installed ? 'activate' : 'download');
  }

  async function generate(messages, maxTokens, options = {}) {
    if (requestingLocal || ['checking', 'starting'].includes(state.phase)) throw new Error('本机模型正在启动，尚未发送内容');
    if (state.phase !== 'ready') throw new Error('本机 Qwen 未运行，请在 AI 设置中重试或切回原模型');
    const id = crypto.randomUUID();
    const stream = typeof options.onChunk === 'function';
    let partial = '';
    const unsubscribe = stream && bridge.onDelta(part => {
      if (id !== part.id || !writing.has(id)) return;
      partial += part.text;
      options.onChunk(part.text, partial);
    });
    writing.add(id);
    try {
      const result = await bridge.generate({
        id, messages, maxTokens, stream, temperature: options.temperature,
        json: options.responseFormat?.type === 'json_object'
      });
      options.onResponseMeta?.({ finishReason: result.finishReason, usage: result.usage });
      return result.text;
    } catch (error) { throw new Error(explain(error)); }
    finally { if (unsubscribe) unsubscribe(); writing.delete(id); }
  }

  async function trial() {
    const output = element('localQwenResult');
    const button = element('localQwenTrial');
    if (button.disabled) return;
    button.disabled = true;
    output.textContent = '正在本机试写…';
    visible('localQwenResult', true);
    try {
      output.textContent = await generate([{ role: 'user',
        content: '只写一句约二十字的中文小说开篇，描写雨后石桥，不解释。' }], 90, { temperature: 0.45 });
    } catch (error) { output.textContent = explain(error); }
    finally { button.disabled = false; }
  }

  window.localQwen = {
    action, stop: () => transition('stop'), trial, config, generate,
    cancelWriting: () => { for (const id of writing) bridge.cancelGeneration(id).catch(() => {}); }
  };
  bridge.onState(render);
  render();
  bridge.getStatus().then(render).catch(() => {});
})();
