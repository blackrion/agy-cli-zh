import {
  buildMergedLedger,
  getConversationTreeStats,
  getDayCallsDetail,
  getSpeedAnalytics,
  resolveAndRecordQuota,
} from './ledger.mjs';
import { listConvDbs, dbEffectiveMtime } from './pb-sqlite.mjs';
import { CLI_CONV_DIR } from './paths.mjs';
import {
  BAR_ITEMS,
  BAR_ITEM_META,
  BAR_STYLES,
  FILL_STYLES,
  GLYPH_SETS,
  GLYPH_TIERS,
  ICON_KEYS,
  PALETTES,
  PRESETS,
  SKINS,
  displayWidth,
  fg,
  readCliConfig,
  readLookConfig,
  resolveGlyphs,
  resolvePaletteColors,
} from './palettes.mjs';
import { MISS_CAUSE, fmtTokens, fmtUsd, fmtUsdFine } from './prices.mjs';
import { renderStatusLine } from './statusline.mjs';

function padRight(str, width) {
  const w = displayWidth(str);
  return w >= width ? str : str + ' '.repeat(width - w);
}

function padLeft(str, width) {
  const w = displayWidth(str);
  return w >= width ? str : ' '.repeat(width - w) + str;
}

function fmtDateTime(ms) {
  if (!(ms > 0)) return '-';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtTime(ms) {
  if (!(ms > 0)) return '-';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function fmtCountdown(ms) {
  const diff = Math.max(0, ms - Date.now());
  const mins = Math.round(diff / 60000);
  if (mins >= 1440) {
    const days = Math.floor(mins / 1440);
    const hrs = Math.floor((mins % 1440) / 60);
    return `${days}天${hrs}小时`;
  }
  if (mins >= 60) {
    return `${Math.floor(mins / 60)}小时${mins % 60}分`;
  }
  return `${mins}分钟`;
}

function makeBar(frac, width, fillHex, offHex, colorOn) {
  const f = Math.max(0, Math.min(1, Number(frac) || 0));
  const n = Math.round(f * width);
  return fg(fillHex, '█'.repeat(n), colorOn) + fg(offHex, '░'.repeat(Math.max(0, width - n)), colorOn);
}

function ctxColors() {
  const look = readLookConfig();
  const cliCfg = readCliConfig();
  const c = resolvePaletteColors(look, cliCfg);
  const colorOn = cliCfg.color !== false && !process.env.NO_COLOR;
  return { look, cliCfg, c, colorOn };
}

export async function printTodayView() {
  const { c, colorOn } = ctxColors();
  const ledger = buildMergedLedger({ daysLimit: 14 });
  const rec = ledger.days[ledger.today] || {
    day: ledger.today, totalUsd: 0, desktopUsd: 0, cliUsd: 0,
    totalCalls: 0, desktopCalls: 0, cliCalls: 0, totalConvs: 0, models: {},
  };
  const callsDetail = getDayCallsDetail(ledger.today);
  const quota = await resolveAndRecordQuota(null);

  const lines = [];
  lines.push(fg(c.model, `━━━ agy-cli-zh 今日用量 (${ledger.today}) ━━━`, colorOn, true));
  lines.push(
    `总花费: ${fg(c.cost, fmtUsd(rec.totalUsd), colorOn, true)}  ` +
    fg(c.muted, `(桌面 ${fmtUsd(rec.desktopUsd)} · CLI ${fmtUsd(rec.cliUsd)})`, colorOn) +
    `  │  调用: ${fg(c.text, String(rec.totalCalls), colorOn, true)} 次  │  对话: ${rec.totalConvs} 个`
  );
  if (callsDetail.missCount > 0) {
    lines.push(
      `CLI 缓存未命中: ${fg(c.warn, `${callsDetail.missCount} 次，多花约 ${fmtUsd(callsDetail.missUsd)}`, colorOn)}`
    );
  }
  lines.push(
    fg(
      c.muted,
      `价格来源: ${ledger.priceSource.online ? `在线价格表 (${ledger.priceSource.updated})` : '内置价格表'}`,
      colorOn
    )
  );

  // 按模型拆分
  const modelRows = Object.entries(rec.models || {}).sort((a, b) => b[1][0] - a[1][0]);
  if (modelRows.length) {
    lines.push('');
    lines.push(fg(c.muted, `${padRight('模型', 16)} ${padLeft('花费', 9)} ${padLeft('调用', 6)} ${padLeft('输入', 8)} ${padLeft('缓存读', 9)} ${padLeft('输出', 8)} ${padLeft('命中率', 7)}`, colorOn));
    for (const [mName, arr] of modelRows) {
      const [usd, calls, inp, cr, , out] = arr;
      const hit = cr + inp > 0 ? `${Math.round((cr / (cr + inp)) * 100)}%` : '-';
      lines.push(
        `${padRight(fg(c.model, mName, colorOn), 16)} ` +
        `${padLeft(fg(c.cost, fmtUsd(usd), colorOn), 9)} ` +
        `${padLeft(String(calls), 6)} ` +
        `${padLeft(fmtTokens(inp), 8)} ` +
        `${padLeft(fg(c.cache, fmtTokens(cr), colorOn), 9)} ` +
        `${padLeft(fmtTokens(out), 8)} ` +
        `${padLeft(hit, 7)}`
      );
    }
  }

  // 额度摘要
  if (quota.buckets.length) {
    lines.push('');
    lines.push(fg(c.muted, '当前额度:', colorOn));
    for (const b of quota.buckets) {
      const pct = Math.round(b.used * 100);
      const qColor = pct >= 90 ? c.crit : pct >= 70 ? c.warn : b.w === 'weekly' ? c.quotaw : c.quota;
      const pace =
        b.paceDelta != null && b.paceDelta !== 0
          ? fg(b.paceDelta > 0 ? c.warn : c.run, ` ${b.paceDelta > 0 ? '↑' : '↓'}${Math.abs(b.paceDelta)}%`, colorOn)
          : '';
      const resetTxt = b.reset > Date.now() ? `重置 ${fmtDateTime(b.reset)} (${fmtCountdown(b.reset)})` : '';
      lines.push(
        `  ${padRight(b.id, 14)} ${makeBar(b.used, 14, qColor, c.cellOff, colorOn)} ` +
        `${padLeft(fg(qColor, `${pct}%`, colorOn), 4)}${pace}  ${fg(c.muted, resetTxt, colorOn)}`
      );
    }
  }

  return lines.join('\n');
}

export function printStatsView(rangeArg = '7') {
  const { c, colorOn } = ctxColors();
  const limit = rangeArg === 'all' ? 400 : Math.max(1, parseInt(rangeArg, 10) || 7);
  const ledger = buildMergedLedger({ daysLimit: Math.max(limit, 30) });

  const allDays = Object.values(ledger.days)
    .filter((d) => d.totalUsd > 0 || d.totalCalls > 0)
    .sort((a, b) => a.day.localeCompare(b.day));
  const slice = allDays.slice(-limit);

  const lines = [];
  lines.push(fg(c.model, `━━━ 每日用量统计 (最近 ${rangeArg === 'all' ? `${slice.length} 天` : `${limit} 天`}) ━━━`, colorOn, true));

  if (!slice.length) {
    lines.push(fg(c.muted, '暂无统计记录。', colorOn));
    return lines.join('\n');
  }

  const maxUsd = Math.max(0.01, ...slice.map((d) => d.totalUsd));
  let sumUsd = 0;
  let sumDesk = 0;
  let sumCli = 0;
  let sumCalls = 0;
  const aggModels = {};

  lines.push(
    fg(
      c.muted,
      `${padRight('日期', 12)} ${padRight('花费分布 (桌面+CLI)', 22)} ${padLeft('总计', 9)} ${padLeft('CLI', 8)} ${padLeft('调用', 6)}`,
      colorOn
    )
  );

  for (const d of slice) {
    sumUsd += d.totalUsd;
    sumDesk += d.desktopUsd;
    sumCli += d.cliUsd;
    sumCalls += d.totalCalls;
    for (const [m, arr] of Object.entries(d.models || {})) {
      const x = aggModels[m] || (aggModels[m] = [0, 0, 0, 0, 0, 0]);
      for (let i = 0; i < 6; i++) x[i] += arr[i];
    }
    const barW = 20;
    const totalN = Math.round((d.totalUsd / maxUsd) * barW);
    const cliN = d.totalUsd > 0 ? Math.round((d.cliUsd / d.totalUsd) * totalN) : 0;
    const deskN = Math.max(0, totalN - cliN);
    const bar =
      fg(c.cost, '█'.repeat(deskN), colorOn) +
      fg(c.cache, '█'.repeat(cliN), colorOn) +
      fg(c.cellOff, '░'.repeat(Math.max(0, barW - totalN)), colorOn);

    lines.push(
      `${padRight(d.day, 12)} ${bar}  ` +
      `${padLeft(fg(c.cost, fmtUsd(d.totalUsd), colorOn), 9)} ` +
      `${padLeft(fg(c.cache, fmtUsd(d.cliUsd), colorOn), 8)} ` +
      `${padLeft(String(d.totalCalls), 6)}`
    );
  }

  lines.push('');
  lines.push(
    `区间合计: ${fg(c.cost, fmtUsd(sumUsd), colorOn, true)}  ` +
    fg(c.muted, `(桌面 ${fmtUsd(sumDesk)} · CLI ${fmtUsd(sumCli)} · 日均 ${fmtUsd(sumUsd / slice.length)})`, colorOn) +
    `  │  共 ${sumCalls} 次调用`
  );

  const mEntries = Object.entries(aggModels).sort((a, b) => b[1][0] - a[1][0]);
  if (mEntries.length) {
    lines.push('');
    lines.push(fg(c.muted, '按模型累计:', colorOn));
    for (const [mName, arr] of mEntries) {
      const share = sumUsd > 0 ? `${Math.round((arr[0] / sumUsd) * 100)}%` : '0%';
      lines.push(
        `  ${padRight(fg(c.model, mName, colorOn), 16)} ` +
        `${padLeft(fg(c.cost, fmtUsd(arr[0]), colorOn), 9)} (${padLeft(share, 3)})  ` +
        `${padLeft(String(arr[1]), 6)} 次  输入 ${fmtTokens(arr[2])} · 缓存 ${fmtTokens(arr[3])} · 输出 ${fmtTokens(arr[5])}`
      );
    }
  }

  return lines.join('\n');
}

export function printCallsView(dayArg, limit = 30) {
  const { c, colorOn } = ctxColors();
  const detail = getDayCallsDetail(dayArg || undefined);
  const lines = [];
  lines.push(fg(c.model, `━━━ CLI 调用明细 (${detail.day}) ━━━`, colorOn, true));
  lines.push(
    `共 ${detail.count} 次调用 · 合计 ${fg(c.cost, fmtUsd(detail.totalUsd), colorOn, true)}` +
    (detail.missCount
      ? ` · 缓存未命中 ${fg(c.warn, `${detail.missCount} 次 (+${fmtUsd(detail.missUsd)})`, colorOn)}`
      : '')
  );

  if (!detail.rows.length) {
    lines.push(fg(c.muted, '当天没有 CLI 调用记录。', colorOn));
    return lines.join('\n');
  }

  lines.push('');
  lines.push(
    fg(
      c.muted,
      `${padRight('时间', 9)} ${padRight('模型', 12)} ${padLeft('花费', 8)} ${padLeft('命中', 5)} ${padLeft('首字', 6)} ${padLeft('速度', 9)} ${padLeft('输入/输出', 13)}  对话`,
      colorOn
    )
  );
  for (const r of detail.rows.slice(0, limit)) {
    const costTxt = r.costly ? fg(c.crit, `${fmtUsdFine(r.usd)}!`, colorOn, true) : fg(c.cost, fmtUsdFine(r.usd), colorOn);
    const hitTxt = r.hit != null ? fg(r.hit < 50 ? c.warn : c.cache, `${r.hit}%`, colorOn) : '-';
    const ttftTxt = r.ttft > 0 ? `${r.ttft.toFixed(1)}s` : '-';
    const spdTxt = r.tps != null ? `${r.tps} t/s` : '-';
    const ioTxt = `${fmtTokens(r.inp + r.cr)}/${fmtTokens(r.out)}`;
    const missTag = r.miss ? fg(c.warn, ` [未命中+${fmtUsdFine(r.miss.usd)}]`, colorOn) : '';
    lines.push(
      `${padRight(fmtTime(r.at), 9)} ${padRight(r.priceModel, 12)} ${padLeft(costTxt, 8)} ` +
      `${padLeft(hitTxt, 5)} ${padLeft(ttftTxt, 6)} ${padLeft(spdTxt, 9)} ${padLeft(ioTxt, 13)}  ` +
      `${fg(c.muted, r.title.slice(0, 28), colorOn)}${missTag}`
    );
  }
  if (detail.rows.length > limit) {
    lines.push(fg(c.muted, `... 仅展示最近 ${limit} 条（共 ${detail.rows.length} 条，可用 --limit N 或 agy-zh-cli web 查看全部）`, colorOn));
  }

  if (detail.missCount > 0) {
    lines.push('');
    lines.push(fg(c.muted, '缓存未命中原因分布:', colorOn));
    for (const [cause, stat] of Object.entries(detail.missByCause).sort((a, b) => b[1].usd - a[1].usd)) {
      const desc = MISS_CAUSE[cause]?.[1] || cause;
      lines.push(`  ${padLeft(`${stat.count}次`, 6)}  ${padLeft(fg(c.warn, fmtUsd(stat.usd), colorOn), 8)}  ${desc}`);
    }
  }
  return lines.join('\n');
}

export function printSpeedView() {
  const { c, colorOn } = ctxColors();
  const data = getSpeedAnalytics(24);
  const blocks = [' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
  const lines = [];
  lines.push(fg(c.model, '━━━ 模型生成速度 (24h 趋势 & 7天基线) ━━━', colorOn, true));

  if (!data.models.length && !data.desktopModels.length) {
    lines.push(fg(c.muted, '最近 7 天暂无足够的速度样本（需输出 ≥60 tokens）。', colorOn));
    return lines.join('\n');
  }

  if (data.models.length) {
    lines.push(
      fg(
        c.muted,
        `${padRight('CLI 模型', 24)} ${padLeft('近60m', 8)} ${padLeft('7天平时', 8)} ${padLeft('TTFT', 7)} ${padLeft('p90', 7)}  24h 趋势`,
        colorOn
      )
    );
    for (const m of data.models) {
      const vals = m.pts.filter((v) => v != null);
      const maxV = Math.max(60, ...vals);
      const spark = m.pts
        .map((v) => {
          if (v == null) return fg(c.cellOff, '·', colorOn);
          const idx = Math.min(8, Math.max(1, Math.round((v / maxV) * 8)));
          const col = v < 30 ? c.crit : v < 60 ? c.warn : c.run;
          return fg(col, blocks[idx], colorOn);
        })
        .join('');
      const nowTxt = m.now != null ? fg(m.slow ? c.warn : c.run, `${m.now} t/s`, colorOn) : '-';
      const usualTxt = m.usual != null ? `${m.usual} t/s` : '-';
      lines.push(
        `${padRight(m.name.slice(0, 23), 24)} ${padLeft(nowTxt, 8)} ${padLeft(usualTxt, 8)} ` +
        `${padLeft(m.ttftMed != null ? `${m.ttftMed}s` : '-', 7)} ${padLeft(m.ttftP90 != null ? `${m.ttftP90}s` : '-', 7)}  ${spark}`
      );
    }
  }

  if (data.desktopModels.length) {
    lines.push('');
    lines.push(fg(c.muted, '桌面端 7 天速度记录 (来自共享账本):', colorOn));
    for (const m of data.desktopModels) {
      lines.push(
        `  ${padRight(m.name.slice(0, 26), 27)} 今日 ${padLeft(m.todayMed != null ? `${m.todayMed} t/s` : '-', 8)} · ` +
        `7天中位 ${padLeft(m.usual != null ? `${m.usual} t/s` : '-', 8)} · 首字 ${m.ttftMed != null ? `${m.ttftMed}s` : '-'} (${m.calls7d} 次)`
      );
    }
  }
  return lines.join('\n');
}

export async function printQuotaView({ live = false } = {}) {
  const { c, colorOn } = ctxColors();
  const q = await resolveAndRecordQuota(null, { liveFallback: true, forceLive: live });
  const ledger = buildMergedLedger({ daysLimit: 14 });
  const lines = [];
  lines.push(fg(c.model, '━━━ 额度与周期预估 ━━━', colorOn, true));
  if (q.account) {
    lines.push(`账号: ${fg(c.text, q.account.m || '-', colorOn)} ${q.account.t ? fg(c.cache, `(${q.account.t})`, colorOn) : ''}`);
  }
  if (!q.buckets.length) {
    lines.push(fg(c.muted, '暂未采集到额度数据（启动一次 agy 对话或执行 agy-zh-cli quota --live 刷新）。', colorOn));
    return lines.join('\n');
  }
  lines.push('');
  for (const b of q.buckets) {
    if (b.countOnly) {
      const amt = Number(b.remainingAmount) || 0;
      const qColor = amt <= 0 ? c.crit : amt <= 5 ? c.warn : b.w === 'weekly' ? c.quotaw : c.quota;
      lines.push(
        `${fg(qColor, b.name, colorOn, true)} [${b.w === 'weekly' ? '每周额度' : '5h 额度'}] ` +
        `${fg(qColor, `剩余 ${amt} 次`, colorOn, true)}`
      );
      if (b.reset > Date.now()) {
        lines.push(`  重置: ${fmtDateTime(b.reset)} (剩余 ${fmtCountdown(b.reset)})`);
      }
      continue;
    }
    const pct = Math.round(b.used * 100);
    const qColor = pct >= 90 ? c.crit : pct >= 70 ? c.warn : b.w === 'weekly' ? c.quotaw : c.quota;
    lines.push(
      `${fg(qColor, b.name, colorOn, true)} [${b.w === 'weekly' ? '每周额度' : '5h 额度'}] ` +
      `${makeBar(b.used, 16, qColor, c.cellOff, colorOn)} ${fg(qColor, `${pct}%`, colorOn, true)}`
    );
    if (b.reset > Date.now()) {
      const pace =
        b.paceDelta != null && b.paceDelta !== 0
          ? ` · 比匀速${b.paceDelta > 0 ? '快' : '慢'} ${Math.abs(b.paceDelta)} 个百分点`
          : '';
      lines.push(`  重置: ${fmtDateTime(b.reset)} (剩余 ${fmtCountdown(b.reset)})${pace}`);
    }
    if (b.estimate) {
      const e = b.estimate;
      const pWk = `${Math.round(Math.min(e.projWeek, 9.99) * 100)}%`;
      const p24 = e.proj24 != null ? `${Math.round(Math.min(e.proj24, 9.99) * 100)}%` : null;
      lines.push(
        `  预估到期用量: 按本周均速 → ${fg(e.projWeek > 1 ? c.crit : c.run, pWk, colorOn)}` +
        (e.fullAtWeek ? ` (约 ${fmtDateTime(e.fullAtWeek)} 用完)` : '') +
        (p24 ? ` · 按近24h速度 → ${fg(e.proj24 > 1 ? c.crit : c.run, p24, colorOn)}` : '')
      );
    }
  }

  if (ledger.resets.length) {
    lines.push('');
    lines.push(fg(c.muted, '最近提前重置事件:', colorOn));
    for (const r of ledger.resets.slice(-5).reverse()) {
      lines.push(
        `  ${fmtDateTime(r.at)} · ${r.n || r.id} 重置前已用 ${Math.round((r.from || 0) * 100)}% (原定 ${fmtDateTime(r.was)})`
      );
    }
  }
  return lines.join('\n');
}

export function printTreeView(convIdArg) {
  const { c, colorOn } = ctxColors();
  let targetId = convIdArg;
  if (!targetId) {
    // 默认找最近活跃的一个 Swarm 树根或最新对话
    const dbs = listConvDbs(CLI_CONV_DIR)
      .map((d) => ({ ...d, mt: dbEffectiveMtime(d.file) }))
      .sort((a, b) => b.mt - a.mt);
    for (const d of dbs.slice(0, 12)) {
      const t = getConversationTreeStats(d.id);
      if (t && t.subCount > 0) {
        targetId = t.rootId;
        break;
      }
    }
    if (!targetId && dbs[0]) targetId = dbs[0].id;
  }

  const lines = [];
  if (!targetId) {
    lines.push(fg(c.muted, '未找到 CLI 对话记录。', colorOn));
    return lines.join('\n');
  }

  const tree = getConversationTreeStats(targetId);
  if (!tree || !tree.members.length) {
    lines.push(fg(c.muted, `未找到对话 ${targetId} 的统计数据。`, colorOn));
    return lines.join('\n');
  }

  lines.push(fg(c.model, `━━━ Swarm / 对话树账单 (${tree.rootId.slice(0, 8)}) ━━━`, colorOn, true));
  lines.push(
    `整树合计: ${fg(c.cost, fmtUsd(tree.treeUsd), colorOn, true)}  ` +
    fg(c.muted, `(子代理 ${tree.subCount} 个合计 ${fmtUsd(tree.subUsd)})`, colorOn) +
    `  │  总调用: ${tree.treeCalls} 次`
  );
  lines.push('');
  lines.push(
    fg(
      c.muted,
      `${padRight('角色 / 对话', 32)} ${padLeft('状态', 6)} ${padLeft('花费', 9)} ${padLeft('占比', 5)} ${padLeft('调用', 6)} ${padLeft('命中', 6)}  模型`,
      colorOn
    )
  );
  for (const m of tree.members) {
    const prefix = m.isRoot ? '★ ' : '  ↳ ';
    const share = tree.treeUsd > 0 ? `${Math.round((m.usd / tree.treeUsd) * 100)}%` : '0%';
    const stTxt = m.running ? fg(c.run, '运行中', colorOn) : fg(c.muted, '空闲', colorOn);
    const hitTxt = m.cacheHit != null ? `${m.cacheHit}%` : '-';
    lines.push(
      `${padRight(prefix + m.name.slice(0, 26), 32)} ${padLeft(stTxt, 6)} ` +
      `${padLeft(fg(c.cost, fmtUsd(m.usd), colorOn), 9)} ${padLeft(share, 5)} ` +
      `${padLeft(String(m.calls), 6)} ${padLeft(hitTxt, 6)}  ${fg(c.muted, m.model.slice(0, 24), colorOn)}`
    );
  }
  return lines.join('\n');
}

export async function printConfigView() {
  const { look, cliCfg, c, colorOn } = ctxColors();
  const lines = [];
  lines.push(fg(c.model, '━━━ agy-cli-zh 外观与状态栏配置 ━━━', colorOn, true));
  lines.push(`当前预设 (preset): ${fg(c.model, cliCfg.preset || 'single', colorOn, true)}  ${fg(c.muted, `[可选: ${Object.keys(PRESETS).join(' | ')}]`, colorOn)}`);
  lines.push(`配色方案 (pal):    ${fg(c.cost, look.pal, colorOn, true)}  ${fg(c.muted, `[可选: ${Object.keys(PALETTES).join(' | ')}]`, colorOn)}`);
  lines.push(`外形皮肤 (skin):   ${fg(c.cache, cliCfg.skin || 'plain', colorOn, true)}  ${fg(c.muted, `[可选: ${SKINS.join(' | ')}] · 填充: ${cliCfg.fill || 'tinted'} (${FILL_STYLES.join('|')})`, colorOn)}`);
  lines.push(`进度条 (bar):      ${fg(c.quota, cliCfg.barStyle || look.bar, colorOn, true)}  ${fg(c.muted, `[可选: ${BAR_STYLES.join(' | ')}]`, colorOn)}`);
  const customCount = Object.keys(cliCfg.iconOverrides || {}).length;
  lines.push(
    `字形套件 (glyphs): ${fg(c.text, cliCfg.glyphs || 'unicode', colorOn, true)}  ${fg(c.muted, `[可选: ${GLYPH_TIERS.join(' | ')}]`, colorOn)}` +
    (customCount ? fg(c.cache, ` · 已自定义 ${customCount} 项`, colorOn) : '')
  );
  if (customCount) {
    lines.push(
      `  自定义图标:      ${Object.entries(cliCfg.iconOverrides).map(([k, v]) => `${k}=${v || '(无)'}`).join('  ')}`
    );
  }
  lines.push(`信息密度 (dense):  ${fg(c.cache, look.dense, colorOn, true)}  ${fg(c.muted, '[可选: compact | full]', colorOn)}`);
  lines.push(`标签语言 (plang):  ${fg(c.text, look.plang, colorOn, true)}  ${fg(c.muted, '[可选: zh | en]', colorOn)}`);
  lines.push(`布局模式:          ${cliCfg.multiline ? '经典双行' : `单行自适应${cliCfg.rightAlign !== false ? ' (左右贴边)' : ' (紧凑左对齐)'}`} · 主题: ${cliCfg.themeMode || 'auto'} · 子代理: ${cliCfg.subagentLines ? '展开行' : '主行徽章'} · 缓存倒计时: ${cliCfg.cacheTtl !== false ? '开' : '关'}`);
  lines.push(`显示项开关 (与桌面版共享 look.json):`);
  const hidden = new Set(Array.isArray(cliCfg.hideOverride) ? cliCfg.hideOverride : look.hide || []);
  for (const k of BAR_ITEMS) {
    const on = !hidden.has(k);
    const [label, desc] = BAR_ITEM_META[k];
    lines.push(
      `  ${on ? fg(c.run, '● 开', colorOn) : fg(c.muted, '○ 关', colorOn)}  ${padRight(k, 9)} ${padRight(label, 10)} ${fg(c.muted, desc, colorOn)}`
    );
  }
  lines.push('');
  lines.push(fg(c.muted, '多宽度实时预览 (仿 CCometixLine 渐进压缩):', colorOn));
  const sampleMeta = {
    model: { display_name: 'Gemini 4 Neon (High)', id: 'gemini-4-neon-high' },
    context_window: { used_percentage: 28, used_tokens: 145000, max_tokens: 512000 },
    agent_state: 'working',
    cycle_mode: 'auto',
    workspace: { current_dir: process.cwd() },
  };
  for (const w of [140, 105, 80]) {
    const previewLines = await renderStatusLine(
      { ...sampleMeta, terminal_width: w },
      { look, cliConfig: cliCfg, readonly: true }
    );
    lines.push(fg(c.muted, `  [${w} 列]`, colorOn));
    for (const l of previewLines) lines.push(`  ${l}`);
  }
  lines.push('');
  lines.push(fg(c.muted, '常用切换命令:', colorOn));
  lines.push('  agy-zh-cli config --preset single          # 单行全能（默认，双层节奏条 + 左右贴边）');
  lines.push('  agy-zh-cli config --preset pill            # 单行柔和胶囊风格');
  lines.push('  agy-zh-cli config --preset compact         # 单行极简（无目录/Git）');
  lines.push('  agy-zh-cli config --preset two-line        # 切回经典双行');
  lines.push('  agy-zh-cli config --glyphs unicode         # 整套几何 Unicode（默认，单宽零叠字）');
  lines.push('  agy-zh-cli config --glyphs nerd            # 整套 Nerd Font 图标');
  lines.push('  agy-zh-cli config --glyphs emoji           # 整套彩色 Emoji 图标');
  lines.push('  agy-zh-cli config --icon cache=⚡ --icon speed=🚀   # 单独覆盖某项图标（--reset-icons 还原）');
  return lines.join('\n');
}
