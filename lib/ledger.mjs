import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  CLI_CONV_DIR,
  CLI_QUOTA_CACHE_FILE,
  CLI_SCAN_CACHE_FILE,
  CONV_LIVE_CACHE_FILE,
  COST_DAY_FILE,
  HISTORY_FILE,
  HOME,
  REAL_QUOTA_CACHE_FILE,
  SAMPLES_FILE,
  TODAY_FAST_CACHE_FILE,
  dayMs,
  dayOf,
  isDesktopPackRunning,
  mtimeOf,
  readJsonSafe,
  writeFileSafe,
} from './paths.mjs';
import {
  callDedupeKey,
  dbEffectiveMtime,
  listConvDbs,
  readCliTitles,
  readCompactionCount,
  readConversationCalls,
  readConversationTree,
} from './pb-sqlite.mjs';
import {
  COSTLY_USD,
  calcCallCost,
  loadPricePack,
  priceRawMap,
  scanCacheMisses,
} from './prices.mjs';
import {
  WEEK_MS,
  accountKey,
  computeWeeklyEstimate,
  maskEmail,
  noteQuota,
  parseQuotaFromMeta,
  parseQuotaFromRealCache,
  parseQuotaFromUsageJson,
  r4,
  recordReset,
} from './quota.mjs';

const execFileAsync = promisify(execFile);

/**
 * 调用 agy 1.5.22+ 原生 `agy usage --json` 拉取实时额度（仅限按需 CLI 命令，切勿在 statusLine 热路径调用）
 */
export async function fetchLiveQuotaViaAgy(timeoutMs = 7000) {
  if (process.env.AGY_CLI_ZH_NESTED) return [];
  const candidates = [
    process.env.AGY_BIN,
    'agy',
    path.join(HOME, '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
  ].filter(Boolean);

  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, ['usage', '--json'], {
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, AGY_CLI_ZH_NESTED: '1' },
      });
      if (!stdout || !stdout.trim()) continue;
      const parsed = JSON.parse(stdout.trim());
      const buckets = parseQuotaFromUsageJson(parsed, Date.now());
      if (buckets.length) return buckets;
    } catch {}
  }
  return [];
}

const SPEED_MIN_OUT = 60;
const SPEED_MIN_STREAM_SEC = 0.25;
const SPEED_MAX_TPS = 1500;
const HELD_WINDOW_SEC = 1.0;
const HELD_SHARE = 4;
const CONV_LIVE_CACHE_VERSION = 3;
const SAMPLES_KEEP_MS = 8 * 86400e3;

/**
 * 纯解码吐字速度（对齐 Magpie DecodeOf / 行业标准）：out / stream（剔除 TTFT 等待）
 * 并按 Magpie 同款 HeldWindowMs / HeldShare 规则过滤服务端攒包/工具参数瞬吐样本
 */
export function calcDecodeTps(c, { minOut = SPEED_MIN_OUT, minStreamSec = SPEED_MIN_STREAM_SEC } = {}) {
  const out = Number(c?.out) || 0;
  const stream = Number(c?.stream) || 0;
  const ttft = Number(c?.ttft) || 0;
  if (out < minOut || stream < minStreamSec) return 0;

  // Magpie DecodeOf 铁律：stream < 1s 且前面等待时间 > 4×stream，属于服务端攒包瞬吐（如大工具参数），直接丢弃
  if (stream < HELD_WINDOW_SEC && ttft > HELD_SHARE * stream) return 0;

  const tps = out / stream;
  if (!Number.isFinite(tps) || tps <= 0 || tps >= SPEED_MAX_TPS) return 0;
  return tps;
}

function readScanCache() {
  const c = readJsonSafe(CLI_SCAN_CACHE_FILE, null);
  if (c && c.v === 1 && c.files && typeof c.files === 'object') return c;
  return { v: 1, files: {} };
}

function saveScanCache(cache) {
  try {
    writeFileSafe(CLI_SCAN_CACHE_FILE, JSON.stringify(cache));
  } catch {}
}

/**
 * 增量扫描 CLI SQLite 对话库，把每个库按天汇总成 compact raw 存入 scan-cache.json
 * （极速：未改动的 db 只做 stat，几毫秒完成）
 */
export function scanCliConversations({ daysLimit = 400, onlyToday = false } = {}) {
  const cache = readScanCache();
  const dbs = listConvDbs(CLI_CONV_DIR);
  const now = Date.now();
  const today = dayOf(now);
  const cutoffMs = onlyToday ? dayMs(today) : now - daysLimit * 86400e3;
  const present = new Set();
  let dirty = false;

  for (const { name, id, file } of dbs) {
    present.add(name);
    const mt = dbEffectiveMtime(file);
    if (!mt) continue;
    const prev = cache.files[name];
    if (prev && prev.m === mt) continue;
    if (mt < cutoffMs) {
      if (!prev) {
        cache.files[name] = { m: mt, days: {}, totalCalls: 0 };
        dirty = true;
      }
      continue;
    }
    try {
      const calls = readConversationCalls(file);
      const byDay = {};
      const seen = new Set();
      let latest = null;
      for (const c of calls) {
        const k = callDedupeKey(id, c);
        if (seen.has(k)) continue;
        seen.add(k);
        const d = dayOf(c.at);
        if (!byDay[d]) byDay[d] = { raw: {}, calls: 0 };
        const m = byDay[d].raw[c.model] || (byDay[d].raw[c.model] = [0, 0, 0, 0, 0]);
        m[0] += 1;
        m[1] += c.inp;
        m[2] += c.cr;
        m[3] += c.cw;
        m[4] += c.out;
        byDay[d].calls += 1;
        if (!latest || c.at >= latest.at) latest = c;
      }
      cache.files[name] = {
        m: mt,
        days: byDay,
        totalCalls: seen.size,
        latest: latest
          ? {
              at: latest.at,
              model: latest.model,
              displayName: latest.displayName,
              inp: latest.inp,
              cr: latest.cr,
              cw: latest.cw,
              out: latest.out,
              ttft: latest.ttft,
              stream: latest.stream,
            }
          : null,
      };
      dirty = true;
    } catch {
      // 库正被占用时沿用上次缓存
    }
  }

  for (const name of Object.keys(cache.files)) {
    if (!present.has(name)) {
      delete cache.files[name];
      dirty = true;
    }
  }

  if (dirty) saveScanCache(cache);

  // 聚合按天 CLI 数据（onlyToday 时只聚合今天，极大降低 statusLine 耗时）
  const cliDays = {};
  for (const [name, entry] of Object.entries(cache.files)) {
    const convId = name.slice(0, -3);
    const dayEntries = onlyToday
      ? (entry.days && entry.days[today] ? [[today, entry.days[today]]] : [])
      : Object.entries(entry.days || {});
    for (const [day, dRec] of dayEntries) {
      if (!cliDays[day]) cliDays[day] = { raw: {}, convs: new Set(), calls: 0 };
      const target = cliDays[day];
      target.convs.add(convId);
      target.calls += dRec.calls || 0;
      for (const [model, arr] of Object.entries(dRec.raw || {})) {
        const x = target.raw[model] || (target.raw[model] = [0, 0, 0, 0, 0]);
        for (let i = 0; i < 5; i++) x[i] += Number(arr[i]) || 0;
      }
    }
  }

  const normalized = {};
  for (const [day, d] of Object.entries(cliDays)) {
    normalized[day] = {
      raw: d.raw,
      convs: d.convs.size,
      calls: d.calls,
    };
  }
  return { cliDays: normalized, cache };
}

/**
 * 读取单个 CLI 对话的实时统计（带 mtime 热缓存，未改动时 0ms 直接命中）
 */
export function getConversationLiveStats(convId, rules = loadPricePack().rules, { useCache = true } = {}) {
  if (!convId) return null;
  const dbPath = path.join(CLI_CONV_DIR, `${convId}.db`);
  const mt = dbEffectiveMtime(dbPath);
  if (!mt) return null;

  let liveCache = null;
  if (useCache) {
    liveCache = readJsonSafe(CONV_LIVE_CACHE_FILE, null);
    const hit = liveCache?.v === CONV_LIVE_CACHE_VERSION ? liveCache?.items?.[convId] : null;
    if (hit && hit.m === mt && hit.stats) {
      return hit.stats;
    }
  }

  let calls;
  try {
    calls = readConversationCalls(dbPath);
  } catch {
    return liveCache?.items?.[convId]?.stats || null;
  }
  if (!calls.length) return null;

  const seen = new Set();
  let totalUsd = 0;
  let totalCalls = 0;
  let totalInp = 0;
  let totalCr = 0;
  let totalCw = 0;
  let totalOut = 0;
  let latest = null;
  let latestCost = null;
  let latestSpeed = null;

  for (const c of calls) {
    const k = callDedupeKey(convId, c);
    if (seen.has(k)) continue;
    seen.add(k);
    const cc = calcCallCost(
      { inp: c.inp, cr: c.cr, cw: c.cw, out: c.out },
      `${c.model} ${c.displayName}`,
      c.at,
      rules
    );
    totalCalls += 1;
    totalInp += c.inp;
    totalCr += c.cr;
    totalCw += c.cw;
    totalOut += c.out;
    if (cc && cc.usd != null) totalUsd += cc.usd;

    const tps = calcDecodeTps(c);
    if (tps > 0) {
      latestSpeed = { tps, ttft: c.ttft, stream: c.stream, out: c.out, at: c.at };
    }
    if (!latest || c.at >= latest.at) {
      latest = c;
      latestCost = cc;
    }
  }

  const latestTps = calcDecodeTps(latest);
  const cacheHit =
    latest.cr + latest.inp > 0 ? Math.round((latest.cr / (latest.cr + latest.inp)) * 100) : null;
  const compactions = readCompactionCount(convId);

  const stats = {
    convId,
    totalUsd,
    totalCalls,
    totalInp,
    totalCr,
    totalCw,
    totalOut,
    compactions,
    latest: {
      ...latest,
      usd: latestCost?.usd ?? null,
      costly: latestCost?.usd != null && latestCost.usd >= COSTLY_USD,
      cacheHit,
      tps: latestTps > 0 ? latestTps : latestSpeed?.tps || 0,
    },
  };

  if (useCache) {
    try {
      const next =
        liveCache && liveCache.v === CONV_LIVE_CACHE_VERSION && liveCache.items
          ? liveCache
          : { v: CONV_LIVE_CACHE_VERSION, items: {} };
      next.items[convId] = { m: mt, at: Date.now(), stats };
      // 最多保留最近 30 个热点对话缓存，防止文件膨胀
      const keys = Object.keys(next.items);
      if (keys.length > 30) {
        keys
          .sort((a, b) => (next.items[a].at || 0) - (next.items[b].at || 0))
          .slice(0, keys.length - 30)
          .forEach((k) => delete next.items[k]);
      }
      writeFileSafe(CONV_LIVE_CACHE_FILE, JSON.stringify(next));
    } catch {}
  }

  return stats;
}

/**
 * 汇总当前对话及其整个 Swarm / 子代理树的实时花费、调用次数与活跃 worker
 */
export function getConversationTreeStats(convId, rules = loadPricePack().rules) {
  if (!convId) return null;
  const self = getConversationLiveStats(convId, rules);
  const tree = readConversationTree(convId);
  const childNodes = tree.nodes.filter((n) => n.id !== tree.rootId);

  let rootStats = convId === tree.rootId ? self : getConversationLiveStats(tree.rootId, rules);
  let treeUsd = rootStats?.totalUsd || 0;
  let treeCalls = rootStats?.totalCalls || 0;
  let subUsd = 0;
  let subCalls = 0;
  const members = [];

  if (rootStats || tree.nodes.length) {
    const rootNode = tree.nodes.find((n) => n.id === tree.rootId);
    members.push({
      id: tree.rootId,
      isRoot: true,
      name: rootNode?.title || 'coordinator',
      running: !!rootNode?.running,
      usd: rootStats?.totalUsd || 0,
      calls: rootStats?.totalCalls || 0,
      cacheHit: rootStats?.latest?.cacheHit ?? null,
      model: rootStats?.latest?.displayName || rootStats?.latest?.model || '',
    });
  }

  for (const ch of childNodes) {
    const st = ch.id === convId ? self : getConversationLiveStats(ch.id, rules);
    const usd = st?.totalUsd || 0;
    const calls = st?.totalCalls || 0;
    subUsd += usd;
    subCalls += calls;
    treeUsd += usd;
    treeCalls += calls;
    members.push({
      id: ch.id,
      isRoot: false,
      name: ch.agentName || ch.title || ch.id.slice(0, 8),
      running: ch.running,
      stepCount: ch.stepCount,
      usd,
      calls,
      cacheHit: st?.latest?.cacheHit ?? null,
      model: st?.latest?.displayName || st?.latest?.model || '',
    });
  }

  return {
    rootId: tree.rootId,
    self,
    treeUsd,
    treeCalls,
    subUsd,
    subCalls,
    subCount: childNodes.length,
    runningSubs: members.filter((m) => !m.isRoot && m.running),
    members,
  };
}

/**
 * 极速获取今日汇总（5 秒热缓存 + 目录/账本 mtime 校验，专供 statusLine 低延迟路径）
 */
export function getTodaySummaryFast({ ttlMs = 5000 } = {}) {
  const today = dayOf();
  const now = Date.now();
  const dirMt = mtimeOf(CLI_CONV_DIR);
  const costMt = mtimeOf(COST_DAY_FILE);
  const histMt = mtimeOf(HISTORY_FILE);
  const cached = readJsonSafe(TODAY_FAST_CACHE_FILE, null);
  if (
    cached &&
    cached.day === today &&
    cached.dirMt === dirMt &&
    cached.costMt === costMt &&
    cached.histMt === histMt &&
    now - (cached.at || 0) < ttlMs &&
    cached.rec
  ) {
    return { today, rec: cached.rec, fromCache: true };
  }
  const merged = buildMergedLedger({ onlyToday: true });
  const rec = merged.days[today] || {
    day: today,
    totalUsd: 0,
    desktopUsd: 0,
    cliUsd: 0,
    totalCalls: 0,
    desktopCalls: 0,
    cliCalls: 0,
    totalConvs: 0,
    models: {},
  };
  try {
    writeFileSafe(
      TODAY_FAST_CACHE_FILE,
      JSON.stringify({ day: today, at: now, dirMt, costMt, histMt, rec })
    );
  } catch {}
  return { today, rec, fromCache: false };
}

/**
 * 合并桌面版 usage-history.json + cost-day.json + CLI 实时扫描，产出完整按天账本
 */
export function buildMergedLedger({ daysLimit = 400, onlyToday = false } = {}) {
  const { rules, source: priceSource } = loadPricePack();
  const history = readJsonSafe(HISTORY_FILE, null) || { v: 3, days: {}, accts: {}, resets: [], cycles: [] };
  const costDay = readJsonSafe(COST_DAY_FILE, null);
  const { cliDays } = scanCliConversations({ daysLimit, onlyToday });

  const today = dayOf();
  const allDayKeys = new Set([
    ...Object.keys(history.days || {}),
    ...Object.keys(cliDays),
    today,
  ]);

  const days = {};
  for (const d of [...allDayKeys].sort()) {
    if (onlyToday && d !== today) continue;
    const hRec = history.days?.[d] || {};
    const liveCli = cliDays[d] || null;
    const histCli = hRec.cli || null;

    // 桌面端花费：优先当天 cost-day.json（更实时）或 usage-history 里的 models / usd / raw
    let desktopUsd = 0;
    let desktopCalls = 0;
    let desktopConvs = 0;
    const desktopModels = {};

    const addModelMap = (target, src) => {
      for (const [mName, arr] of Object.entries(src || {})) {
        if (!Array.isArray(arr) || arr.length < 6) continue;
        const cur = target[mName] || (target[mName] = [0, 0, 0, 0, 0, 0]);
        for (let i = 0; i < 6; i++) cur[i] += Number(arr[i]) || 0;
      }
    };

    if (d === today && costDay && costDay.day === today && costDay.by) {
      const convIds = Object.keys(costDay.by);
      desktopConvs = convIds.length;
      for (const v of Object.values(costDay.by)) desktopUsd += Number(v) || 0;
      for (const det of Object.values(costDay.det || {})) {
        addModelMap(desktopModels, det);
      }
      for (const arr of Object.values(desktopModels)) desktopCalls += arr[1];
      // 若 usage-history 今天的 usd 更大（cost-day 未同步），取较大值
      if ((Number(hRec.usd) || 0) > desktopUsd + 0.001) {
        desktopUsd = Number(hRec.usd) || 0;
        desktopConvs = Math.max(desktopConvs, Number(hRec.convs) || 0);
        if (hRec.models && !Object.keys(desktopModels).length) {
          addModelMap(desktopModels, hRec.models);
          desktopCalls = Object.values(desktopModels).reduce((s, a) => s + a[1], 0);
        }
      }
    } else if (hRec.models && Object.keys(hRec.models).length) {
      addModelMap(desktopModels, hRec.models);
      desktopUsd = Number(hRec.usd) || Object.values(desktopModels).reduce((s, a) => s + a[0], 0);
      desktopCalls = Object.values(desktopModels).reduce((s, a) => s + a[1], 0);
      desktopConvs = Number(hRec.convs) || 0;
    } else if (hRec.raw && Object.keys(hRec.raw).length) {
      const priced = priceRawMap(hRec.raw, d, rules);
      addModelMap(desktopModels, priced.models);
      desktopUsd = priced.usd;
      desktopCalls = priced.calls;
      desktopConvs = Number(hRec.convs) || 0;
    } else if (hRec.usd) {
      desktopUsd = Number(hRec.usd) || 0;
      desktopConvs = Number(hRec.convs) || 0;
    }

    // CLI 花费：实时扫描优先（避免历史滞后）
    const cliSource = liveCli || histCli;
    const cliPriced = cliSource?.raw ? priceRawMap(cliSource.raw, d, rules) : { usd: 0, calls: 0, models: {} };
    const cliUsd = cliPriced.usd;
    const cliCalls = cliSource?.calls || cliPriced.calls || 0;
    const cliConvs = cliSource?.convs || 0;

    // 合并模型表
    const mergedModels = {};
    addModelMap(mergedModels, desktopModels);
    addModelMap(mergedModels, cliPriced.models);

    const totalUsd = desktopUsd + cliUsd;
    const totalCalls = desktopCalls + cliCalls;
    const totalConvs = desktopConvs + cliConvs;

    if (totalUsd > 0 || totalCalls > 0 || hRec.qa || hRec.spd || d === today) {
      days[d] = {
        day: d,
        totalUsd,
        desktopUsd,
        cliUsd,
        totalCalls,
        desktopCalls,
        cliCalls,
        totalConvs,
        desktopConvs,
        cliConvs,
        models: mergedModels,
        desktopModels,
        cliModels: cliPriced.models,
        qa: hRec.qa || null,
        spd: hRec.spd || null,
      };
    }
  }

  return {
    today,
    days,
    accts: history.accts || {},
    curAccount: history.cur || Object.keys(history.accts || {})[0] || '',
    resets: history.resets || [],
    cycles: history.cycles || [],
    priceSource,
  };
}

/**
 * 获取某一天所有 CLI 调用明细（含价格、tok/s、缓存未命中分析、对话标题）
 */
export function getDayCallsDetail(targetDay = dayOf()) {
  const { rules } = loadPricePack();
  const d0 = dayMs(targetDay);
  const d1 = d0 + 86400e3;
  const dbs = listConvDbs(CLI_CONV_DIR);
  const titles = readCliTitles();
  const rows = [];
  const seen = new Set();

  for (const { id, file } of dbs) {
    const mt = dbEffectiveMtime(file);
    if (!mt || mt < d0) continue;
    let calls;
    try {
      calls = readConversationCalls(file);
    } catch {
      continue;
    }
    for (const c of calls) {
      if (c.at < d0 || c.at >= d1) continue;
      const k = callDedupeKey(id, c);
      if (seen.has(k)) continue;
      seen.add(k);
      const cc = calcCallCost(
        { inp: c.inp, cr: c.cr, cw: c.cw, out: c.out },
        `${c.model} ${c.displayName}`,
        c.at,
        rules
      );
      const totalSec = (c.ttft || 0) + (c.stream || 0);
      const rawTps = calcDecodeTps(c, { minOut: 10 });
      const tps = rawTps > 0 ? Math.round(rawTps) : null;
      const hit = c.cr + c.inp > 0 ? Math.round((c.cr / (c.cr + c.inp)) * 100) : null;
      rows.push({
        at: c.at,
        convId: id,
        title: titles[id] || id.slice(0, 8),
        model: c.model,
        displayName: c.displayName || c.model,
        priceModel: cc?.pr?.name || c.model,
        inp: c.inp,
        cr: c.cr,
        cw: c.cw,
        out: c.out,
        ttft: c.ttft,
        stream: c.stream,
        totalSec: Math.round(totalSec * 100) / 100,
        tps,
        hit,
        usd: cc?.usd ?? 0,
        costly: (cc?.usd ?? 0) >= COSTLY_USD,
        cc,
      });
    }
  }

  // 按对话分组做缓存未命中分析
  const byConv = new Map();
  for (const r of rows) {
    if (!byConv.has(r.convId)) byConv.set(r.convId, []);
    byConv.get(r.convId).push(r);
  }
  for (const list of byConv.values()) {
    list.sort((a, b) => a.at - b.at);
    const misses = scanCacheMisses(list, rules);
    list.forEach((r, i) => {
      r.miss = misses[i];
    });
  }

  rows.sort((a, b) => b.at - a.at);

  let totalUsd = 0;
  let missUsd = 0;
  let missCount = 0;
  const missByCause = {};
  for (const r of rows) {
    totalUsd += r.usd;
    if (r.miss) {
      missUsd += r.miss.usd;
      missCount += 1;
      const b = missByCause[r.miss.cause] || (missByCause[r.miss.cause] = { count: 0, usd: 0 });
      b.count += 1;
      b.usd += r.miss.usd;
    }
  }

  return {
    day: targetDay,
    count: rows.length,
    totalUsd,
    missUsd,
    missCount,
    missByCause,
    rows: rows.map(({ cc, ...rest }) => rest),
  };
}

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function percentile(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * p)));
  return s[idx];
}

/**
 * 计算最近 24 小时逐小时模型速度趋势 + 7 天平时速度（复刻 agy-zh-pack speedBlock）
 */
export function getSpeedAnalytics(hours = 24) {
  const now = Date.now();
  const hourMs = 3600e3;
  const curHourStart = Math.floor(now / hourMs) * hourMs;
  const start24 = curHourStart - (hours - 1) * hourMs;
  const start7d = now - 7 * 86400e3;

  const dbs = listConvDbs(CLI_CONV_DIR);
  const seen = new Set();
  const byModel = new Map();

  for (const { id, file } of dbs) {
    const mt = dbEffectiveMtime(file);
    if (!mt || mt < start7d) continue;
    let calls;
    try {
      calls = readConversationCalls(file);
    } catch {
      continue;
    }
    for (const c of calls) {
      if (c.at < start7d) continue;
      const k = callDedupeKey(id, c);
      if (seen.has(k)) continue;
      seen.add(k);
      const tps = calcDecodeTps(c);
      if (tps <= 0) continue;
      const name = c.displayName || c.model;
      let m = byModel.get(name);
      if (!m) {
        m = {
          name,
          buckets: Array.from({ length: hours }, () => []),
          recent60m: [],
          all7d: [],
          ttfts: [],
          totalCalls: 0,
        };
        byModel.set(name, m);
      }
      m.totalCalls += 1;
      m.all7d.push(tps);
      if (c.ttft > 0) m.ttfts.push(c.ttft);
      if (now - c.at <= hourMs) m.recent60m.push(tps);
      if (c.at >= start24) {
        const idx = Math.floor((c.at - start24) / hourMs);
        if (idx >= 0 && idx < hours) m.buckets[idx].push(tps);
      }
    }
  }

  // 也补充 usage-history.json 里的桌面版 7 天速度统计（当 CLI 数据较少时）
  const history = readJsonSafe(HISTORY_FILE, null);
  const todayStr = dayOf(now);
  const desktop7d = new Map();
  for (let i = 0; i < 7; i++) {
    const d = dayOf(now - i * 86400e3);
    const spdMap = history?.days?.[d]?.spd?.m || {};
    for (const [mName, arr] of Object.entries(spdMap)) {
      if (!Array.isArray(arr) || arr.length < 6) continue;
      // [n, p25, med, p75, ttftMed, ttftP90, total]
      if (!desktop7d.has(mName)) desktop7d.set(mName, { meds: [], ttfts: [], calls: 0, todayMed: null });
      const e = desktop7d.get(mName);
      if (arr[2] > 0) e.meds.push(arr[2]);
      if (arr[4] > 0) e.ttfts.push(arr[4]);
      e.calls += Number(arr[6] || arr[0] || 0);
      if (d === todayStr && arr[2] > 0) e.todayMed = arr[2];
    }
  }

  const models = [...byModel.values()]
    .sort((a, b) => b.totalCalls - a.totalCalls)
    .map((m) => {
      const pts = m.buckets.map((b) => (b.length >= 1 ? Math.round(median(b)) : null));
      const ns = m.buckets.map((b) => b.length);
      const nowMed = m.recent60m.length >= 1 ? Math.round(median(m.recent60m)) : null;
      const usualMed = m.all7d.length >= 1 ? Math.round(median(m.all7d)) : null;
      const ttftMed = m.ttfts.length ? Math.round(median(m.ttfts) * 10) / 10 : null;
      const ttftP90 = m.ttfts.length ? Math.round(percentile(m.ttfts, 0.9) * 10) / 10 : null;
      return {
        name: m.name,
        pts,
        ns,
        now: nowMed,
        nowN: m.recent60m.length,
        usual: usualMed,
        ttftMed,
        ttftP90,
        totalCalls: m.totalCalls,
        slow: nowMed != null && usualMed != null && nowMed < usualMed * 0.6,
      };
    });

  // 合并桌面版 7d 概览
  const desktopModels = [...desktop7d.entries()].map(([name, e]) => ({
    name,
    todayMed: e.todayMed,
    usual: e.meds.length ? Math.round(median(e.meds)) : null,
    ttftMed: e.ttfts.length ? Math.round(median(e.ttfts) * 10) / 10 : null,
    calls7d: e.calls,
  }));

  return {
    start: start24,
    hours,
    models,
    desktopModels,
  };
}

/**
 * 综合解析当前额度（优先 meta.quota -> 融合 cli quota-cache / real_quota_cache / usage-history；按需可回退 agy usage --json）
 * 并在有新读数时写入 CLI 缓存；桌面版不在线时安全同步采样到共享 quota-samples.json 和 usage-history.json
 */
export async function resolveAndRecordQuota(meta = null, { readonly = false, liveFallback = false, forceLive = false } = {}) {
  const now = Date.now();
  let metaBuckets = parseQuotaFromMeta(meta, now);
  const cliCache = readJsonSafe(CLI_QUOTA_CACHE_FILE, null);
  const realCache = readJsonSafe(REAL_QUOTA_CACHE_FILE, null);
  const history = readJsonSafe(HISTORY_FILE, null);

  if (
    !metaBuckets.length &&
    (forceLive || (liveFallback && (!cliCache?.buckets?.length || now - (cliCache.at || 0) > 300_000)))
  ) {
    const liveBuckets = await fetchLiveQuotaViaAgy();
    if (liveBuckets.length) {
      metaBuckets = liveBuckets;
    }
  }

  const byId = new Map();

  // 1) 从 usage-history 最近一天恢复兜底额度
  const curKey = accountKey(meta?.email || meta?.account?.email) || history?.cur || '';
  if (history?.days && curKey) {
    const recentDays = Object.keys(history.days).sort().reverse().slice(0, 7);
    for (const d of recentDays) {
      const qa = history.days[d]?.qa?.[curKey];
      if (!qa) continue;
      for (const [id, q] of Object.entries(qa)) {
        if (!byId.has(id) && q && typeof q.l === 'number') {
          const reset = Number(q.r) || 0;
          const expired = reset > 0 && reset <= now;
          byId.set(id, {
            id,
            fam: id.startsWith('3p') ? '3p' : 'gemini',
            name: q.n || (id.startsWith('3p') ? 'Claude and GPT models' : 'Gemini Models'),
            w: q.w || (id.endsWith('weekly') ? 'weekly' : '5h'),
            used: expired ? 0 : q.l,
            remaining: expired ? 1 : r4(1 - q.l),
            reset: expired ? 0 : reset,
            at: q.t || 0,
            source: 'history',
          });
        }
      }
      if (byId.size) break;
    }
  }

  // 2) 用 real_quota_cache.json（antigravity-cli-statusline 缓存）覆盖更鲜活的数据
  for (const b of parseQuotaFromRealCache(realCache, now)) {
    const prev = byId.get(b.id);
    if (!prev || (b.at || 0) >= (prev.at || 0)) {
      byId.set(b.id, { ...b, source: 'real_cache' });
    }
  }

  // 3) 用本插件自己的 cli quota-cache 覆盖更鲜活的数据
  if (cliCache && Array.isArray(cliCache.buckets)) {
    for (const b of cliCache.buckets) {
      const prev = byId.get(b.id);
      if (!prev || (cliCache.at || 0) >= (prev.at || 0)) {
        byId.set(b.id, { ...b, at: cliCache.at || now, source: 'cli_cache' });
      }
    }
  }

  // 4) 最高优先级：agy-cli stdin 实时传来的 meta.quota
  if (metaBuckets.length) {
    for (const b of metaBuckets) {
      byId.set(b.id, { ...b, at: now, source: 'meta' });
    }
    if (!readonly) {
      // 写入 CLI 自己的 quota-cache
      try {
        writeFileSafe(
          CLI_QUOTA_CACHE_FILE,
          JSON.stringify({
            at: now,
            email: maskEmail(meta?.email || meta?.account?.email || ''),
            key: curKey,
            planTier: meta?.plan_tier || meta?.account?.plan_tier || '',
            buckets: [...byId.values()],
          })
        );
      } catch {}

      // 节流（每 3 分钟一次）：若桌面版不在线，安全追加周额度采样到共享 quota-samples.json，并更新 usage-history.json
      const lastSampleAt = cliCache?.lastSharedSampleAt || 0;
      if (curKey && now - lastSampleAt >= 180e3) {
        const desktopRunning = await isDesktopPackRunning(60);
        if (!desktopRunning) {
          try {
            recordSharedQuotaSample(curKey, metaBuckets, now, meta);
            writeFileSafe(
              CLI_QUOTA_CACHE_FILE,
              JSON.stringify({
                at: now,
                lastSharedSampleAt: now,
                email: maskEmail(meta?.email || meta?.account?.email || ''),
                key: curKey,
                planTier: meta?.plan_tier || meta?.account?.plan_tier || '',
                buckets: [...byId.values()],
              })
            );
          } catch {}
        }
      }
    }
  }

  const samples = readJsonSafe(SAMPLES_FILE, null);
  const sampleList = (curKey && samples?.a?.[curKey]) || [];
  const estimates = computeWeeklyEstimate(sampleList, now);

  const buckets = [...byId.values()].map((b) => {
    let paceDelta = null;
    if (!b.countOnly && typeof b.used === 'number' && b.w === 'weekly' && b.reset > now) {
      const elapsed = 1 - Math.max(0, Math.min(1, (b.reset - now) / WEEK_MS));
      paceDelta = Math.round((b.used - elapsed) * 100);
    }
    return {
      ...b,
      paceDelta,
      estimate: b.countOnly ? null : estimates[b.id] || null,
    };
  });

  const acctInfo =
    (curKey && history?.accts?.[curKey]) ||
    (cliCache?.email ? { m: cliCache.email, t: cliCache.planTier || '' } : null);

  return {
    accountKey: curKey,
    account: acctInfo,
    buckets,
    estimates,
  };
}

function recordSharedQuotaSample(key, buckets, now, meta) {
  // 1) quota-samples.json
  const sm = readJsonSafe(SAMPLES_FILE, null) || { v: 1, a: {} };
  if (!sm.a || typeof sm.a !== 'object') sm.a = {};
  const list = sm.a[key] || (sm.a[key] = []);
  for (const b of buckets) {
    if (!b.countOnly && typeof b.used === 'number' && b.w === 'weekly' && b.reset > 0) {
      list.push([now, b.id, r4(b.used), b.reset]);
    }
  }
  const cut = now - SAMPLES_KEEP_MS;
  while (list.length && list[0][0] < cut) list.shift();
  writeFileSafe(SAMPLES_FILE, JSON.stringify(sm));

  // 2) usage-history.json 的 qa 字段
  const hist = readJsonSafe(HISTORY_FILE, null);
  if (!hist || typeof hist !== 'object' || !hist.days) return;
  const today = dayOf(now);
  const rec = hist.days[today] || (hist.days[today] = {});
  if (!rec.qa) rec.qa = {};
  const qs = rec.qa[key] || (rec.qa[key] = {});
  const prevOf = (id) => {
    const prevDays = Object.keys(hist.days).filter((d) => d < today).sort().reverse();
    for (const d of prevDays) {
      const q = hist.days[d]?.qa?.[key]?.[id];
      if (q) return q;
    }
    return null;
  };
  if (!Array.isArray(hist.resets)) hist.resets = [];
  if (!Array.isArray(hist.cycles)) hist.cycles = [];
  noteQuota(qs, buckets, prevOf, now, (b, ev) => {
    recordReset({ resets: hist.resets, cycles: hist.cycles }, key, b, now, ev);
  });
  if (meta?.email || meta?.account?.email) {
    if (!hist.accts) hist.accts = {};
    const m = maskEmail(meta?.email || meta?.account?.email);
    const t = String(meta?.plan_tier || meta?.account?.plan_tier || '').slice(0, 60);
    hist.accts[key] = {
      first: hist.accts[key]?.first || today,
      m: m || hist.accts[key]?.m || '',
      t: t || hist.accts[key]?.t || '',
      last: today,
    };
    hist.cur = key;
  }
  writeFileSafe(HISTORY_FILE, JSON.stringify(hist));
}
