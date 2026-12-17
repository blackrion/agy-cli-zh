import fs from 'node:fs';
import path from 'node:path';
import {
  getConversationTreeStats,
  getTodaySummaryFast,
  resolveAndRecordQuota,
} from './ledger.mjs';
import {
  GLYPH_SETS,
  NERD_GLYPH_TIERS,
  bgBadge,
  displayWidth,
  fg,
  fgBg,
  lerpHex,
  readCliConfig,
  readLookConfig,
  readableColor,
  resolveGlyphs,
  resolvePaletteColors,
} from './palettes.mjs';
import { fmtTokens, fmtUsd, modelGroupOf, sameModel } from './prices.mjs';
import { FIVE_H_MS, WEEK_MS } from './quota.mjs';

const WD_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WD_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad2 = (n) => String(n).padStart(2, '0');

const EIGHTHS = ['▏', '▎', '▍', '▌', '▋', '▊', '▉'];
const GAUGES_UNI = ['○', '◔', '◑', '◕', '●'];
const MATERIAL_RINGS = [
  '\u{f0a9e}', '\u{f0a9f}', '\u{f0aa0}', '\u{f0aa1}',
  '\u{f0aa2}', '\u{f0aa3}', '\u{f0aa4}', '\u{f0aa5}',
];
const MATERIAL_SNOWFLAKE = '\u{f0717}';

/**
 * 连续平滑色温插值：低占比保持基色，55%~78% 平滑入暖黄，78%~100% 平滑入警示红
 */
function smoothUsageColor(ratio, baseHex, colors) {
  const r = Math.max(0, Math.min(1, Number(ratio) || 0));
  if (r <= 0.55) return baseHex;
  if (r <= 0.78) return lerpHex(baseHex, colors.warn, (r - 0.55) / 0.23);
  return lerpHex(colors.warn, colors.crit, Math.min(1, (r - 0.78) / 0.22));
}

function effortAccentColor(effortRaw, colors) {
  const e = String(effortRaw || '').toLowerCase();
  if (e === 'max' || e === 'xhigh') return colors.context;
  if (e === 'high') return lerpHex(colors.model, colors.cache, 0.45);
  if (e === 'medium') return colors.tokens;
  if (e === 'low') return colors.muted;
  return colors.muted;
}

function todayCostColor(usd, colors) {
  const v = Number(usd) || 0;
  if (v >= 100) return colors.crit;
  if (v >= 50) return colors.warn;
  if (v < 20) return lerpHex(colors.cost, colors.muted, 0.22);
  return colors.cost;
}

function ttftColorOf(sec, colors) {
  const s = Number(sec) || 0;
  if (s >= 20) return colors.crit;
  if (s >= 10) return colors.warn;
  if (s < 4) return colors.run;
  return colors.timing;
}

/**
 * 智能简化模型名（参考 CCometixLine model simplifier）
 * full: "Gemini 4 Neon (High)" -> compact: "Neon H" -> minimal: "Neon"
 * 兼容 agy 1.5.x 独立的 model.effort 字段
 */
export function simplifyModelName(rawLabel, explicitEffort = '') {
  let full = String(rawLabel || 'Antigravity').trim();
  const effortMatch = /\(([^)]+)\)\s*$/.exec(full);
  const effortRaw = effortMatch ? effortMatch[1].trim() : String(explicitEffort || '').trim();
  const prettyEff = effortRaw
    ? effortRaw.charAt(0).toUpperCase() + effortRaw.slice(1).toLowerCase()
    : '';
  if (!effortMatch && prettyEff) {
    full = `${full} (${prettyEff})`;
  }
  const effortShort = effortRaw
    ? effortRaw
        .replace(/^xhigh$/i, 'XH')
        .replace(/^high$/i, 'H')
        .replace(/^medium$/i, 'M')
        .replace(/^low$/i, 'L')
        .replace(/^max$/i, 'Max')
        .replace(/^none$/i, '')
    : '';
  const base = full.replace(/\s*\([^)]*\)\s*$/, '').trim();
  const shortBase = base
    .replace(/^Gemini\s+4\s+/i, '')
    .replace(/^Gemini\s+/i, '')
    .replace(/^Claude\s+/i, '')
    .replace(/^Orchestrator$/i, 'Orch');
  const compact = effortShort ? `${shortBase} ${effortShort}` : shortBase;
  const minimal = shortBase.split(/\s+/).slice(0, 2).join(' ');
  return { full, compact, minimal, base, shortBase, effortRaw, prettyEff, effortShort };
}

function fmtResetShort(ms, isZh, compact = false) {
  if (!(ms > 0)) return '';
  const d = new Date(ms);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return hm;
  if (ms - Date.now() < WEEK_MS - 86400e3) {
    const wd = (isZh ? WD_ZH : WD_EN)[d.getDay()];
    return compact ? wd : `${wd} ${hm}`;
  }
  return compact ? `${d.getMonth() + 1}/${d.getDate()}` : `${d.getMonth() + 1}-${d.getDate()} ${hm}`;
}

function readGitBranchFast(cwd) {
  if (!cwd) return '';
  let dir = cwd;
  for (let i = 0; i < 6; i++) {
    const headPath = path.join(dir, '.git', 'HEAD');
    try {
      const content = fs.readFileSync(headPath, 'utf8').trim();
      if (content.startsWith('ref: ')) return content.replace(/^ref:\s*refs\/heads\//, '');
      return content.slice(0, 7);
    } catch {}
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return '';
}

/**
 * 渲染进度条 / 双层 Pace Bar / 八分位高精度条（支持逐格平滑 RGB 渐变）
 */
export function renderBar({
  used,
  elapsed = null,
  style,
  cells = 6,
  fillHex,
  gradientColors = null,
  trackHex,
  elapsedHex,
  colorOn,
  glyphTier,
}) {
  const u = Math.max(0, Math.min(1, Number(used) || 0));
  if (style === 'none') return '';

  const cellColor = (i, total) => {
    if (!Array.isArray(gradientColors) || gradientColors.length < 3) return fillHex;
    const [safeHex, warnHex, critHex] = gradientColors;
    const pos = total > 1 ? i / (total - 1) : u;
    const t = Math.max(0, Math.min(1, pos * 0.72 + u * 0.32));
    if (t <= 0.55) return lerpHex(safeHex, warnHex, (t / 0.55) * 0.6);
    if (t <= 0.82) return lerpHex(safeHex, warnHex, 0.6 + ((t - 0.55) / 0.27) * 0.4);
    return lerpHex(warnHex, critHex, Math.min(1, (t - 0.82) / 0.18));
  };

  // 1) 单行双层节奏条（CCometixLine 招牌：上半块 ▀ 前景色=已用额度，背景色=时间已过去比例）
  if (style === 'pace' && elapsed != null && glyphTier !== 'ascii' && colorOn) {
    const e = Math.max(0, Math.min(1, Number(elapsed) || 0));
    const uCells = Math.round(u * cells);
    const eCells = Math.round(e * cells);
    let out = '';
    for (let i = 0; i < cells; i++) {
      const top = i < uCells ? cellColor(i, cells) : trackHex;
      const bot = i < eCells ? elapsedHex : trackHex;
      out += fgBg(top, bot, '▀', true);
    }
    return out;
  }

  // 2) 圆环仪表（1 列超省空间）
  if (style === 'ring') {
    if (glyphTier === 'ascii') return '';
    const idx = Math.min(4, Math.round(u * 4));
    return fg(fillHex, GAUGES_UNI[idx], colorOn);
  }

  // 3) 八分位高精度平滑条（参考 CCometixLine BarGlyphs::Eighths）
  if (style === 'eighths' || (style === 'pace' && (elapsed == null || !colorOn || glyphTier === 'ascii'))) {
    if (glyphTier === 'ascii') {
      const n = Math.round(u * cells);
      return `[${'='.repeat(n)}${'-'.repeat(Math.max(0, cells - n))}]`;
    }
    const exact = u * cells;
    let out = '';
    for (let i = 0; i < cells; i++) {
      const amt = Math.max(0, Math.min(1, exact - i));
      const c = cellColor(i, cells);
      if (amt >= 1) {
        out += fg(c, '█', colorOn);
      } else if (amt > 0) {
        const idx = Math.min(8, Math.max(1, Math.round(amt * 8)));
        out += idx === 8 ? fg(c, '█', colorOn) : fg(c, EIGHTHS[idx - 1], colorOn);
      } else {
        out += fg(trackHex, '░', colorOn);
      }
    }
    return out;
  }

  // 4) 细条 / 10 格块
  const nCells = style === 'thin' ? 6 : cells;
  const full = Math.round(u * nCells);
  const onCh = style === 'thin' ? '━' : glyphTier === 'ascii' ? '=' : '█';
  const offCh = style === 'thin' ? '─' : glyphTier === 'ascii' ? '-' : '░';
  let out = '';
  for (let i = 0; i < nCells; i++) {
    out += i < full ? fg(cellColor(i, nCells), onCh, colorOn) : fg(trackHex, offCh, colorOn);
  }
  return out;
}

function formatModeLabel(meta) {
  const raw = String(meta?.cycle_mode || meta?.mode || '').trim();
  const lower = raw.toLowerCase();
  if (!lower || lower === 'default' || lower === 'agent') return '';
  if (lower.includes('plan')) return 'Plan';
  if (lower.includes('auto')) return 'Auto';
  if (lower.includes('edit')) return 'Accept Edits';
  return raw;
}

function formatStateLabel(meta) {
  if (meta?.tool_confirmation_pending) {
    return { text: 'Approve', short: '?', kind: 'warn' };
  }
  const st = String(meta?.agent_state || '').toLowerCase();
  if (!st || st === 'idle') return null;
  if (st.includes('err')) return { text: 'Error', short: '!', kind: 'crit' };
  if (st.includes('think')) return { text: 'Thinking', short: '…', kind: 'run' };
  if (st.includes('tool')) return { text: 'Tool', short: '⚙', kind: 'run' };
  if (st.includes('review')) return { text: 'Review', short: 'R', kind: 'warn' };
  if (st.includes('auth')) return { text: 'Auth', short: '·', kind: 'warn' };
  if (st.includes('init')) return { text: 'Init', short: '·', kind: 'muted' };
  if (st.includes('work')) return { text: 'Working', short: '▸', kind: 'run' };
  return { text: 'Running', short: '▸', kind: 'run' };
}

function formatVimBadge(meta) {
  const raw = String(meta?.vim?.mode || '').trim().toUpperCase();
  if (!raw) return null;
  if (raw === 'INSERT') return { full: 'INS', short: 'I', kind: 'run' };
  if (raw === 'NORMAL') return { full: 'NOR', short: 'N', kind: 'model' };
  if (raw === 'VISUAL LINE' || raw === 'V-LINE') return { full: 'V-LINE', short: 'VL', kind: 'warn' };
  if (raw.startsWith('VISUAL')) return { full: 'VIS', short: 'V', kind: 'warn' };
  return { full: raw.slice(0, 6), short: raw.slice(0, 2), kind: 'muted' };
}

/**
 * 计算某个段落的背景色和可读文字色（参考 CCometixLine style/skin.rs）
 */
function resolveSegmentFill(accentHex, colors, fillStyle) {
  if (fillStyle === 'solid') {
    const bg = accentHex;
    const fgColor = readableColor(lerpHex(bg, colors.onFill, 0.78), colors.onFill, bg, 4.5);
    return { bg, fgColor };
  }
  // tinted: 把 22% 段落色混入深底 surface，文字保留段落色并自动校验 WCAG 4.5 对比度
  const bg = lerpHex(colors.surface, accentHex, 0.22);
  const fgColor = readableColor(accentHex, colors.text, bg, 4.5);
  return { bg, fgColor };
}

/**
 * 按皮肤拼接一组渲染项（支持 plain / bracket / pill / powerline，无 Nerd Font 时自动降级）
 */
function composeSide(items, side, theme) {
  if (!items.length) return '';
  const { skin, glyphTier, colors, colorOn, fillStyle } = theme;
  const hasNerdCaps = NERD_GLYPH_TIERS.has(glyphTier);
  const effectiveSkin =
    (skin === 'pill' || skin === 'powerline') && !hasNerdCaps
      ? skin === 'pill'
        ? 'pill-flat'
        : 'bracket'
      : skin;

  if (effectiveSkin === 'plain') {
    const sep = fg(colors.sep, theme.glyphs.sep || GLYPH_SETS[glyphTier].sep, colorOn);
    return items.map((it) => it.text).join(sep);
  }

  if (effectiveSkin === 'bracket') {
    return items
      .map((it) => fg(colors.sep, '[', colorOn) + it.text + fg(colors.sep, ']', colorOn))
      .join(' ');
  }

  if (effectiveSkin === 'pill' || effectiveSkin === 'pill-flat') {
    const useCaps = effectiveSkin === 'pill' && hasNerdCaps;
    return items
      .map((it) => {
        const { bg, fgColor } = resolveSegmentFill(it.accent || colors.model, colors, fillStyle);
        const body = fgBg(fgColor, bg, ` ${it.plainForFill || it.rawText} `, colorOn, it.bold);
        if (!useCaps) return body;
        return fg(bg, '\u{e0b6}', colorOn) + body + fg(bg, '\u{e0b4}', colorOn);
      })
      .join(' ');
  }

  // powerline (Nerd Font)
  const arrow = side === 'right' ? '\u{e0b2}' : '\u{e0b0}';
  const segs = items.map((it) => {
    const { bg, fgColor } = resolveSegmentFill(it.accent || colors.model, colors, fillStyle);
    return { it, bg, fgColor };
  });
  let out = '';
  for (let i = 0; i < segs.length; i++) {
    const { it, bg, fgColor } = segs[i];
    if (side === 'right') {
      const prevBg = i > 0 ? segs[i - 1].bg : null;
      out += prevBg ? fgBg(bg, prevBg, arrow, colorOn) : fg(bg, arrow, colorOn);
      out += fgBg(fgColor, bg, ` ${it.plainForFill || it.rawText} `, colorOn, it.bold);
    } else {
      out += fgBg(fgColor, bg, ` ${it.plainForFill || it.rawText} `, colorOn, it.bold);
      const nextBg = i + 1 < segs.length ? segs[i + 1].bg : null;
      out += nextBg ? fgBg(bg, nextBg, arrow, colorOn) : fg(bg, arrow, colorOn);
    }
  }
  return out;
}

/**
 * CCometixLine v2 风格单行规划引擎：
 * 每个 slot 带有 [full, compact, minimal] 三级渲染函数，超出 budget 时：
 * 先按优先级从低到高把项逐级从 full -> compact -> minimal -> dropped，
 * 优先保证全部高价值信息留在一行里，并且宽屏时将右侧组贴齐终端右边界！
 */
export function layoutSingleLine(leftSpecs, rightSpecs, budget, theme, rightAlign = true) {
  const slots = [
    ...leftSpecs.map((spec, idx) => ({ spec, side: 'left', order: idx, level: 0 })),
    ...rightSpecs.map((spec, idx) => ({ spec, side: 'right', order: leftSpecs.length + idx, level: 0 })),
  ].filter((s) => s.spec && s.spec.variants && s.spec.variants.some(Boolean));

  const firstValidLevel = (variants) => variants.findIndex(Boolean);
  for (const s of slots) s.level = firstValidLevel(s.spec.variants);

  const assemble = () => {
    const leftItems = [];
    const rightItems = [];
    for (const s of slots) {
      if (s.level < 0) continue;
      const v = s.spec.variants[s.level];
      if (!v) continue;
      if (s.side === 'left') leftItems.push(v);
      else rightItems.push(v);
    }
    const leftStr = composeSide(leftItems, 'left', theme);
    const rightStr = composeSide(rightItems, 'right', theme);
    if (!rightStr) return leftStr;
    if (!leftStr) return rightStr;
    if (!rightAlign || !(budget > 0)) {
      const midSep = theme.skin === 'plain' ? fg(theme.colors.sep, theme.glyphs.sep || GLYPH_SETS[theme.glyphTier].sep, theme.colorOn) : ' ';
      return `${leftStr}${midSep}${rightStr}`;
    }
    const usedW = displayWidth(leftStr) + displayWidth(rightStr);
    const gap = Math.max(2, budget - usedW);
    return `${leftStr}${' '.repeat(gap)}${rightStr}`;
  };

  if (!(budget > 20)) return assemble();

  // 两阶段智能压缩（比单纯按优先级丢弃更能保住全部核心指标在一行内）：
  // Phase 1: 逐级瘦身（先让各段按低优先级→高优先级从 level 0 -> 1，再从 1 -> 2，尽量不丢项；
  //          对没有下一级文本变体的非核心项如 path/timing 在阶段末才丢弃）
  // Phase 2: 全部瘦身到极限仍超宽时，按低优先级→高优先级逐个丢弃
  const pickNextSlot = (predicate) => {
    let target = null;
    for (const s of slots) {
      if (!predicate(s)) continue;
      if (!target) {
        target = s;
        continue;
      }
      const pS = s.spec.priority ?? 50;
      const pT = target.spec.priority ?? 50;
      if (
        pS < pT ||
        (pS === pT && s.side === 'right' && target.side === 'left') ||
        (pS === pT && s.side === target.side && s.order > target.order)
      ) {
        target = s;
      }
    }
    return target;
  };

  const findNextValid = (variants, fromLevel) => {
    for (let l = fromLevel + 1; l < variants.length; l++) {
      if (variants[l]) return l;
    }
    return -1;
  };

  for (let guard = 0; guard < 150; guard++) {
    const line = assemble();
    if (displayWidth(line) <= budget) return line;

    // 1) 优先把还在 level 0 (Full) 且有紧凑版的项降到 level 1 (Compact)
    let target = pickNextSlot((s) => s.level === 0 && findNextValid(s.spec.variants, 0) > 0);
    if (target) {
      target.level = findNextValid(target.spec.variants, target.level);
      continue;
    }

    // 2) 把低优先级可丢弃项（没有 minimal 变体，如 path / timing，priority <= 60）先让位
    target = pickNextSlot(
      (s) => s.level >= 0 && (s.spec.priority ?? 50) <= 60 && findNextValid(s.spec.variants, s.level) < 0
    );
    if (target) {
      target.level = -1;
      continue;
    }

    // 3) 再把还在 level 1 (Compact) 且有极简版的项降到 level 2 (Minimal)
    target = pickNextSlot((s) => s.level === 1 && findNextValid(s.spec.variants, 1) > 0);
    if (target) {
      target.level = findNextValid(target.spec.variants, target.level);
      continue;
    }

    // 4) 全部已缩到极限仍超宽，才按优先级从低到高丢弃
    target = pickNextSlot((s) => s.level >= 0);
    if (!target) return line;
    target.level = -1;
  }
  return assemble();
}

/**
 * 渲染 agy-cli 状态栏（默认单行 CCometixLine 紧凑自适应布局 + 活跃子代理行）
 */
export async function renderStatusLine(meta = {}, options = {}) {
  const look = options.look || readLookConfig();
  const cliCfg = options.cliConfig || readCliConfig();
  const colors = resolvePaletteColors(look, cliCfg);
  const colorOn = cliCfg.color !== false && !process.env.NO_COLOR;
  const isZh = look.plang !== 'en';
  const { tier: glyphTier, glyphs: g } = resolveGlyphs(cliCfg);
  const ic = (key) => (g[key] ? `${g[key]} ` : '');
  const hasCustomIcon = (key) =>
    cliCfg?.iconOverrides && typeof cliCfg.iconOverrides[key] === 'string';

  const skin = cliCfg.skin || look.skin || 'plain';
  const fillStyle = cliCfg.fill || 'tinted';
  const barStyle = cliCfg.barStyle || look.bar || 'pace';
  const theme = { skin, glyphTier, glyphs: g, colors, colorOn, fillStyle };

  const hideList = Array.isArray(cliCfg.hideOverride) ? cliCfg.hideOverride : look.hide || [];
  const hidden = new Set(hideList);
  const shown = (itemKey) => !hidden.has(itemKey);

  const termWidth =
    Number(meta?.terminal_width || process.env.COLUMNS || options.termWidth || 120) || 120;
  // 留 2 列安全边距，防止贴右边界时触发终端自动折行
  const budget = Math.max(40, termWidth - 2);

  const convId =
    meta?.conversation_id || meta?.session_id || meta?.conversationId || meta?.sessionId || '';
  const treeStats = convId ? getConversationTreeStats(convId) : null;
  const convStats = treeStats?.self || null;
  const { rec: todayRec } = getTodaySummaryFast();
  const quotaInfo = await resolveAndRecordQuota(meta, { readonly: !!options.readonly });

  const makeItem = (text, rawText, accent, bold = false) => ({
    text,
    rawText,
    accent,
    bold,
  });

  // ========== 构造各个带三档变体 [full, compact, minimal] 的指标项 ==========
  const leftSpecs = [];
  const rightSpecs = [];

  // 0) Vim 编辑模式徽章（仅在 editorMode=vim 时由 agy 下发，平时 0 占位，优先级 98）
  const vimBadge = formatVimBadge(meta);
  if (vimBadge) {
    const vColor = colors[vimBadge.kind] || colors.model;
    leftSpecs.push({
      key: 'vim',
      priority: 98,
      variants: [
        makeItem(fg(vColor, `[${vimBadge.full}]`, colorOn, true), `[${vimBadge.full}]`, vColor, true),
        makeItem(fg(vColor, vimBadge.full, colorOn, true), vimBadge.full, vColor, true),
        makeItem(fg(vColor, vimBadge.short, colorOn, true), vimBadge.short, vColor, true),
      ],
    });
  }

  // 1) 模型（最高优先级 100；支持 Orchestrator 实时执行模型透视 Orch→Hydro + model.effort + 自定义 Agent + 灰测漂移标黄）
  const modelLabel =
    meta?.model?.display_name ||
    meta?.model?.name ||
    convStats?.latest?.displayName ||
    meta?.model?.id ||
    convStats?.latest?.model ||
    'Antigravity';
  const apiModel = convStats?.latest?.model || '';
  const isOrch = /orchestrator/i.test(`${meta?.model?.id || ''} ${modelLabel}`);
  let execSuffixFull = '';
  let execSuffixComp = '';
  if (isOrch && (convStats?.latest?.displayName || apiModel)) {
    const execName = /flash-worker|hydrogen/i.test(`${apiModel} ${convStats?.latest?.displayName || ''}`)
      ? 'Hydro'
      : simplifyModelName(convStats?.latest?.displayName || apiModel).minimal;
    if (execName && !modelLabel.toLowerCase().includes(execName.toLowerCase())) {
      execSuffixFull = `→${execName}`;
      execSuffixComp = `→${execName}`;
    }
  }
  const modelMismatch = !isOrch && apiModel && sameModel(modelLabel, apiModel) === false;
  const mNames = simplifyModelName(modelLabel, meta?.model?.effort || '');
  const modeLabel = cliCfg.showMode ? formatModeLabel(meta, isZh) : '';
  const customAgentName = String(meta?.agent?.name || '').trim();
  const agentTag = customAgentName && customAgentName.toLowerCase() !== 'default' ? `@${customAgentName}` : '';

  if (shown('model')) {
    const effColor = effortAccentColor(mNames.effortRaw, colors);
    const fullEffortStyled = mNames.prettyEff
      ? ` ${fg(effColor, `(${mNames.prettyEff})`, colorOn)}`
      : '';
    const compEffortStyled = mNames.effortShort
      ? ` ${fg(effColor, mNames.effortShort, colorOn)}`
      : '';
    const execStyled = execSuffixFull ? fg(colors.cache, execSuffixFull, colorOn) : '';
    const agentStyled = agentTag ? ` ${fg(colors.agent, agentTag, colorOn)}` : '';
    const warnSuffix = modelMismatch ? ` ${fg(colors.warn, `⚠${apiModel}`, colorOn)}` : '';
    const modeSuffix = modeLabel ? ` ${fg(colors.muted, `[${modeLabel}]`, colorOn)}` : '';
    const fullRaw = `${ic('model')}${mNames.full}${execSuffixFull}${agentTag ? ` ${agentTag}` : ''}${modeLabel ? ` [${modeLabel}]` : ''}${modelMismatch ? ` ⚠${apiModel}` : ''}`;
    const compRaw = `${ic('model')}${mNames.compact}${execSuffixComp}${agentTag ? ` ${agentTag}` : ''}${modeLabel ? ` [${modeLabel}]` : ''}`;
    const minRaw = `${mNames.minimal}${execSuffixComp}`;
    leftSpecs.push({
      key: 'model',
      priority: 100,
      variants: [
        makeItem(
          fg(colors.model, `${ic('model')}${mNames.base}`, colorOn, true) +
            fullEffortStyled +
            execStyled +
            agentStyled +
            modeSuffix +
            warnSuffix,
          fullRaw,
          colors.model,
          true
        ),
        makeItem(
          fg(colors.model, `${ic('model')}${mNames.shortBase}`, colorOn, true) +
            compEffortStyled +
            execStyled +
            agentStyled +
            modeSuffix,
          compRaw,
          colors.model,
          true
        ),
        makeItem(fg(colors.model, mNames.minimal, colorOn, true) + execStyled, minRaw, colors.model, true),
      ],
    });
  }

  // 2) 上下文 + 压缩次数（优先级 92；动态 8 档圆环 + 连续平滑色温 + 200k 拐点提醒 + 明暗层次）
  if (shown('context')) {
    const cw = meta?.context_window || {};
    const cu = cw.current_usage || {};
    const cuPromptTok =
      (Number(cu.input_tokens ?? 0) || 0) +
      (Number(cu.cache_read_input_tokens ?? cu.cache_read_tokens ?? 0) || 0) +
      (Number(cu.cache_creation_input_tokens ?? cu.cache_write_tokens ?? 0) || 0);
    const dbPromptTok = convStats?.latest
      ? convStats.latest.inp + convStats.latest.cr + convStats.latest.cw
      : 0;
    const maxTok = Number(cw.context_window_size ?? cw.max_tokens ?? 0) || 0;
    const rawPct =
      cw.used_percentage != null
        ? Number(cw.used_percentage)
        : maxTok > 0 && (Number(cw.used_tokens) || cuPromptTok || dbPromptTok) > 0
          ? ((Number(cw.used_tokens) || cuPromptTok || dbPromptTok) / maxTok) * 100
          : null;
    let usedTok = Number(cw.used_tokens ?? 0) || cuPromptTok || dbPromptTok || Number(cw.total_input_tokens ?? 0) || 0;
    if (dbPromptTok > usedTok * 2 && cuPromptTok > 0 && !(Number(cu.cache_read_input_tokens ?? cu.cache_read_tokens ?? 0) > 0)) {
      usedTok = dbPromptTok;
    }

    if (rawPct != null || usedTok > 0) {
      const pct = rawPct != null ? Math.round(rawPct) : null;
      const exceeds200k = meta?.exceeds_200k_tokens === true;
      const baseCtxColor = pct != null ? smoothUsageColor(pct / 100, colors.context, colors) : colors.context;
      const ctxColor = exceeds200k && (pct == null || pct < 78) ? colors.warn : baseCtxColor;
      const ctxSoft = lerpHex(ctxColor, colors.muted, 0.42);

      // Material 系列自动使用 8 档动态填满扇形环，unicode 用 5 档几何圆环，其他套件或自定义覆盖保留其原图标
      let ctxIcon = '';
      if (glyphTier.startsWith('material') && !hasCustomIcon('ctx') && pct != null) {
        const ringIdx = pct <= 0 ? 0 : Math.min(7, Math.max(0, Math.ceil((pct / 100) * 8) - 1));
        ctxIcon = fg(ctxColor, `${MATERIAL_RINGS[ringIdx]} `, colorOn);
      } else if (glyphTier === 'unicode' && !hasCustomIcon('ctx') && pct != null) {
        ctxIcon = renderBar({ used: pct / 100, style: 'ring', fillHex: ctxColor, trackHex: colors.cellOff, colorOn, glyphTier }) + ' ';
      } else if (g.ctx) {
        ctxIcon = fg(ctxColor, ic('ctx'), colorOn);
      }

      const tokFull =
        look.dense === 'full' && maxTok > 0
          ? `${fmtTokens(usedTok)}/${fmtTokens(maxTok)}`
          : usedTok > 0
            ? fmtTokens(usedTok)
            : '';
      const pctStr = pct != null ? `${pct}%` : '';
      const compTxt = convStats?.compactions > 0 ? ` ↻${convStats.compactions}×` : '';
      const compColored = convStats?.compactions > 0 ? ' ' + fg(colors.warn, `↻${convStats.compactions}×`, colorOn, true) : '';

      const fullStyled =
        pctStr && tokFull
          ? fg(ctxColor, pctStr, colorOn) + fg(ctxSoft, `·${tokFull}`, colorOn)
          : fg(ctxColor, pctStr || tokFull, colorOn);
      const compBody = pctStr || tokFull;
      leftSpecs.push({
        key: 'context',
        priority: 92,
        variants: [
          makeItem(ctxIcon + fullStyled + compColored, `${pctStr} ${tokFull}${compTxt}`.trim(), ctxColor),
          makeItem(ctxIcon + fg(ctxColor, compBody, colorOn) + compColored, `${compBody}${compTxt}`.trim(), ctxColor),
          makeItem(fg(ctxColor, compBody, colorOn), compBody, ctxColor),
        ],
      });
    }
  }

  // 3) 缓存命中 + Prompt Cache 保鲜温感双态（热闪电 / 最后60s暖橙 / 过期雪花冷态，优先级 76）
  if (shown('cache')) {
    let hit = convStats?.latest?.cacheHit ?? null;
    let cacheRead = convStats?.latest?.cr || 0;
    if (hit == null && meta?.context_window?.current_usage) {
      const u = meta.context_window.current_usage;
      const cr = Number(u.cache_read_input_tokens ?? u.cache_read_tokens ?? 0) || 0;
      const inp = Number(u.input_tokens ?? 0) || 0;
      if (cr > 0 && cr + inp > 0) {
        hit = Math.round((cr / (cr + inp)) * 100);
        cacheRead = cr;
      }
    }
    if (hit != null) {
      let ttlTxt = '';
      let ttlColor = colors.muted;
      let ttlBold = false;
      let isCold = false;
      if (cliCfg.cacheTtl !== false && convStats?.latest?.at > 0 && cacheRead > 0) {
        const isClaude = /claude/i.test(`${apiModel} ${modelLabel}`);
        const ttlSec = isClaude ? 300 : 240; // Claude ~5m, Gemini ~4m 实测保鲜窗
        const elapsedSec = Math.max(0, Math.floor((Date.now() - convStats.latest.at) / 1000));
        const remSec = ttlSec - elapsedSec;
        if (remSec >= 120) {
          ttlTxt = ` ${Math.ceil(remSec / 60)}m`;
          ttlColor = colors.cache;
        } else if (remSec >= 60) {
          ttlTxt = ` ${Math.ceil(remSec / 60)}m`;
          ttlColor = lerpHex(colors.cache, colors.warn, 0.55);
        } else if (remSec > 0) {
          ttlTxt = ` ${remSec}s`;
          ttlColor = colors.warn; // 最后 60 秒暖橙加粗提醒“趁热发省钱”
          ttlBold = true;
        } else if (elapsedSec < 1800) {
          ttlTxt = isZh ? ' 冷' : ' cold';
          ttlColor = colors.muted;
          isCold = true;
        }
      }
      const cacheGlyph =
        isCold && glyphTier.startsWith('material') && !hasCustomIcon('cache')
          ? `${MATERIAL_SNOWFLAKE} `
          : ic('cache');
      const hitColor = isCold
        ? lerpHex(colors.muted, colors.cache, 0.35)
        : hit < 50
          ? colors.warn
          : colors.cache;
      const baseFull =
        look.dense === 'full' && cacheRead > 0
          ? `${cacheGlyph}${fmtTokens(cacheRead)} ${hit}%`
          : cacheGlyph
            ? `${cacheGlyph}${hit}%`
            : `${hit}% hit`;
      const baseComp = cacheGlyph ? `${cacheGlyph}${hit}%` : `${hit}%`;
      const ttlStyled = ttlTxt ? fg(ttlColor, ttlTxt, colorOn, ttlBold) : '';
      leftSpecs.push({
        key: 'cache',
        priority: 76,
        variants: [
          makeItem(fg(hitColor, baseFull, colorOn) + ttlStyled, `${baseFull}${ttlTxt}`, hitColor),
          makeItem(fg(hitColor, baseComp, colorOn) + ttlStyled, `${baseComp}${ttlTxt}`, hitColor),
          makeItem(fg(hitColor, `${hit}%`, colorOn), `${hit}%`, hitColor),
        ],
      });
    }
  }

  // 4) 目录 + Git/Jujutsu/Hg 分支（低优先级 25，单行窄屏时最先收缩/让位给核心遥测）
  const cwd = meta?.workspace?.current_dir || meta?.cwd || '';
  if (cliCfg.showPath && cwd) {
    const dirName = path.basename(cwd) || cwd;
    const vcsType = meta?.vcs?.type === 'jj' ? 'jj:' : meta?.vcs?.type === 'hg' ? 'hg:' : '';
    const branch = cliCfg.showGit ? meta?.vcs?.branch || readGitBranchFast(cwd) || meta?.vcs?.client || '' : '';
    const dirty = meta?.vcs?.dirty ? '*' : '';
    const fullStr = `${ic('dir')}${dirName}${branch ? ` (${vcsType}${branch}${dirty})` : ''}`;
    const compStr = branch ? `${ic('git')}${vcsType}${branch}${dirty}` : `${ic('dir')}${dirName}`;
    leftSpecs.push({
      key: 'path',
      priority: 25,
      variants: [
        makeItem(fg(colors.muted, fullStr, colorOn), fullStr, colors.muted),
        makeItem(fg(colors.muted, compStr, colorOn), compStr, colors.muted),
        null,
      ],
    });
  }

  // 4.5) 零噪音条件徽章：沙盒/断网、后台任务(task_count)、产物(artifact_count)、排队消息、储备重置券(banked_resets)、Battle、Memory（平时 0 占位）
  const envBadges = [];
  if (meta?.sandbox?.enabled) {
    const noNet = meta.sandbox.allow_network === false;
    const sbxTxt = `${ic('sandbox')}${noNet ? (isZh ? '无网' : 'no-net') : (isZh ? '沙盒' : 'sbx')}`;
    envBadges.push({
      text: fg(noNet ? colors.warn : colors.muted, sbxTxt, colorOn),
      raw: sbxTxt,
      accent: noNet ? colors.warn : colors.muted,
    });
  }
  const bgCount =
    Number(meta?.task_count ?? 0) ||
    (Array.isArray(meta?.background_tasks)
      ? meta.background_tasks.length
      : Number(meta?.background_tasks_count ?? meta?.background_tasks ?? 0) || 0);
  if (bgCount > 0) {
    const bgTxt = `${ic('bg')}${bgCount}`;
    envBadges.push({
      text: fg(colors.timing, bgTxt, colorOn),
      raw: bgTxt,
      accent: colors.timing,
    });
  }
  const artifactCount = Number(meta?.artifact_count ?? 0) || 0;
  if (artifactCount > 0) {
    const artTxt = `${ic('artifact')}${artifactCount}`;
    envBadges.push({
      text: fg(colors.tokens, artTxt, colorOn),
      raw: artTxt,
      accent: colors.tokens,
    });
  }
  const pendingInput = Number(meta?.pending_input_count ?? 0) || 0;
  if (pendingInput > 0) {
    const qTxt = isZh ? `+${pendingInput}队` : `+${pendingInput}q`;
    envBadges.push({
      text: fg(colors.warn, qTxt, colorOn),
      raw: qTxt,
      accent: colors.warn,
    });
  }
  const claimableResets = Number(meta?.banked_resets?.claimable_count ?? 0) || 0;
  if (claimableResets > 0) {
    const brTxt = isZh ? `↻+${claimableResets}券` : `+${claimableResets}rst`;
    envBadges.push({
      text: fg(colors.run, brTxt, colorOn, true),
      raw: brTxt,
      accent: colors.run,
    });
  }
  const battleStatus = String(meta?.battle?.status || '').toLowerCase();
  if (battleStatus && battleStatus !== 'ended' && battleStatus !== 'completed' && battleStatus !== 'idle') {
    const armIdx = Number(meta?.battle?.focused_arm || 0);
    const armLabel = armIdx === 1 ? 'A' : armIdx === 2 ? 'B' : '';
    const batTxt = `⚔${armLabel}`;
    envBadges.push({
      text: fg(colors.warn, batTxt, colorOn, true),
      raw: batTxt,
      accent: colors.warn,
    });
  }
  const memoryTxt = typeof meta?.memory === 'string' ? meta.memory.trim().slice(0, 14) : '';
  if (memoryTxt) {
    envBadges.push({
      text: fg(colors.muted, memoryTxt, colorOn),
      raw: memoryTxt,
      accent: colors.muted,
    });
  }
  if (envBadges.length) {
    const combined = envBadges.map((b) => b.text).join(' ');
    const combinedRaw = envBadges.map((b) => b.raw).join(' ');
    leftSpecs.push({
      key: 'env_badges',
      priority: 55,
      variants: [
        makeItem(combined, combinedRaw, envBadges[0].accent),
        makeItem(envBadges[0].text, envBadges[0].raw, envBadges[0].accent),
        null,
      ],
    });
  }

  // 5) 运行状态（高优 Approve/Error 反色微胶囊 + 运行中柔和微呼吸，优先级 95）
  if (shown('run')) {
    const st = formatStateLabel(meta);
    if (st) {
      const c = colors[st.kind] || colors.run;
      const fullStr = `${ic('run')}${st.text}`;
      const isUrgent = st.text === 'Approve' || st.text === 'Error';
      if (isUrgent && skin === 'plain' && colorOn) {
        const badgeFg = readableColor(colors.onFill, colors.text, c, 4.5);
        leftSpecs.push({
          key: 'run',
          priority: 95,
          variants: [
            makeItem(bgBadge(c, badgeFg, ` ${fullStr} `, true), fullStr, c, true),
            makeItem(bgBadge(c, badgeFg, ` ${st.text} `, true), st.text, c, true),
            makeItem(bgBadge(c, badgeFg, ` ${st.short} `, true), st.short, c, true),
          ],
        });
      } else {
        const pulsePhase = Math.floor(Date.now() / 650) % 2 === 1;
        const iconColor = st.kind === 'run' && pulsePhase ? lerpHex(c, colors.text, 0.34) : c;
        const fullStyled = g.run
          ? fg(iconColor, ic('run'), colorOn, true) + fg(c, st.text, colorOn, true)
          : fg(c, st.text, colorOn, true);
        leftSpecs.push({
          key: 'run',
          priority: 95,
          variants: [
            makeItem(fullStyled, fullStr, c, true),
            makeItem(fg(c, st.text, colorOn, true), st.text, c, true),
            makeItem(fg(c, st.short, colorOn, true), st.short, c, true),
          ],
        });
      }
    }
  }

  // 5.5) Swarm / 子代理树紧凑徽章（合并显示活跃子代理数 + 等待审批态 + 子代理累计花费，默认放主行绝不刷屏）
  const metaActiveSubs = Array.isArray(meta?.subagents)
    ? meta.subagents.filter((s) => {
        if (!s || typeof s !== 'object') return false;
        const st = String(s.status || '').toLowerCase();
        return st !== 'completed' && st !== 'stopped' && st !== 'error' && st !== 'done';
      })
    : [];
  const waitingSubCount = metaActiveSubs.filter(
    (s) => String(s.status || '').toLowerCase() === 'waiting'
  ).length;
  const dbRunningSubs = treeStats?.runningSubs || [];
  const activeSubCount = Math.max(metaActiveSubs.length, dbRunningSubs.length);
  const metaTotalUsd = Number(meta?.cost?.total_usd ?? 0) || 0;
  const metaSubUsd = Number(meta?.cost?.subagent_usd ?? 0) || 0;
  const subTreeUsd = Math.max(treeStats?.subUsd || 0, metaSubUsd);

  if (shown('subs') && (activeSubCount > 0 || subTreeUsd > 0) && !cliCfg.subagentLines) {
    const subColor = waitingSubCount > 0 ? colors.warn : colors.agent;
    const waitSuffix = waitingSubCount > 0 ? (isZh ? `(${waitingSubCount}等)` : `(${waitingSubCount}w)`) : '';
    const countPart = activeSubCount > 0
      ? (isZh ? `${activeSubCount}代理${waitSuffix}` : `${activeSubCount}sub${waitSuffix}`)
      : (isZh ? `${treeStats?.subCount || 1}子库` : `${treeStats?.subCount || 1}sub`);
    const usdPart = subTreeUsd >= 0.01 ? `·${fmtUsd(subTreeUsd)}` : '';
    const fullStr = `${ic('sub')}${countPart}${usdPart}`;
    const compStr = `${ic('sub')}${activeSubCount || treeStats?.subCount || 1}${waitSuffix}${usdPart}`;
    const minStr = `${ic('sub')}${activeSubCount || treeStats?.subCount || 1}${waitSuffix}`;
    leftSpecs.push({
      key: 'subs',
      priority: waitingSubCount > 0 ? 84 : 72,
      variants: [
        makeItem(fg(subColor, fullStr, colorOn, waitingSubCount > 0), fullStr, subColor, waitingSubCount > 0),
        makeItem(fg(subColor, compStr, colorOn, waitingSubCount > 0), compStr, subColor, waitingSubCount > 0),
        makeItem(fg(subColor, minStr, colorOn, waitingSubCount > 0), minStr, subColor, waitingSubCount > 0),
      ],
    });
  }

  // ========== 右侧遥测区（单行时右对齐；双行时归入第二行） ==========

  // 6) 花费（整棵 Swarm 树累计 + agy 原生 meta.cost 兜底 + 今日温感色，优先级 86）
  const effectiveConvUsd = treeStats?.treeUsd || convStats?.totalUsd || metaTotalUsd || 0;
  const showConvCost = shown('cost') && effectiveConvUsd > 0;
  const showTodayCost = shown('today') && todayRec;
  if (showConvCost || showTodayCost) {
    const tColor = showTodayCost ? todayCostColor(todayRec.totalUsd, colors) : colors.cost;
    const tSoft = lerpHex(tColor, colors.muted, 0.42);
    const costlyBadge =
      showConvCost && convStats?.latest?.costly
        ? ' ' + bgBadge(colors.crit, readableColor(colors.onFill, colors.text, colors.crit, 4.5), `!${fmtUsd(convStats.latest.usd)}`, colorOn)
        : '';
    if (showConvCost && showTodayCost) {
      const fullTxt = `${ic('today')}${fmtUsd(effectiveConvUsd)}/${fmtUsd(todayRec.totalUsd)}`;
      const compTxt = `${ic('today')}${fmtUsd(todayRec.totalUsd)}`;
      const fullStyled =
        fg(tSoft, ic('today'), colorOn) +
        fg(colors.cost, fmtUsd(effectiveConvUsd), colorOn, true) +
        fg(colors.muted, '/', colorOn) +
        fg(tColor, fmtUsd(todayRec.totalUsd), colorOn, true);
      const compStyled = fg(tSoft, ic('today'), colorOn) + fg(tColor, fmtUsd(todayRec.totalUsd), colorOn, true);
      rightSpecs.push({
        key: 'cost_today',
        priority: 86,
        variants: [
          makeItem(fullStyled + costlyBadge, fullTxt, tColor, true),
          makeItem(compStyled + costlyBadge, compTxt, tColor, true),
          makeItem(fg(tColor, fmtUsd(todayRec.totalUsd), colorOn, true), fmtUsd(todayRec.totalUsd), tColor, true),
        ],
      });
    } else if (showTodayCost) {
      const fullTxt = isZh ? `${ic('today')}今日 ${fmtUsd(todayRec.totalUsd)}` : `${ic('today')}${fmtUsd(todayRec.totalUsd)} today`;
      const compTxt = `${ic('today')}${fmtUsd(todayRec.totalUsd)}`;
      const fullStyled = isZh
        ? fg(tSoft, `${ic('today')}今日 `, colorOn) + fg(tColor, fmtUsd(todayRec.totalUsd), colorOn, true)
        : fg(tSoft, ic('today'), colorOn) + fg(tColor, fmtUsd(todayRec.totalUsd), colorOn, true) + fg(tSoft, ' today', colorOn);
      const compStyled = fg(tSoft, ic('today'), colorOn) + fg(tColor, fmtUsd(todayRec.totalUsd), colorOn, true);
      rightSpecs.push({
        key: 'today',
        priority: 86,
        variants: [
          makeItem(fullStyled, fullTxt, tColor, true),
          makeItem(compStyled, compTxt, tColor, true),
          makeItem(fg(tColor, fmtUsd(todayRec.totalUsd), colorOn, true), fmtUsd(todayRec.totalUsd), tColor, true),
        ],
      });
    } else if (showConvCost) {
      const fullTxt = `${ic('cost')}${fmtUsd(effectiveConvUsd)}`;
      rightSpecs.push({
        key: 'cost',
        priority: 82,
        variants: [
          makeItem(fg(colors.cost, fullTxt, colorOn) + costlyBadge, fullTxt, colors.cost),
          makeItem(fg(colors.cost, fmtUsd(effectiveConvUsd), colorOn) + costlyBadge, fmtUsd(effectiveConvUsd), colors.cost),
          makeItem(fg(colors.cost, fmtUsd(effectiveConvUsd), colorOn), fmtUsd(effectiveConvUsd), colors.cost),
        ],
      });
    }
  }

  // 7) 性能节奏（TTFT 动态变色 + 纯解码 tok/s + 数值亮/单位淡层次；优先级 60）
  const hasTtft = shown('ttft') && convStats?.latest?.ttft > 0;
  const hasSpd = shown('speed') && convStats?.latest?.tps > 0;
  if (hasTtft || hasSpd) {
    const ttftSec = hasTtft ? convStats.latest.ttft : 0;
    const ttftNum = hasTtft ? ttftSec.toFixed(1) : '';
    const ttftVal = hasTtft ? `${ttftNum}s` : '';
    const ttftCol = ttftColorOf(ttftSec, colors);
    const ttftSoft = lerpHex(ttftCol, colors.muted, 0.4);

    const tpsNum = hasSpd ? Math.round(convStats.latest.tps) : 0;
    const spdColor = tpsNum < 40 ? colors.crit : tpsNum < 90 ? colors.warn : colors.run;
    const spdSoft = lerpHex(spdColor, colors.muted, 0.4);

    const ttftLabel = g.ttft ? `${ic('ttft')}${ttftVal}` : `${isZh ? '首' : 'TTFT'} ${ttftVal}`;
    const spdLabel = `${ic('speed')}${tpsNum}t/s`;
    const ttftStyled = g.ttft
      ? fg(ttftSoft, ic('ttft'), colorOn) + fg(ttftCol, ttftNum, colorOn) + fg(ttftSoft, 's', colorOn)
      : fg(ttftSoft, `${isZh ? '首' : 'TTFT'} `, colorOn) + fg(ttftCol, ttftNum, colorOn) + fg(ttftSoft, 's', colorOn);
    const spdStyled =
      fg(spdSoft, ic('speed'), colorOn) + fg(spdColor, String(tpsNum), colorOn) + fg(spdSoft, 't/s', colorOn);

    const fullParts = [];
    if (hasTtft) fullParts.push(ttftStyled);
    if (hasSpd) fullParts.push(spdStyled);
    const sepDot = fg(colors.muted, ' · ', colorOn);
    const fullRaw = [hasTtft ? ttftLabel : '', hasSpd ? spdLabel : ''].filter(Boolean).join(' · ');
    const compText = hasSpd
      ? fg(spdColor, String(tpsNum), colorOn) + fg(spdSoft, 't/s', colorOn)
      : fg(ttftCol, ttftNum, colorOn) + fg(ttftSoft, 's', colorOn);
    const compRaw = hasSpd ? `${tpsNum}t/s` : ttftVal;
    rightSpecs.push({
      key: 'timing',
      priority: 60,
      variants: [
        makeItem(fullParts.join(sepDot), fullRaw, hasSpd ? spdColor : ttftCol),
        makeItem(compText, compRaw, hasSpd ? spdColor : ttftCol),
        null,
      ],
    });
  }

  // 8) 5h & 周额度（双层 Pace Bar 逐格平滑 RGB 渐变 + 匀速偏离 ↓/↑，优先级 88 / 94）
  const fam = modelGroupOf(`${meta?.model?.id || ''} ${modelLabel} ${apiModel}`);
  const b5h = quotaInfo.buckets.find((b) => b.fam === fam && b.w === '5h');
  const bWk = quotaInfo.buckets.find((b) => b.fam === fam && b.w === 'weekly');
  const now = Date.now();
  const elapsedTrack = lerpHex(colors.cellOff, colors.muted, 0.55);

  if (shown('q5') && b5h) {
    if (b5h.countOnly) {
      const amt = Number(b5h.remainingAmount) || 0;
      const qColor = amt <= 0 ? colors.crit : amt <= 5 ? colors.warn : colors.quota;
      const when = b5h.reset > now ? fmtResetShort(b5h.reset, isZh, false) : '';
      const amtTxt = isZh ? `${amt}次` : `${amt} left`;
      const fullStr = [fg(qColor, '5h', colorOn, true), fg(qColor, amtTxt, colorOn), when ? fg(colors.muted, when, colorOn) : ''].filter(Boolean).join(' ');
      const minStr = fg(qColor, `5h:${amt}`, colorOn);
      rightSpecs.push({
        key: 'q5',
        priority: 88,
        variants: [
          makeItem(fullStr, `5h ${amtTxt} ${when}`.trim(), qColor),
          makeItem(minStr, `5h:${amt}`, qColor),
          minStr ? makeItem(minStr, `5h:${amt}`, qColor) : null,
        ],
      });
    } else {
      const pct = Math.round(b5h.used * 100);
      const qColor = smoothUsageColor(b5h.used, colors.quota, colors);
      const elapsed5h = b5h.reset > now ? 1 - Math.max(0, Math.min(1, (b5h.reset - now) / FIVE_H_MS)) : null;
      const cells5h = cliCfg.multiline ? 10 : 5;
      const bar = renderBar({
        used: b5h.used,
        elapsed: elapsed5h,
        style: barStyle,
        cells: cells5h,
        fillHex: qColor,
        gradientColors: [colors.run, colors.warn, colors.crit],
        trackHex: colors.cellOff,
        elapsedHex: elapsedTrack,
        colorOn,
        glyphTier,
      });
      const when = b5h.reset > now ? fmtResetShort(b5h.reset, isZh, false) : '';
      const fullStr = [fg(qColor, '5h', colorOn, true), bar, fg(qColor, `${pct}%`, colorOn), when ? fg(colors.muted, when, colorOn) : ''].filter(Boolean).join(' ');
      const compStr = [fg(qColor, '5h', colorOn, true), fg(qColor, `${pct}%`, colorOn), when ? fg(colors.muted, when, colorOn) : ''].filter(Boolean).join(' ');
      const minStr = fg(qColor, `5h:${pct}%`, colorOn);
      rightSpecs.push({
        key: 'q5',
        priority: 88,
        variants: [
          makeItem(fullStr, `5h ${pct}% ${when}`.trim(), qColor),
          makeItem(compStr, `5h ${pct}% ${when}`.trim(), qColor),
          makeItem(minStr, `5h:${pct}%`, qColor),
        ],
      });
    }
  }

  if (shown('qw') && bWk) {
    if (bWk.countOnly) {
      const amt = Number(bWk.remainingAmount) || 0;
      const qColor = amt <= 0 ? colors.crit : amt <= 10 ? colors.warn : colors.quotaw;
      const whenShort = bWk.reset > now ? fmtResetShort(bWk.reset, isZh, true) : '';
      const amtTxt = isZh ? `${amt}次` : `${amt} left`;
      const fullStr = [fg(qColor, '7d', colorOn, true), fg(qColor, amtTxt, colorOn), whenShort ? fg(colors.muted, whenShort, colorOn) : ''].filter(Boolean).join(' ');
      const minStr = fg(qColor, `7d:${amt}`, colorOn);
      rightSpecs.push({
        key: 'qw',
        priority: 94,
        variants: [
          makeItem(fullStr, `7d ${amtTxt} ${whenShort}`.trim(), qColor),
          makeItem(minStr, `7d:${amt}`, qColor),
          makeItem(minStr, `7d:${amt}`, qColor),
        ],
      });
    } else {
      const pct = Math.round(bWk.used * 100);
      const qColor = smoothUsageColor(bWk.used, colors.quotaw, colors);
      const elapsedWk = bWk.reset > now ? 1 - Math.max(0, Math.min(1, (bWk.reset - now) / WEEK_MS)) : null;
      const cellsWk = cliCfg.multiline ? 10 : 5;
      const bar = renderBar({
        used: bWk.used,
        elapsed: elapsedWk,
        style: barStyle,
        cells: cellsWk,
        fillHex: qColor,
        gradientColors: [colors.run, colors.warn, colors.crit],
        trackHex: colors.cellOff,
        elapsedHex: elapsedTrack,
        colorOn,
        glyphTier,
      });
      const whenFull = bWk.reset > now ? fmtResetShort(bWk.reset, isZh, false) : '';
      const whenShort = bWk.reset > now ? fmtResetShort(bWk.reset, isZh, true) : '';
      let paceTxt = '';
      let paceColored = '';
      if (bWk.paceDelta != null && bWk.paceDelta !== 0) {
        const faster = bWk.paceDelta > 0;
        const pColor = faster ? (bWk.paceDelta >= 15 ? colors.crit : colors.warn) : colors.run;
        paceTxt = `${faster ? '↑' : '↓'}${Math.abs(bWk.paceDelta)}%`;
        paceColored = fg(pColor, paceTxt, colorOn);
      }
      const label = '7d';
      const fullStr = [fg(qColor, label, colorOn, true), bar, fg(qColor, `${pct}%`, colorOn), whenShort ? fg(colors.muted, whenShort, colorOn) : '', paceColored].filter(Boolean).join(' ');
      const compStr = [fg(qColor, label, colorOn, true), fg(qColor, `${pct}%`, colorOn), paceColored || (whenShort ? fg(colors.muted, whenShort, colorOn) : '')].filter(Boolean).join(' ');
      const minStr = fg(qColor, `${label}:${pct}%`, colorOn);
      rightSpecs.push({
        key: 'qw',
        priority: 94,
        variants: [
          makeItem(fullStr, `${label} ${pct}% ${whenFull} ${paceTxt}`.trim(), qColor),
          makeItem(compStr, `${label} ${pct}% ${paceTxt}`.trim(), qColor),
          makeItem(minStr, `${label}:${pct}%`, qColor),
        ],
      });
    }
  }

  // ========== 排版输出：单行（默认）或双行 ==========
  const lines = [];
  if (cliCfg.multiline) {
    const l1 = layoutSingleLine(leftSpecs, [], budget, theme, false);
    const l2 = layoutSingleLine(rightSpecs, [], budget, theme, false);
    if (l1) lines.push(l1);
    if (l2) lines.push(l2);
  } else {
    const single = layoutSingleLine(leftSpecs, rightSpecs, budget, theme, cliCfg.rightAlign !== false);
    if (single) lines.push(single);
  }

  // ========== 子代理展开行（仅显式开启 subagentLines 时显示，优先用 DB 短名防刷屏） ==========
  if (shown('subs') && cliCfg.subagentLines && (dbRunningSubs.length > 0 || metaActiveSubs.length > 0)) {
    const sanitizeOneLine = (s, maxLen = 28) => {
      const firstLine = String(s || '').split(/\r?\n/)[0].replace(/\s+/g, ' ').trim();
      return firstLine.length > maxLen ? `${firstLine.slice(0, maxLen - 1)}…` : firstLine;
    };
    const list = dbRunningSubs.length
      ? dbRunningSubs.slice(0, 4).map((m) => ({
          name: m.name,
          model: m.model,
          waiting: false,
          status: m.usd > 0 ? `${fmtUsd(m.usd)} · ${isZh ? '运行中' : 'running'}` : (isZh ? '运行中' : 'running'),
        }))
      : metaActiveSubs.slice(0, 4).map((sub) => {
          const isWait = String(sub.status || '').toLowerCase() === 'waiting';
          return {
            name: sub.role || sub.type_name || sub.typeName || sub.name || 'subagent',
            model: sub.model?.display_name || sub.model || '',
            waiting: isWait,
            status: isWait ? (isZh ? '等待审批' : 'waiting') : (sub.status || (isZh ? '运行中' : 'running')),
          };
        });

    for (const sub of list) {
      const role = sanitizeOneLine(sub.name, 28);
      const shortSubModel = sub.model ? sanitizeOneLine(simplifyModelName(sub.model).compact, 18) : '';
      const subState = sanitizeOneLine(sub.status, 24);
      const stateColor = sub.waiting ? colors.warn : colors.run;
      const row =
        fg(sub.waiting ? colors.warn : colors.agent, `  ${g.sub} ${role}`, colorOn) +
        (shortSubModel ? fg(colors.muted, ` · ${shortSubModel}`, colorOn) : '') +
        fg(stateColor, ` · ${subState}`, colorOn, sub.waiting);
      lines.push(row);
    }
  }

  if (!lines.length) {
    lines.push(fg(colors.model, mNames.compact, colorOn));
  }
  return lines;
}

/**
 * 渲染 agy-cli 终端窗口标题（供 settings.json 的 `title` 命令使用，单行纯文本无 ANSI）
 */
export function renderWindowTitle(meta = {}, options = {}) {
  const look = options.look || readLookConfig();
  const isZh = look.plang !== 'en';
  const clean = (s, maxLen = 48) => {
    const t = String(s || '')
      .replace(/[\x00-\x1f\x7f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return t.length > maxLen ? `${t.slice(0, maxLen - 1)}…` : t;
  };

  const activeSubs = Array.isArray(meta?.subagents)
    ? meta.subagents.filter((s) => {
        const st = String(s?.status || '').toLowerCase();
        return st && st !== 'completed' && st !== 'stopped' && st !== 'error' && st !== 'done';
      })
    : [];
  const waitingSubs = activeSubs.filter((s) => String(s?.status || '').toLowerCase() === 'waiting').length;

  const st = formatStateLabel(meta);
  let prefix = '';
  if (meta?.tool_confirmation_pending || waitingSubs > 0) {
    prefix = isZh ? '[?审批]' : '[?Approve]';
  } else if (st?.kind === 'crit') {
    prefix = '[!]';
  } else if (st || activeSubs.length > 0) {
    prefix = '[▸]';
  }

  const cwd = meta?.workspace?.current_dir || meta?.cwd || '';
  const dirName = clean(cwd ? path.basename(cwd) || cwd : '', 24);
  const convTitle = clean(meta?.conversation_title || '', 42);
  const mainPart =
    dirName && convTitle ? `${dirName} — ${convTitle}` : convTitle || dirName || 'Antigravity';

  const modelRaw = meta?.model?.display_name || meta?.model?.name || meta?.model?.id || '';
  const modelMin = modelRaw ? simplifyModelName(modelRaw, meta?.model?.effort || '').minimal : '';
  const pct =
    meta?.context_window?.used_percentage != null
      ? `${Math.round(Number(meta.context_window.used_percentage))}%`
      : '';
  const subTag = activeSubs.length > 0 ? `${activeSubs.length}sub` : '';
  const tailBits = [modelMin, pct, subTag].filter(Boolean);
  const tail = tailBits.length ? `(${tailBits.join(' ')})` : '';

  return [prefix, mainPart, tail].filter(Boolean).join(' ').slice(0, 110);
}
