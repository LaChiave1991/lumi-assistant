(function (root, factory) {
  const policy = factory();
  if (typeof module === 'object' && module.exports) module.exports = policy;
  else root.LumiTaskView = policy;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const activeStatuses = new Set(['queued', 'running', 'pending']);
  function hasText(value) {
    return typeof value === 'string' ? value.trim().length > 0 : value !== null && value !== undefined;
  }
  function taskKey(task) { return String(task?.taskId || task?.id || '').trim(); }
  function isRenderableTask(task) {
    if (!task || typeof task !== 'object') return false;
    return [task.id, task.taskId, task.title, task.source, task.type, task.inputPreview, task.error].some(hasText)
      || (Array.isArray(task.outputs) && task.outputs.some(hasText))
      || (Array.isArray(task.files) && task.files.some(hasText))
      || (hasText(task.status) && task.status !== 'pending');
  }
  function isActive(task) { return activeStatuses.has(String(task?.status || '').toLowerCase()); }
  function normalizeTaskSnapshot(snapshot = {}) {
    const value = snapshot && typeof snapshot === 'object' ? snapshot : {};
    const candidates = [
      ...(Array.isArray(value.tasks) ? value.tasks : []),
      ...(Array.isArray(value.active) ? value.active : []),
      value.current,
      ...(Array.isArray(value.history) ? value.history : []),
    ];
    const seen = new Set();
    const tasks = candidates.filter(task => {
      if (!isRenderableTask(task)) return false;
      const key = taskKey(task) || task;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const time = value => {const n=Date.parse(value);return Number.isFinite(n)?n:0;};
    const active = tasks.filter(isActive).sort((a,b)=>time(b.createdAt)-time(a.createdAt));
    const history = tasks.filter(task => !isActive(task)).sort((a,b)=>time(b.finishedAt||b.updatedAt||b.createdAt)-time(a.finishedAt||a.updatedAt||a.createdAt));
    const current = active.find(task => taskKey(task) && taskKey(task) === taskKey(value.current)) || active.find(task => task.status === 'running') || active[0] || null;
    return { ...value, tasks, active, current, history };
  }
  function taskTitle(task) {
    if (typeof task?.title === 'string' && task.title.length) return task.title;
    return task?.status === 'failed' ? '原标题获取失败' : '正在获取原标题';
  }
  function outputPaths(task) {
    return [...new Set((Array.isArray(task?.outputs) ? task.outputs : [])
      .map(output => typeof output === 'string' ? output : output?.path || output?.file)
      .filter(file => typeof file === 'string' && file.length && !/\.log$/i.test(file)))];
  }
  function stageLabel(task = {}) {
    const stage = task.stage || task.stageKey || task.phase || 'metadata';
    const labels = { metadata: '获取原标题', download: '下载', transcribe: '转写', ai: 'AI 总结', export: '导出' };
    if (task.status === 'success') return '已完成';
    if (!labels[stage]) return String(stage);
    const label = labels[stage];
    if (task.status === 'queued' || task.status === 'pending') return stage === 'metadata' ? '等待获取原标题' : `等待${label}`;
    return label;
  }
  function taskCounts(snapshot) {
    const normalized = normalizeTaskSnapshot(snapshot);
    return {
      total: normalized.tasks.length,
      running: normalized.tasks.filter(task => task.status === 'running').length,
      queued: normalized.tasks.filter(task => task.status === 'queued' || task.status === 'pending').length,
      success: normalized.tasks.filter(task => task.status === 'success').length,
      failed: normalized.tasks.filter(task => task.status === 'failed').length,
      stopped: normalized.tasks.filter(task => task.status === 'stopped').length,
      outputs: normalized.tasks.reduce((count, task) => count + outputPaths(task).length, 0),
    };
  }
  function boundedConcurrency(value, fallback, max) {
    const number = value === '' || value === undefined || value === null ? NaN : Number(value);
    return Number.isFinite(number) ? Math.max(1, Math.min(max, Math.trunc(number))) : fallback;
  }
  return { isRenderableTask, normalizeTaskSnapshot, taskKey, isActive, taskTitle, outputPaths, stageLabel, taskCounts, boundedConcurrency };
});
