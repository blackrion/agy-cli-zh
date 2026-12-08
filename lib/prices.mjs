import { REMOTE_PRICES_FILE, readJsonSafe } from './paths.mjs';

// 换价时间按美国太平洋时间零点（UTC 08:00），与 agy-zh-pack 保持 100% 一致
const PT0 = (d) => Date.parse(`${d}T08:00:00Z`);

const P_CA = [
  [PT0('2026-12-01'), { in: 2, cache: 0.1, out: 10 }],
  [Infinity, { in: 4, cache: 0.2, out: 20 }],
];
const P_NE = [[Infinity, { in: 3, cache: 0.15, out: 15 }]];
const P_H = [[Infinity, { in: 1.5, cache: 0.075, out: 7.5 }]];
const P_F38 = [
  [PT0('2027-01-01'), { in: 0.75, cache: 0.075, out: 3.75 }],
  [Infinity, { in: 1.5, cache: 0.15, out: 7.5 }],
];

// 内置定价规则（与 agy-zh-pack statusbar.js 完全对齐）
export const BUILTIN_PRICES = [
  { re: /orchestrator-neon/i, name: 'Neon', note: 'Orchestrator (Neon) 规划调用，按 Gemini 4 Neon 计价', k: 'gemini-4-neon', t: P_NE },
  { re: /orchestrator-argon/i, name: 'Argon', note: 'Orchestrator (Argon) 规划调用，按 Gemini 4 Argon 计价', k: 'gemini-4-argon', t: P_CA },
  { re: /orchestrator/i, name: 'Carbon', note: 'Orchestrator 规划调用，按 Gemini 4 Carbon 计价', k: 'gemini-4-carbon', t: P_CA },
  { re: /flash-worker/i, name: 'Hydrogen', note: '执行模型 gemini-flash-worker-agy，按 Gemini 4 Hydrogen 计价', k: 'gemini-4-hydrogen', t: P_H },
  { re: /gemini-4-neon/i, name: 'Neon', k: 'gemini-4-neon', t: P_NE },
  { re: /gemini-4-carbon/i, name: 'Carbon', k: 'gemini-4-carbon', t: P_CA },
  { re: /gemini-4-argon/i, name: 'Argon', k: 'gemini-4-argon', t: P_CA },
  { re: /gemini-4-hydrogen-tiered/i, name: 'Hydrogen', note: '按 Gemini 4 Hydrogen 标准价估算', k: 'gemini-4-hydrogen', t: P_H },
  { re: /gemini-4-hydrogen/i, name: 'Hydrogen', k: 'gemini-4-hydrogen', t: P_H },
  { re: /gemini-3[.-]8-flash/i, name: '3.8 Flash', k: 'gemini-3.8-flash', t: P_F38 },
  { re: /gemini-3[.-]6-flash/i, name: '3.6 Flash', k: 'gemini-3.6-flash', t: P_F38 },
  { re: /gemini-3[.-]5-flash-lite/i, name: '3.5 Flash-Lite', k: 'gemini-3.5-flash-lite', t: [[Infinity, { in: 0.3, cache: 0.03, out: 2.5 }]] },
  { re: /claude-opus-5[.-]5/i, name: 'Opus 5.5', k: 'claude-opus-5-5', t: [[Infinity, { in: 4, cache: 0.2, cw: 5, out: 20 }]] },
  { re: /claude-sonnet-5[.-]5/i, name: 'Sonnet 5.5', k: 'claude-sonnet-5-5', t: [[Infinity, { in: 2, cache: 0.1, cw: 2.5, out: 10 }]] },
  { re: /claude-opus-5(?![.-]?\d)/i, name: 'Opus 5', k: 'claude-opus-5', t: [[Infinity, { in: 5, cache: 0.5, cw: 6.25, out: 25 }]] },
  { re: /claude-sonnet-5(?![.-]?\d)/i, name: 'Sonnet 5', k: 'claude-sonnet-5', t: [[Infinity, { in: 2, cache: 0.2, cw: 2.5, out: 10 }]] },
  { re: /claude-opus-4[.-][678]/i, name: 'Opus 4.x', k: 'claude-opus-4-6', t: [[Infinity, { in: 5, cache: 0.5, cw: 6.25, out: 25 }]] },
  { re: /claude-sonnet-4[.-]6/i, name: 'Sonnet 4.6', k: 'claude-sonnet-4-6', t: [[Infinity, { in: 3, cache: 0.3, cw: 3.75, out: 15 }]] },
  { re: /claude-haiku-4[.-]5/i, name: 'Haiku 4.5', k: 'claude-haiku-4-5', t: [[Infinity, { in: 1, cache: 0.1, cw: 1.25, out: 5 }]] },
];

export function validateRemotePrices(j) {
  if (!j || typeof j !== 'object' || j.schema !== 1 || !j.models || typeof j.models !== 'object') return false;
  const entries = Object.entries(j.models);
  if (entries.length < 3 || entries.length > 200) return false;
  for (const [, m] of entries) {
    if (!m || !Array.isArray(m.t) || !m.t.length) return false;
    for (const tier of m.t) {
      if (!Array.isArray(tier) || tier.length < 2) return false;
      const [until, p] = tier;
      if (until !== null && typeof until !== 'string') return false;
      if (!p || typeof p.in !== 'number' || typeof p.cache !== 'number' || typeof p.out !== 'number') return false;
    }
  }
  return true;
}

export function buildPriceRules(remotePrices = null) {
  if (!validateRemotePrices(remotePrices)) {
    return { rules: BUILTIN_PRICES, source: { online: false, updated: '' } };
  }
  const conv = (t) => t.map(([u, p]) => [u ? PT0(u) : Infinity, p]);
  const known = new Set(BUILTIN_PRICES.map((r) => r.k));
  const extra = [];
  for (const [id, e] of Object.entries(remotePrices.models)) {
    if (known.has(id) || !Array.isArray(e.t)) continue;
    const pat = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/(\d)\\?[.-](?=\d)/g, '$1[.-]');
    try {
      extra.push({
        re: new RegExp(`${pat}(?![.-]?\\d)`, 'i'),
        name: String(e.title || id).replace(/^Gemini (4 )?/, '').replace(/^Claude /, ''),
        k: id,
        note: `在线价格表：${e.title || id}`,
        t: conv(e.t),
      });
    } catch {}
  }
  const merged = BUILTIN_PRICES.map((r) =>
    remotePrices.models[r.k] && Array.isArray(remotePrices.models[r.k].t)
      ? { ...r, t: conv(remotePrices.models[r.k].t) }
      : r
  );
  return {
    rules: [...merged, ...extra],
    source: { online: true, updated: String(remotePrices.updated || '') },
  };
}

let cachedPricePack = null;
export function loadPricePack(forceReload = false) {
  if (cachedPricePack && !forceReload) return cachedPricePack;
  const remote = readJsonSafe(REMOTE_PRICES_FILE, null);
  cachedPricePack = buildPriceRules(remote);
  return cachedPricePack;
}

export function priceFor(names, at = 0, rules = loadPricePack().rules) {
  const text = String(names || '');
  const when = at > 0 ? at : Date.now();
  for (const r of rules) {
    if (!r.re.test(text)) continue;
    const tier = r.t.find((x) => when < x[0]) || r.t[r.t.length - 1];
    return { name: r.name, key: r.k, note: r.note || '', p: tier[1] };
  }
  return null;
}

export function calcCallCost(usage, names, at = 0, rules = loadPricePack().rules) {
  if (!usage) return null;
  const inp = Number(usage.inputTokens ?? usage.inp ?? 0) || 0;
  const cr = Number(usage.cacheReadTokens ?? usage.cr ?? 0) || 0;
  const cw = Number(usage.cacheWriteTokens ?? usage.cw ?? 0) || 0;
  const out = Math.max(
    Number(usage.outputTokens ?? usage.out ?? 0) || 0,
    (Number(usage.thinkingOutputTokens || 0) || 0) + (Number(usage.responseOutputTokens || 0) || 0)
  );
  const pr = priceFor(names, at, rules);
  if (!pr) return { usd: null, inp, cr, cw, out, pr: null };
  const p = pr.p;
  const parts = {
    in: (inp * p.in) / 1e6,
    cache: (cr * p.cache) / 1e6,
    cw: (cw * (p.cw != null ? p.cw : p.in)) / 1e6,
    out: (out * p.out) / 1e6,
  };
  return {
    usd: parts.in + parts.cache + parts.cw + parts.out,
    parts,
    pr,
    inp,
    cr,
    cw,
    out,
  };
}

/**
 * 将按模型汇总的 raw 对象 { modelName: [calls, inp, cr, cw, out] } 按给定日期中点折算为美元和分组模型明细
 */
export function priceRawMap(raw, dayStr, rules = loadPricePack().rules) {
  const at = dayStr ? Date.parse(`${dayStr}T12:00:00Z`) : Date.now();
  let totalUsd = 0;
  let totalCalls = 0;
  const models = {};
  for (const [modelName, arr] of Object.entries(raw || {})) {
    if (!Array.isArray(arr) || arr.length < 5) continue;
    const [calls, inp, cr, cw, out] = arr.map((x) => Number(x) || 0);
    totalCalls += calls;
    const cc = calcCallCost({ inp, cr, cw, out }, modelName, at, rules);
    const label = (cc && cc.pr && cc.pr.name) || modelName;
    const usd = cc && cc.usd != null ? cc.usd : 0;
    totalUsd += usd;
    if (!models[label]) models[label] = [0, 0, 0, 0, 0, 0];
    models[label][0] += usd;
    models[label][1] += calls;
    models[label][2] += inp;
    models[label][3] += cr;
    models[label][4] += cw;
    models[label][5] += out;
  }
  return { usd: totalUsd, calls: totalCalls, models };
}

export const COSTLY_USD = 0.5;
export const MISS_MIN_TOK = 20000;
export const MISS_IDLE_MS = 60000;

export const MISS_CAUSE = {
  user: ['your pause', '用户间隔超过 1 分钟'],
  turn: ['agent pause', '单轮中间等待超过 1 分钟'],
  wait: ['pause', '间隔超过 1 分钟才发起下次请求'],
  compact: ['compaction', '上下文被压缩或截短'],
  model: ['model switch', '切换模型导致缓存为空'],
  other: ['other', '间隔 <1 分钟仍未命中（服务端缓存未命中或前缀变动）'],
};

/**
 * 分析一组按时间排序的调用中的缓存未命中多花费用（完全复刻 agy-zh-pack missScan）
 */
export function scanCacheMisses(calls, rules = loadPricePack().rules) {
  const out = calls.map(() => null);
  const lastByModel = new Map();
  let lastBig = -1;
  calls.forEach((c, i) => {
    const cc = c.cc || calcCallCost({ inp: c.inp, cr: c.cr, cw: c.cw, out: c.out }, `${c.model || ''} ${c.displayName || ''}`, c.at, rules);
    if (!cc || !cc.pr) return;
    const name = cc.pr.name;
    const prompt = cc.inp + cc.cr + cc.cw;
    let bi = lastByModel.has(name) ? lastByModel.get(name) : -1;
    let cause = '';
    if (bi < 0 && lastBig >= 0) {
      bi = lastBig;
      cause = 'model';
    }
    if (bi >= 0) {
      const b = calls[bi];
      const bc = b.cc || calcCallCost({ inp: b.inp, cr: b.cr, cw: b.cw, out: b.out }, `${b.model || ''} ${b.displayName || ''}`, b.at, rules);
      if (bc && bc.pr) {
        const prevPrompt = bc.inp + bc.cr + bc.cw;
        const missedTok = Math.max(0, Math.min(prevPrompt, prompt) - cc.cr);
        if (missedTok >= MISS_MIN_TOK) {
          const idle = Math.max(0, c.at - b.at - ((Number(b.ttft) || 0) + (Number(b.stream) || 0)) * 1000);
          if (!cause) {
            if (prompt < 0.6 * prevPrompt) cause = 'compact';
            else if (idle >= MISS_IDLE_MS) cause = 'wait';
            else cause = 'other';
          }
          const p = cc.pr.p;
          const fullRate =
            cc.inp + cc.cw > 0
              ? (cc.inp * p.in + cc.cw * (p.cw != null ? p.cw : p.in)) / (cc.inp + cc.cw)
              : p.in;
          out[i] = {
            tok: missedTok,
            usd: (missedTok * Math.max(0, fullRate - p.cache)) / 1e6,
            cause,
            idle,
            from: bc.pr.name,
          };
        }
      }
    }
    if (prompt >= MISS_MIN_TOK) {
      lastByModel.set(name, i);
      lastBig = i;
    }
  });
  return out;
}

const USD_INT = new Intl.NumberFormat('en-US');

export function fmtUsd(v) {
  const x = Number(v) || 0;
  if (x < 0.00005) return '$0.00';
  if (x < 0.01) return '<$0.01';
  if (x < 99.995) return `$${x.toFixed(2)}`;
  return `$${USD_INT.format(Math.round(x))}`;
}

export function fmtUsdFine(v) {
  const x = Number(v) || 0;
  if (x < 0.00005) return '$0';
  return `$${x < 0.01 ? x.toFixed(4) : x < 1 ? x.toFixed(3) : x.toFixed(2)}`;
}

export function fmtTokens(n) {
  const x = Number(n) || 0;
  if (x >= 1e9) return `${(x / 1e9).toFixed(2)}B`;
  if (x >= 1e6) return `${(x / 1e6).toFixed(x >= 10e6 ? 1 : 2)}M`;
  if (x >= 1e3) return `${(x / 1e3).toFixed(x >= 100e3 ? 0 : 1)}k`;
  return String(Math.round(x));
}

/**
 * 检查接口返回模型名是否与界面模型名一致（完全复刻 agy-zh-pack sameModel）
 */
export function sameModel(label, apiName) {
  if (!label || !apiName || !/^(gemini|claude)\b/i.test(label)) return null;
  const base = label
    .replace(/\s*\([^)]*\)\s*$/, '')
    .toLowerCase()
    .trim()
    .replace(/[\s.]+/g, '-');
  const norm = String(apiName).toLowerCase().trim().replace(/\./g, '-');
  const m = /\(([^)]+)\)\s*$/.exec(label);
  return norm === base || (!!m && norm === `${base}-${m[1].toLowerCase().trim().replace(/\s+/g, '-')}`);
}

export function modelGroupOf(nameOrId) {
  const s = String(nameOrId || '').toLowerCase();
  if (!s || /gemini|orchestrator|argon|carbon|neon|hydrogen|flash/.test(s)) return 'gemini';
  return '3p';
}
