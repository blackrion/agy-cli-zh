// 额度记录与周期预估（100% 兼容 agy-zh-pack lib/quota.mjs 算法）
export const r4 = (x) => Math.round(x * 1e4) / 1e4;
export const samePeriod = (r1, r2) => Math.abs((+r1 || 0) - (+r2 || 0)) < 3600e3;
export const QUOTA_SEGS = 8;
export const BLIP_USE = 1e-3;
export const WEEK_MS = 7 * 86400e3;
export const FIVE_H_MS = 5 * 3600e3;

const segUse = (x) => Math.max(0, (+x[2] || 0) - (+x[1] || 0));
const segSum = (q) => (+q.c0 || 0) + (Array.isArray(q.p) ? q.p.reduce((t, x) => t + segUse(x), 0) : 0);
const isEarly = (oldReset, oldUsed, at) => (+oldUsed || 0) > 0 && (+oldReset || 0) - at > 3600e3;

export function noteQuota(qs, buckets, prev, at, onReset) {
  at = +at || Date.now();
  for (const b of buckets) {
    if (b.countOnly || typeof b.used !== 'number' || !Number.isFinite(b.used)) continue;
    let q = qs[b.id];
    if (!q) {
      const p = prev ? prev(b.id) : null;
      let s = b.used;
      if (p) {
        const back = samePeriod(p.r, b.reset)
          ? null
          : (Array.isArray(p.p) ? p.p : []).find((x) => samePeriod(x[0], b.reset));
        if (samePeriod(p.r, b.reset)) s = +p.l || 0;
        else if (back) {
          s = +back[2] || 0;
          if (onReset && segUse([p.r, p.s, p.l]) < BLIP_USE) {
            onReset(b, { was: +p.r, from: +p.l || 0, after: +p.t || 0, early: false, back: true, blip: true });
          }
        } else {
          s = 0;
          if (onReset) {
            onReset(b, { was: +p.r, from: +p.l || 0, after: +p.t || 0, early: isEarly(p.r, p.l, at), back: false });
          }
        }
      }
      q = qs[b.id] = { n: b.name, w: b.w, l: r4(b.used), m: r4(b.used), r: b.reset, s: r4(s), c: 0, p: [] };
    } else {
      if (q.s === undefined) {
        q.s = r4(Math.max(0, (+q.l || 0) - (+q.u || 0)));
        q.c = 0;
      }
      if (!Array.isArray(q.p)) {
        q.p = [];
        q.c0 = r4(+q.c || 0);
      }
      if (!samePeriod(q.r, b.reset)) {
        const cur = [q.r, +q.s || 0, +q.l || 0];
        const i = q.p.findIndex((x) => samePeriod(x[0], b.reset));
        if (i >= 0) {
          const back = q.p.splice(i, 1)[0];
          const blip = segUse(cur) < BLIP_USE;
          if (!blip) q.p.push(cur);
          q.s = +back[1] || 0;
          if (onReset) onReset(b, { was: cur[0], from: cur[2], after: +q.t || 0, early: false, back: true, blip });
        } else {
          q.p.push(cur);
          q.s = 0;
          if (onReset) {
            onReset(b, { was: cur[0], from: cur[2], after: +q.t || 0, early: isEarly(cur[0], cur[2], at), back: false });
          }
        }
        while (q.p.length > QUOTA_SEGS) q.c0 = r4((+q.c0 || 0) + segUse(q.p.shift()));
      }
    }
    q.l = r4(b.used);
    q.c = r4(segSum(q));
    q.u = r4(q.c + Math.max(0, q.l - (+q.s || 0)));
    q.m = r4(Math.max(+q.m || 0, b.used));
    q.r = b.reset;
    q.t = at;
    if (b.name) q.n = b.name;
    if (b.w) q.w = b.w;
  }
}

const lastIndex = (list, f) => {
  for (let i = list.length - 1; i >= 0; i--) if (f(list[i])) return i;
  return -1;
};

export function noteResetEvent(list, key, b, at, ev) {
  if (b.w !== 'weekly') return null;
  const old = list.find((e) => e.k === key && e.id === b.id && samePeriod(e.was, ev.was));
  if (old) {
    if (ev.back) {
      old.from = r4(Math.max(+old.from || 0, +ev.from || 0));
      old.flips = (+old.flips || 0) + 1;
    }
    return null;
  }
  if (ev.back || !ev.early) return null;
  const e = { k: key, id: b.id, n: b.name || '', w: b.w, at, after: +ev.after || 0, from: r4(+ev.from || 0), was: +ev.was };
  list.push(e);
  return e;
}

export function noteCycleEnd(list, key, b, at, ev) {
  if (b.w !== 'weekly' || !(+ev.was > 0)) return null;
  const old = list.find((e) => e.k === key && e.id === b.id && samePeriod(e.start + WEEK_MS, ev.was));
  if (old) {
    if (ev.back) old.used = r4(Math.max(+old.used || 0, +ev.from || 0));
    return null;
  }
  if (ev.back || !(+ev.from > 0)) return null;
  const e = {
    k: key,
    id: b.id,
    n: b.name || '',
    start: +ev.was - WEEK_MS,
    end: ev.early ? at : Math.min(+ev.was, at),
    used: r4(+ev.from),
    early: !!ev.early,
  };
  list.push(e);
  return e;
}

export function recordReset(lists, key, b, at, ev) {
  if (ev.blip) {
    const ei = lastIndex(lists.resets, (e) => e.k === key && e.id === b.id && samePeriod(e.was, b.reset));
    const event = ei >= 0 ? lists.resets.splice(ei, 1)[0] : null;
    const ci = lastIndex(lists.cycles, (e) => e.k === key && e.id === b.id && samePeriod(e.start + WEEK_MS, b.reset));
    const cycle = ci >= 0 ? lists.cycles.splice(ci, 1)[0] : null;
    if (event || cycle) return { undone: true, event, cycle };
  }
  return {
    undone: false,
    event: noteResetEvent(lists.resets, key, b, at, ev),
    cycle: noteCycleEnd(lists.cycles, key, b, at, ev),
  };
}

/**
 * 基于 quota-samples.json 列表推算每个周额度桶的期末预估（与 agy-zh-pack weeklyEstimate 一致）
 */
export function computeWeeklyEstimate(sampleList, now = Date.now()) {
  if (!Array.isArray(sampleList) || !sampleList.length) return {};
  const out = {};
  const last = {};
  for (const x of sampleList) {
    if (Array.isArray(x) && x.length >= 4) last[x[1]] = x;
  }
  for (const [id, x] of Object.entries(last)) {
    const [at, , used, reset] = x;
    if (!(reset > now) || now - at > 24 * 3600e3) continue;
    const start = reset - WEEK_MS;
    const elapsed = Math.max(1, at - start);
    const left = reset - at;
    const e = {
      id,
      used,
      reset,
      at,
      elapsedH: r4(elapsed / 3600e3),
      elapsedFrac: r4(Math.max(0, Math.min(1, elapsed / WEEK_MS))),
      paceDelta: r4(used - Math.max(0, Math.min(1, elapsed / WEEK_MS))),
      projWeek: r4(used + (used / elapsed) * left),
    };
    let ref = null;
    for (const y of sampleList) {
      if (y[1] !== id || !samePeriod(y[3], reset) || at - y[0] < 6 * 3600e3) continue;
      if (!ref || Math.abs(at - y[0] - 86400e3) < Math.abs(at - ref[0] - 86400e3)) ref = y;
    }
    if (ref) {
      const rate = Math.max(0, used - ref[2]) / (at - ref[0]);
      e.spanH = r4((at - ref[0]) / 3600e3);
      e.proj24 = r4(used + rate * left);
      if (rate > 0 && e.proj24 > 1) e.fullAt24 = Math.round(at + (1 - used) / rate);
    }
    if (e.projWeek > 1 && used > 0) {
      e.fullAtWeek = Math.round(at + (1 - used) / (used / elapsed));
    }
    out[id] = e;
  }
  return out;
}

/**
 * 解析 agy-cli stdin 的 meta.quota 与本地缓存，生成统一格式的桶列表
 * 兼容 agy 1.5.28+：缺失 remaining_fraction 时不再误判为 0（已用 100%），并支持计次桶 remaining_amount
 */
export function parseQuotaFromMeta(meta, now = Date.now()) {
  if (!meta?.quota || typeof meta.quota !== 'object') return [];
  const buckets = [];
  for (const [rawKey, b] of Object.entries(meta.quota)) {
    if (!b || b.disabled) continue;

    const resetSec = b.reset_in_seconds ?? b.resetInSeconds;
    const rawReset = b.reset_time ?? b.resetTime;
    let resetMs = 0;
    if (rawReset) {
      const parsed = Date.parse(rawReset);
      if (parsed > 0) resetMs = parsed;
    }
    if (!resetMs && resetSec != null && Number.isFinite(Number(resetSec))) {
      resetMs = now + Number(resetSec) * 1000;
    }

    const lower = rawKey.toLowerCase();
    const isShortSuffix = /-(5h|3h|hourly|shortterm)$/.test(lower);
    const isWeekly =
      b.window === 'weekly' ||
      b.windowVal === 'weekly' ||
      lower.endsWith('-weekly') ||
      ((lower.includes('argon') || lower.endsWith('-wtu')) && !isShortSuffix);

    const fam = lower.startsWith('3p') || lower.includes('claude') || lower.includes('gpt') ? '3p' : 'gemini';
    const id = `${fam}-${isWeekly ? 'weekly' : '5h'}`;
    const name = fam === 'gemini' ? 'Gemini Models' : 'Claude and GPT models';

    let rem = b.remaining_fraction ?? b.remainingFraction ?? b.remaining;
    if (rem === undefined || rem === null) {
      // agy 1.5.28+: 计次型额度桶提供 remaining_amount；若两者均省略代表数据暂缺，不可当成 0% 剩余
      const remAmt = b.remaining_amount ?? b.remainingAmount;
      if (remAmt !== undefined && remAmt !== null && Number.isFinite(Number(remAmt))) {
        const amount = Math.max(0, Math.round(Number(remAmt)));
        const existing = buckets.find((x) => x.id === id);
        if (!existing) {
          buckets.push({
            id,
            rawId: rawKey,
            fam,
            name,
            w: isWeekly ? 'weekly' : '5h',
            used: null,
            remaining: null,
            countOnly: true,
            remainingAmount: amount,
            reset: resetMs,
          });
        } else if (existing.countOnly && amount < existing.remainingAmount) {
          existing.remainingAmount = amount;
          if (resetMs > 0) existing.reset = resetMs;
        }
      }
      continue;
    }

    rem = Number(rem);
    if (!Number.isFinite(rem)) continue;
    if (rem > 1) rem = rem / 100;
    rem = Math.max(0, Math.min(1, rem));
    const used = r4(1 - rem);

    // 同 id 若出现多个桶，取已用比例更高（更紧）的那个（百分比桶优先覆盖计次兜底）
    const existing = buckets.find((x) => x.id === id);
    if (!existing) {
      buckets.push({ id, rawId: rawKey, fam, name, w: isWeekly ? 'weekly' : '5h', used, remaining: r4(rem), reset: resetMs });
    } else if (existing.countOnly || used > existing.used) {
      existing.used = used;
      existing.remaining = r4(rem);
      existing.countOnly = false;
      delete existing.remainingAmount;
      if (resetMs > 0) existing.reset = resetMs;
    }
  }
  return buckets;
}

/**
 * 解析 `agy usage --json`（1.5.22+）输出为统一格式的桶列表
 */
export function parseQuotaFromUsageJson(payload, now = Date.now()) {
  const groups = payload?.command?.data?.groups || payload?.data?.groups || payload?.groups;
  if (!Array.isArray(groups) || !groups.length) return [];
  const quotaMap = {};
  for (const grp of groups) {
    const gName = String(grp?.name || '');
    for (const b of grp?.buckets || []) {
      if (!b || b.disabled) continue;
      const key = b.id || `${/claude|gpt|3p/i.test(gName) ? '3p' : 'gemini'}-${b.window === 'weekly' ? 'weekly' : '5h'}`;
      quotaMap[key] = {
        remaining_fraction: b.remaining_fraction,
        remaining_amount: b.remaining_amount,
        reset_time: b.reset_time,
        reset_in_seconds: b.reset_in_seconds,
        window: b.window,
        disabled: b.disabled,
      };
    }
  }
  return parseQuotaFromMeta({ quota: quotaMap }, now);
}

/**
 * 解析 ~/.gemini/tmp/real_quota_cache.json 兜底额度
 */
export function parseQuotaFromRealCache(cache, now = Date.now()) {
  if (!cache || typeof cache !== 'object') return [];
  const out = [];
  const pushPool = (map, isWeekly) => {
    for (const [pool, entry] of Object.entries(map || {})) {
      if (!entry || typeof entry.remaining_percentage !== 'number') continue;
      const fam = /3p|claude|gpt/i.test(pool) ? '3p' : 'gemini';
      const id = `${fam}-${isWeekly ? 'weekly' : '5h'}`;
      const rem = Math.max(0, Math.min(1, entry.remaining_percentage / 100));
      const used = r4(1 - rem);
      const reset = entry.reset_time ? Date.parse(entry.reset_time) || 0 : 0;
      const existing = out.find((x) => x.id === id);
      if (!existing) {
        out.push({
          id,
          fam,
          name: fam === 'gemini' ? 'Gemini Models' : 'Claude and GPT models',
          w: isWeekly ? 'weekly' : '5h',
          used,
          remaining: r4(rem),
          reset,
          at: cache.updatedAt || now,
        });
      } else if (used > existing.used) {
        existing.used = used;
        existing.remaining = r4(rem);
        if (reset > 0) existing.reset = reset;
      }
    }
  };
  pushPool(cache.shortTerm, false);
  pushPool(cache.weekly, true);
  return out;
}

export function maskEmail(email) {
  const m = /^([^@]+)@(.+)$/.exec(String(email || '').trim());
  if (!m) return '';
  const u = m[1];
  return `${u.length >= 6 ? `${u.slice(0, 2)}***${u.slice(-2)}` : `${u.slice(0, 1)}***`}@${m[2]}`;
}

export function fnvHash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function accountKey(email) {
  const s = String(email || '').trim().toLowerCase();
  return s ? fnvHash(s) : '';
}
