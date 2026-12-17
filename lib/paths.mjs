import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const HOME = os.homedir();

// 桌面版 agy-zh-pack 共享数据目录（互通账本、价格表、外观配置、额度采样）
export const DESKTOP_DATA_DIR =
  process.env.AGY_ZH_DATA_DIR ||
  path.join(HOME, '.gemini', 'antigravity', 'plugin_data', 'agy-zh-pack');

// CLI 专用缓存与运行目录（存放高速扫描索引、锁文件等，不干扰桌面版）
export const CLI_DATA_DIR =
  process.env.AGY_CLI_ZH_DATA_DIR ||
  path.join(HOME, '.gemini', 'antigravity-cli', 'plugin_data', 'agy-cli-zh');

export const CLI_ROOT = path.join(HOME, '.gemini', 'antigravity-cli');
export const CLI_CONV_DIR = path.join(CLI_ROOT, 'conversations');
export const CLI_SUMMARY_DB = path.join(CLI_ROOT, 'conversation_summaries.db');
export const CLI_TITLE_FILE = path.join(CLI_ROOT, 'cache', 'conversation_metadata.json');
export const CLI_SETTINGS_FILE = path.join(CLI_ROOT, 'settings.json');

export const DESKTOP_CONV_DIR = path.join(HOME, '.gemini', 'antigravity', 'conversations');

// 共享数据文件
export const LOOK_FILE = path.join(DESKTOP_DATA_DIR, 'look.json');
export const COST_DAY_FILE = path.join(DESKTOP_DATA_DIR, 'cost-day.json');
export const HISTORY_FILE = path.join(DESKTOP_DATA_DIR, 'usage-history.json');
export const SAMPLES_FILE = path.join(DESKTOP_DATA_DIR, 'quota-samples.json');
export const REMOTE_DIR = path.join(DESKTOP_DATA_DIR, 'remote');
export const REMOTE_PRICES_FILE = path.join(REMOTE_DIR, 'prices.json');
export const REMOTE_STATE_FILE = path.join(REMOTE_DIR, 'state.json');

// CLI 独立缓存文件
export const CLI_SCAN_CACHE_FILE = path.join(CLI_DATA_DIR, 'scan-cache.json');
export const CLI_QUOTA_CACHE_FILE = path.join(CLI_DATA_DIR, 'quota-cache.json');
export const CLI_CONFIG_FILE = path.join(CLI_DATA_DIR, 'cli-config.json');
export const CONV_LIVE_CACHE_FILE = path.join(CLI_DATA_DIR, 'conv-live-cache.json');
export const TODAY_FAST_CACHE_FILE = path.join(CLI_DATA_DIR, 'today-fast-cache.json');
export const REAL_QUOTA_CACHE_FILE = path.join(HOME, '.gemini', 'tmp', 'real_quota_cache.json');

export function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {}
}

export function cleanupStaleTmpFiles(dir, maxAgeMs = 60_000) {
  try {
    const now = Date.now();
    const entries = fs.readdirSync(dir);
    let cleaned = 0;
    for (const name of entries) {
      if (!name.includes('.tmp-')) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile() && now - st.mtimeMs >= maxAgeMs) {
          fs.rmSync(full, { force: true });
          cleaned++;
          if (cleaned >= 16) break;
        }
      } catch {}
    }
  } catch {}
}

let lastTmpCleanupAt = 0;
export function writeFileSafe(file, text) {
  const dir = path.dirname(file);
  ensureDir(dir);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
    const now = Date.now();
    if (now - lastTmpCleanupAt > 60_000) {
      lastTmpCleanupAt = now;
      cleanupStaleTmpFiles(dir);
    }
    return;
  } catch {}
  try {
    fs.rmSync(tmp, { force: true });
  } catch {}
  fs.writeFileSync(file, text, 'utf8');
}

export function readJsonSafe(file, fallback = null) {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function mtimeOf(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

export function dayOf(ms = Date.now()) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function dayMs(day) {
  return new Date(`${day}T00:00:00`).getTime();
}

/**
 * 检测桌面版 agy-zh-pack sidecar 是否正在运行（避免并发写 usage-history.json）
 */
export function isDesktopPackRunning(timeoutMs = 80) {
  if (process.platform === 'win32') return Promise.resolve(false);
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';
  const sock = path.join('/tmp', `agy-zh-pack-${uid}.sock`);
  if (!fs.existsSync(sock)) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const timer = setTimeout(() => {
      try { client.destroy(); } catch {}
      done(false);
    }, timeoutMs);
    const client = net.createConnection(sock);
    client.once('connect', () => {
      clearTimeout(timer);
      client.destroy();
      done(true);
    });
    client.once('error', () => {
      clearTimeout(timer);
      done(false);
    });
  });
}
