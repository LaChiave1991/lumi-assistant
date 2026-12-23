'use strict';
const { spawnSync } = require('node:child_process');

function parseVersion(text) {
  const m = String(text || '').match(/\b(20\d{2}\.\d{2}\.\d{2}(?:\.\d+)?)\b/);
  return m ? m[1] : String(text || '').trim().split(/\r?\n/)[0].slice(0, 48);
}

function getYtDlpVersion({ ytDlpPath = 'yt-dlp', spawnSyncImpl = spawnSync } = {}) {
  try {
    const res = spawnSyncImpl(ytDlpPath, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
    if (res.status === 0) return parseVersion(res.stdout);
  } catch {}
  return '';
}

async function updateYtDlp({ ytDlpPath = 'yt-dlp', pythonPath = 'python', runProcess, spawnSyncImpl = spawnSync, log } = {}) {
  const beforeVersion = getYtDlpVersion({ ytDlpPath, spawnSyncImpl });
  const exec = async (cmd, args) => {
    if (typeof runProcess === 'function') {
      return runProcess(cmd, args, { timeoutMs: 180000, captureStdout: true });
    }
    const res = spawnSyncImpl(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 180000 });
    if (res.status !== 0) {
      throw Object.assign(new Error(String(res.stderr || res.stdout || `exit ${res.status}`).trim()), {
        stdout: res.stdout || '',
        stderr: res.stderr || '',
      });
    }
    return { stdout: String(res.stdout || ''), stderr: String(res.stderr || '') };
  };

  let method = 'yt-dlp -U';
  let output = '';
  let usedPipFallback = false;
  try {
    const res = await exec(ytDlpPath, ['-U']);
    output = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    if (/installed yt-dlp with pip|update using pip|using pip|wheel/i.test(output)) {
      usedPipFallback = true;
    }
  } catch (err) {
    output = `${err?.stdout || ''}\n${err?.stderr || ''}\n${err?.message || ''}`.trim();
    if (/installed yt-dlp with pip|update using pip|using pip|wheel/i.test(output)) {
      usedPipFallback = true;
    } else {
      throw new Error(`yt-dlp 更新失败：${output.split(/\r?\n/).filter(Boolean).slice(-2).join(' | ').slice(0, 260)}`);
    }
  }

  if (usedPipFallback) {
    method = 'pip install -U yt-dlp';
    log?.('检测到 yt-dlp 由 pip 安装，自动切换 pip 升级...');
    const pipRes = await exec(pythonPath, ['-m', 'pip', 'install', '-U', 'yt-dlp']);
    output = `${pipRes.stdout || ''}\n${pipRes.stderr || ''}`.trim();
  }

  const afterVersion = getYtDlpVersion({ ytDlpPath, spawnSyncImpl }) || beforeVersion;
  const updated = Boolean(afterVersion && beforeVersion && afterVersion !== beforeVersion);
  const upToDate = !updated && /up to date|already satisfied|is up-to-date/i.test(output);
  const message = updated
    ? `yt-dlp 已更新：${beforeVersion} → ${afterVersion}（${method}）`
    : upToDate
      ? `yt-dlp 已是最新版本：${afterVersion || beforeVersion || '未知版本'}`
      : `yt-dlp 更新命令执行完成（当前版本：${afterVersion || beforeVersion || '未知'}）`;
  return { ok: true, beforeVersion, afterVersion, updated, upToDate, method, message };
}

module.exports = { getYtDlpVersion, updateYtDlp };
