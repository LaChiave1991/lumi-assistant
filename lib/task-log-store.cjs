'use strict';
const fs = require('node:fs');
const path = require('node:path');

const INLINE_LOG_TAIL_LIMIT = 25;

function safeTaskLogId(taskId) {
  const clean = String(taskId || '').replace(/[^A-Za-z0-9_-]/g, '_');
  if (!clean) throw new Error('无效的任务日志 ID。');
  return clean;
}

function logFilePath(logsDir, taskId) {
  return path.join(logsDir, `${safeTaskLogId(taskId)}.jsonl`);
}

function appendTaskLog(logsDir, taskId, entry) {
  if (!logsDir || !taskId || !entry) return false;
  try {
    fs.mkdirSync(logsDir, { recursive: true });
    fs.appendFileSync(logFilePath(logsDir, taskId), JSON.stringify(entry) + '\n', 'utf8');
    return true;
  } catch {
    return false;
  }
}

function ensureExternalLogs(logsDir, task) {
  if (!logsDir || !task?.id || !Array.isArray(task.logs)) return false;
  const file = logFilePath(logsDir, task.id);
  if (task.logs.length <= INLINE_LOG_TAIL_LIMIT) {
    if (!Number.isFinite(task.logCount) || task.logCount < task.logs.length) {
      task.logCount = task.logs.length;
    }
    return false;
  }
  try {
    fs.mkdirSync(logsDir, { recursive: true });
    if (!fs.existsSync(file)) {
      const lines = task.logs.map(entry => JSON.stringify(entry)).join('\n') + '\n';
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, lines, 'utf8');
      fs.renameSync(temp, file);
    }
    task.logCount = Math.max(Number(task.logCount) || 0, task.logs.length);
    task.logsExternal = true;
    return true;
  } catch {
    return false;
  }
}

function prepareTasksForPersistence(logsDir, tasks) {
  if (!Array.isArray(tasks)) return [];
  return tasks.map(task => {
    if (!task || typeof task !== 'object') return task;
    const rawLogs = Array.isArray(task.logs) ? task.logs : [];
    if (rawLogs.length > INLINE_LOG_TAIL_LIMIT) {
      ensureExternalLogs(logsDir, task);
      return {
        ...task,
        logCount: Math.max(Number(task.logCount) || 0, rawLogs.length),
        logsExternal: true,
        logs: rawLogs.slice(-INLINE_LOG_TAIL_LIMIT),
      };
    }
    return {
      ...task,
      logCount: Math.max(Number(task.logCount) || 0, rawLogs.length),
    };
  });
}

function readTaskLogs(logsDir, taskId, { limit = 120, fallbackLogs = [] } = {}) {
  const cap = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.min(2000, Math.floor(Number(limit))) : 120;
  const fallback = Array.isArray(fallbackLogs) ? fallbackLogs : [];
  const file = logsDir && taskId ? logFilePath(logsDir, taskId) : '';
  if (file && fs.existsSync(file)) {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = [];
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const item = JSON.parse(line);
          if (item && typeof item === 'object') parsed.push(item);
        } catch {}
      }
      if (parsed.length > 0) {
        return parsed.slice(-cap).map(entry => ({ ...entry }));
      }
    } catch {}
  }
  return fallback.slice(-cap).map(entry => ({ ...entry }));
}

function deleteTaskLogs(logsDir, taskId) {
  if (!logsDir || !taskId) return false;
  try {
    const file = logFilePath(logsDir, taskId);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  INLINE_LOG_TAIL_LIMIT,
  logFilePath,
  appendTaskLog,
  ensureExternalLogs,
  prepareTasksForPersistence,
  readTaskLogs,
  deleteTaskLogs,
};
