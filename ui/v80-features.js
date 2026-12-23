(() => {
  'use strict';

  const $ = sel => document.querySelector(sel);
  const api = () => window.qianwen || {};
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let promptTemplates = [];
  let archiveState = { items: [], total: 0, authors: [], tags: [], stats: {} };
  let archiveSearchTimer = null;
  const selectedArchiveIds = new Set();
  let readerCurrentTaskId = '';
  let readerCurrentKind = 'html';

  function toast(msg) {
    try {
      if (window.LumiSettingsToast) {
        const el = $('#settingsToast');
        if (el) { el.textContent = msg; el.hidden = false; setTimeout(() => { el.hidden = true; }, 2800); }
      }
    } catch {}
  }

  // ==================== 1. Prompt Templates ====================
  async function loadPromptTemplates() {
    try {
      const res = await api().getPromptTemplates?.();
      if (Array.isArray(res?.templates)) promptTemplates = res.templates;
    } catch {}
    if (!promptTemplates.length) {
      promptTemplates = [
        { id: 'default-article', name: '深度长文（默认）', category: '长文阅读', builtin: true, description: '沿用 Lumi 原生深度长文提示词', prompt: '' },
        { id: 'vibe-learning', name: 'Vibe Learning 交互学习页', category: '深度学习', builtin: true, description: '暖白视觉学习页 + SVG 图解 + 随堂自测', prompt: '' },
        { id: 'research-memo', name: '研报级深度摘要（商业/财经）', category: '投研决策', builtin: true, description: '核心论点 + 数据表 + 多空分歧 + 风险清单', prompt: '' },
        { id: 'quick-cards', name: '1 分钟核心速览卡片', category: '轻量速读', builtin: true, description: '3 句话精华 + 要点卡片 + 行动清单', prompt: '' },
      ];
    }
    renderPromptTemplateSelectors();
  }

  function populateSelect(sel, { includeInherit = false, inheritLabel = '跟随全局默认模板', value = '' } = {}) {
    if (!sel) return;
    const prev = value || sel.value || '';
    const opts = [];
    if (includeInherit) opts.push(`<option value="">${esc(inheritLabel)}</option>`);
    for (const tpl of promptTemplates) {
      opts.push(`<option value="${esc(tpl.id)}">${esc(tpl.name)}${tpl.builtin ? '' : '（自定义）'}</option>`);
    }
    sel.innerHTML = opts.join('');
    if (prev && [...sel.options].some(o => o.value === prev)) sel.value = prev;
  }

  function renderPromptTemplateSelectors() {
    const activeId = window.LumiV80?.getActiveTemplateId?.() || 'default-article';
    populateSelect($('#createPromptTemplate'), { value: $('#createPromptTemplate')?.value || activeId });
    populateSelect($('#settingsPromptTemplate'), { value: $('#settingsPromptTemplate')?.value || activeId });
    populateSelect($('#archiveSynthTemplate'), { value: $('#archiveSynthTemplate')?.value || 'research-memo' });
    syncMonitorCreatorTemplateSelect();
    updateCreateTemplateHint();
  }

  function updateCreateTemplateHint() {
    const sel = $('#createPromptTemplate');
    const hint = $('#createPromptTemplateHint');
    if (!sel || !hint) return;
    const tpl = promptTemplates.find(t => t.id === sel.value);
    hint.textContent = tpl?.description || '选择本次 AI 文章的生成风格（支持深度长文 / 交互学习页 / 研报摘要 / 速览卡片）';
  }

  function syncMonitorCreatorTemplateSelect(creatorUrl) {
    const sel = $('#monitorCreatorTemplateSelect');
    if (!sel) return;
    const cfg = window.LumiV80?.getConfig?.() || {};
    const url = creatorUrl ?? window.LumiV80?.getSelectedMonitorUrl?.() ?? '';
    const bound = (url && cfg.monitorCreatorTemplates && cfg.monitorCreatorTemplates[url]) || '';
    populateSelect(sel, { includeInherit: true, inheritLabel: '博主模板：跟随全局默认', value: bound });
    sel.disabled = !url || url === '__ALL_FEED__';
  }

  function bindPromptTemplateControls() {
    $('#createPromptTemplate')?.addEventListener('change', () => {
      updateCreateTemplateHint();
    });

    $('#settingsPromptTemplate')?.addEventListener('change', () => {
      const id = $('#settingsPromptTemplate')?.value;
      const tpl = promptTemplates.find(t => t.id === id);
      const delBtn = $('#deleteCustomTemplateBtn');
      if (delBtn) delBtn.hidden = !tpl || tpl.builtin;
      if ($('#settingsPromptTemplateDesc')) {
        $('#settingsPromptTemplateDesc').textContent = tpl?.description || '';
      }
    });

    $('#applyPromptTemplateBtn')?.addEventListener('click', () => {
      const id = $('#settingsPromptTemplate')?.value;
      const tpl = promptTemplates.find(t => t.id === id);
      if (!tpl) return;
      const editor = $('#aiSummaryPrompt');
      if (editor) {
        editor.value = tpl.id === 'default-article'
          ? (window.LumiV80?.getDefaultPrompt?.() || editor.value)
          : (tpl.prompt || editor.value);
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if ($('#createPromptTemplate')) {
        $('#createPromptTemplate').value = tpl.id;
        updateCreateTemplateHint();
      }
      toast(`已载入模板「${tpl.name}」，点击「保存设置」即可设为默认`);
    });

    $('#saveCustomTemplateBtn')?.addEventListener('click', async () => {
      const promptText = String($('#aiSummaryPrompt')?.value || '').trim();
      if (!promptText) { toast('提示词内容为空，无法另存为模板'); return; }
      const name = String($('#customTemplateNameInput')?.value || '').trim();
      if (!name) {
        $('#customTemplateNameInput')?.focus();
        toast('请先在左侧输入自定义模板名称');
        return;
      }
      const cfg = window.LumiV80?.collectConfig?.();
      if (!cfg) return;
      const existing = Array.isArray(cfg.promptTemplates) ? cfg.promptTemplates.slice() : [];
      const id = 'custom-' + Date.now().toString(36);
      existing.push({ id, name, category: '自定义', description: `用户自定义模板（${promptText.length}字）`, prompt: promptText });
      cfg.promptTemplates = existing;
      try {
        const saved = await api().saveConfig?.(cfg);
        window.LumiV80?.fillConfig?.(saved);
        if ($('#customTemplateNameInput')) $('#customTemplateNameInput').value = '';
        await loadPromptTemplates();
        if ($('#settingsPromptTemplate')) $('#settingsPromptTemplate').value = id;
        toast(`已保存自定义模板「${name}」`);
      } catch (err) {
        toast(`保存模板失败：${err?.message || err}`);
      }
    });

    $('#deleteCustomTemplateBtn')?.addEventListener('click', async () => {
      const id = $('#settingsPromptTemplate')?.value;
      const tpl = promptTemplates.find(t => t.id === id);
      if (!tpl || tpl.builtin) return;
      const cfg = window.LumiV80?.collectConfig?.();
      if (!cfg) return;
      cfg.promptTemplates = (Array.isArray(cfg.promptTemplates) ? cfg.promptTemplates : []).filter(t => t.id !== id);
      try {
        const saved = await api().saveConfig?.(cfg);
        window.LumiV80?.fillConfig?.(saved);
        await loadPromptTemplates();
        toast(`已删除自定义模板「${tpl.name}」`);
      } catch (err) {
        toast(`删除模板失败：${err?.message || err}`);
      }
    });

    $('#monitorCreatorTemplateSelect')?.addEventListener('change', async () => {
      const url = window.LumiV80?.getSelectedMonitorUrl?.() || '';
      if (!url || url === '__ALL_FEED__') return;
      const val = $('#monitorCreatorTemplateSelect')?.value || '';
      const cfg = window.LumiV80?.collectConfig?.();
      if (!cfg) return;
      const map = { ...(cfg.monitorCreatorTemplates || {}) };
      if (val) map[url] = val;
      else delete map[url];
      cfg.monitorCreatorTemplates = map;
      try {
        const saved = await api().saveConfig?.(cfg);
        window.LumiV80?.fillConfig?.(saved);
        const tplName = promptTemplates.find(t => t.id === val)?.name || '全局默认';
        toast(`已为当前博主绑定模板：${tplName}`);
      } catch (err) {
        toast(`绑定博主模板失败：${err?.message || err}`);
      }
    });
  }

  // ==================== 2. Whisper Probe & yt-dlp Updater ====================
  function bindSystemTools() {
    $('#probeWhisperBtn')?.addEventListener('click', async () => {
      const statusEl = $('#whisperProbeStatus');
      const btn = $('#probeWhisperBtn');
      if (statusEl) statusEl.textContent = '正在检测本机 Python 与 faster-whisper 环境…';
      if (btn) btn.disabled = true;
      try {
        const res = await api().probeWhisper?.({});
        if (statusEl) {
          statusEl.textContent = res?.available
            ? `✅ 已就绪：${res.detail}（${res.pythonPath}）`
            : `⚠️ ${res?.detail || '未检测到 faster-whisper'}`;
        }
      } catch (err) {
        if (statusEl) statusEl.textContent = `检测失败：${err?.message || err}`;
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    $('#updateYtDlpBtn')?.addEventListener('click', async () => {
      const statusEl = $('#ytDlpUpdateStatus');
      const btn = $('#updateYtDlpBtn');
      if (statusEl) statusEl.textContent = '正在更新 yt-dlp（可能需要 10~30 秒）…';
      if (btn) btn.disabled = true;
      try {
        const res = await api().updateYtDlp?.();
        if (statusEl) statusEl.textContent = `✅ ${res?.message || 'yt-dlp 更新完成'}`;
        toast(res?.message || 'yt-dlp 更新完成');
      } catch (err) {
        if (statusEl) statusEl.textContent = `❌ ${err?.message || err}`;
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    $('#testClipboardToastBtn')?.addEventListener('click', async () => {
      try {
        if (typeof api().testClipboardToast === 'function') {
          await api().testClipboardToast();
        } else {
          toast('剪贴板浮条仅在桌面客户端模式下可用');
        }
      } catch (err) {
        toast(`预览浮条失败：${err?.message || err}`);
      }
    });
  }

  // ==================== 3. Knowledge Archive & In-App Reader ====================
  async function refreshArchive() {
    const listEl = $('#archiveList');
    if (!listEl || typeof api().listArchive !== 'function') return;
    const query = String($('#archiveSearch')?.value || '').trim();
    const author = String($('#archiveAuthorFilter')?.value || '').trim();
    const tag = String($('#archiveTagFilter')?.value || '').trim();
    const starredOnly = Boolean($('#archiveStarredOnly')?.checked);
    try {
      const data = await api().listArchive({ query, author, tag, starredOnly, limit: 200 });
      archiveState = data || { items: [], total: 0, authors: [], tags: [], stats: {} };
      renderArchive();
    } catch (err) {
      listEl.innerHTML = `<div class="archive-empty">加载知识归档失败：${esc(err?.message || err)}</div>`;
    }
  }

  function renderArchive() {
    const stats = archiveState.stats || {};
    if ($('#archiveStats')) {
      $('#archiveStats').innerHTML = [
        `<span class="archive-stat-pill">总归档 ${Number(stats.totalItems || 0)}</span>`,
        `<span class="archive-stat-pill">深度文章 ${Number(stats.withHtml || 0)}</span>`,
        `<span class="archive-stat-pill">原始逐字稿 ${Number(stats.withTranscript || 0)}</span>`,
        `<span class="archive-stat-pill">★ 收藏 ${Number(stats.starred || 0)}</span>`,
      ].join('');
    }

    const authorSel = $('#archiveAuthorFilter');
    if (authorSel) {
      const prev = authorSel.value;
      authorSel.innerHTML = '<option value="">全部博主 / 来源</option>'
        + (archiveState.authors || []).map(a => `<option value="${esc(a.name)}">${esc(a.name)} (${a.count})</option>`).join('');
      if (prev && [...authorSel.options].some(o => o.value === prev)) authorSel.value = prev;
    }

    const tagSel = $('#archiveTagFilter');
    if (tagSel) {
      const prev = tagSel.value;
      tagSel.innerHTML = '<option value="">全部标签</option>'
        + (archiveState.tags || []).map(t => `<option value="${esc(t.name)}">#${esc(t.name)} (${t.count})</option>`).join('');
      if (prev && [...tagSel.options].some(o => o.value === prev)) tagSel.value = prev;
    }

    updateSynthBar();

    const listEl = $('#archiveList');
    if (!listEl) return;
    const items = archiveState.items || [];
    if (!items.length) {
      listEl.innerHTML = '<div class="archive-empty">暂无匹配的归档记录。完成任意转写或 AI 总结任务后会自动出现在这里。</div>';
      return;
    }
    listEl.innerHTML = items.map(item => {
      const checked = selectedArchiveIds.has(item.taskId);
      const dateStr = item.finishedAt ? String(item.finishedAt).slice(0, 10) : '';
      const badges = [];
      if (item.hasHtml) badges.push('<span class="archive-badge">HTML 文章</span>');
      if (item.hasTranscript) badges.push('<span class="archive-badge md">原文 MD</span>');
      if (item.templateName) badges.push(`<span class="archive-badge">${esc(item.templateName)}</span>`);
      for (const tg of (item.tags || [])) badges.push(`<span class="archive-badge tag">#${esc(tg)}</span>`);
      return `
        <article class="archive-card ${checked ? 'is-selected' : ''}" data-task-id="${esc(item.taskId)}">
          <div class="archive-card-top">
            <div class="archive-card-title-wrap">
              <input class="archive-select-box" data-task-id="${esc(item.taskId)}" type="checkbox" ${checked ? 'checked' : ''} ${item.hasTranscript ? '' : 'disabled title="需要原文 MD 才能参与多篇综述"'}/>
              <h4 class="archive-card-title">${esc(item.title)}</h4>
            </div>
            <button class="archive-star-btn ${item.starred ? 'is-starred' : ''}" data-task-id="${esc(item.taskId)}" title="${item.starred ? '取消收藏' : '收藏'}" type="button">${item.starred ? '★' : '☆'}</button>
          </div>
          <div class="archive-meta-row">
            ${item.author ? `<span>${esc(item.author)}</span>` : ''}
            ${dateStr ? `<span>${esc(dateStr)}</span>` : ''}
            ${item.taskNumber ? `<span>#${esc(item.taskNumber)}</span>` : ''}
          </div>
          <div class="archive-meta-row">${badges.join('')}</div>
          ${item.snippet ? `<p class="archive-snippet">${esc(item.snippet)}</p>` : ''}
          <div class="archive-card-actions">
            ${item.hasHtml ? `<button class="button primary small archive-open-reader" data-kind="html" data-task-id="${esc(item.taskId)}" type="button">内置阅读</button>` : ''}
            ${item.hasTranscript ? `<button class="button secondary small archive-open-reader" data-kind="transcript" data-task-id="${esc(item.taskId)}" type="button">看原文</button>` : ''}
            <button class="button subtle small archive-edit-tags" data-task-id="${esc(item.taskId)}" type="button">标签</button>
            ${item.outputDir ? `<button class="button subtle small archive-open-dir" data-dir="${esc(item.outputDir)}" type="button">目录</button>` : ''}
          </div>
        </article>
      `;
    }).join('');
  }

  function updateSynthBar() {
    const bar = $('#archiveSynthBar');
    if (!bar) return;
    bar.hidden = selectedArchiveIds.size === 0;
    if ($('#archiveSynthCount')) {
      $('#archiveSynthCount').textContent = `已选 ${selectedArchiveIds.size} 篇原文（2~10 篇可合并生成跨篇专题综述）`;
    }
    const runBtn = $('#archiveSynthRunBtn');
    if (runBtn) runBtn.disabled = selectedArchiveIds.size < 2 || selectedArchiveIds.size > 10;
  }

  async function openArchiveReader(taskId, kind = 'html') {
    const dialog = $('#archiveReaderDialog');
    if (!dialog || typeof api().readArchiveDoc !== 'function') return;
    readerCurrentTaskId = taskId;
    readerCurrentKind = kind;
    try {
      const doc = await api().readArchiveDoc({ taskId, kind });
      if ($('#archiveReaderTitle')) $('#archiveReaderTitle').textContent = `${doc.title}${doc.author ? ` · ${doc.author}` : ''}`;
      const htmlBtn = $('#archiveReaderModeHtml');
      const mdBtn = $('#archiveReaderModeMd');
      if (htmlBtn) { htmlBtn.hidden = !doc.hasHtml; htmlBtn.classList.toggle('primary', doc.kind === 'html'); htmlBtn.classList.toggle('subtle', doc.kind !== 'html'); }
      if (mdBtn) { mdBtn.hidden = !doc.hasTranscript; mdBtn.classList.toggle('primary', doc.kind === 'transcript'); mdBtn.classList.toggle('subtle', doc.kind !== 'transcript'); }
      if ($('#archiveReaderOpenExternal')) $('#archiveReaderOpenExternal').dataset.path = doc.filePath || '';
      const frame = $('#archiveReaderFrame');
      const pre = $('#archiveReaderPre');
      if (doc.kind === 'html') {
        if (pre) pre.hidden = true;
        if (frame) { frame.hidden = false; frame.srcdoc = doc.content || ''; }
      } else {
        if (frame) { frame.hidden = true; frame.srcdoc = ''; }
        if (pre) { pre.hidden = false; pre.textContent = doc.content || ''; }
      }
      if (!dialog.open) dialog.showModal();
    } catch (err) {
      toast(`打开归档文档失败：${err?.message || err}`);
    }
  }

  function bindArchiveControls() {
    $('#archiveSearch')?.addEventListener('input', () => {
      clearTimeout(archiveSearchTimer);
      archiveSearchTimer = setTimeout(refreshArchive, 240);
    });
    $('#archiveAuthorFilter')?.addEventListener('change', refreshArchive);
    $('#archiveTagFilter')?.addEventListener('change', refreshArchive);
    $('#archiveStarredOnly')?.addEventListener('change', refreshArchive);
    $('#archiveRefreshBtn')?.addEventListener('click', refreshArchive);

    $('#archiveList')?.addEventListener('change', e => {
      const cb = e.target.closest('.archive-select-box');
      if (!cb) return;
      const id = cb.dataset.taskId;
      if (cb.checked) selectedArchiveIds.add(id);
      else selectedArchiveIds.delete(id);
      cb.closest('.archive-card')?.classList.toggle('is-selected', cb.checked);
      updateSynthBar();
    });

    $('#archiveList')?.addEventListener('click', async e => {
      const starBtn = e.target.closest('.archive-star-btn');
      if (starBtn) {
        const id = starBtn.dataset.taskId;
        const next = !starBtn.classList.contains('is-starred');
        await api().updateArchiveMeta?.({ taskId: id, starred: next });
        await refreshArchive();
        return;
      }
      const openBtn = e.target.closest('.archive-open-reader');
      if (openBtn) {
        await openArchiveReader(openBtn.dataset.taskId, openBtn.dataset.kind || 'html');
        return;
      }
      const tagBtn = e.target.closest('.archive-edit-tags');
      if (tagBtn) {
        const id = tagBtn.dataset.taskId;
        const item = (archiveState.items || []).find(x => x.taskId === id);
        const input = window.prompt('输入标签（多个标签用逗号或空格分隔）：', (item?.tags || []).join(', '));
        if (input === null) return;
        await api().updateArchiveMeta?.({ taskId: id, tags: input });
        await refreshArchive();
        return;
      }
      const dirBtn = e.target.closest('.archive-open-dir');
      if (dirBtn) {
        const dir = dirBtn.dataset.dir;
        if (dir) (api().openFolder ? api().openFolder(dir) : api().openOutput?.(dir));
      }
    });

    $('#archiveSynthClearBtn')?.addEventListener('click', () => {
      selectedArchiveIds.clear();
      renderArchive();
    });

    $('#archiveSynthRunBtn')?.addEventListener('click', async () => {
      if (selectedArchiveIds.size < 2) return;
      const btn = $('#archiveSynthRunBtn');
      if (btn) btn.disabled = true;
      try {
        const title = String($('#archiveSynthTitle')?.value || '').trim();
        const promptTemplateId = $('#archiveSynthTemplate')?.value || 'research-memo';
        const res = await api().synthesizeArchive?.({
          taskIds: [...selectedArchiveIds],
          title,
          promptTemplateId,
          config: window.LumiV80?.collectConfig?.() || {},
        });
        selectedArchiveIds.clear();
        if ($('#archiveSynthTitle')) $('#archiveSynthTitle').value = '';
        renderArchive();
        toast(`已合并 ${res?.sourceCount || 2} 篇原文并加入 AI 专题综述队列！`);
      } catch (err) {
        toast(`创建专题综述失败：${err?.message || err}`);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    $('#archiveReaderModeHtml')?.addEventListener('click', () => {
      if (readerCurrentTaskId) openArchiveReader(readerCurrentTaskId, 'html');
    });
    $('#archiveReaderModeMd')?.addEventListener('click', () => {
      if (readerCurrentTaskId) openArchiveReader(readerCurrentTaskId, 'transcript');
    });
    $('#archiveReaderOpenExternal')?.addEventListener('click', () => {
      const p = $('#archiveReaderOpenExternal')?.dataset.path;
      if (p) api().openPath?.(p);
    });
    $('#archiveReaderClose')?.addEventListener('click', () => {
      const d = $('#archiveReaderDialog');
      if (d?.open) d.close();
      if ($('#archiveReaderFrame')) $('#archiveReaderFrame').srcdoc = '';
    });
  }

  window.LumiV80UI = {
    loadPromptTemplates,
    renderPromptTemplateSelectors,
    syncMonitorCreatorTemplateSelect,
    refreshArchive,
    openArchiveReader,
    getSelectedCreateTemplateId: () => $('#createPromptTemplate')?.value || 'default-article',
  };

  function boot() {
    bindPromptTemplateControls();
    bindSystemTools();
    bindArchiveControls();
    loadPromptTemplates();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
