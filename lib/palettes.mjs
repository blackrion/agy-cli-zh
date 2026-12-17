import { execFileSync } from 'node:child_process';
import { CLI_CONFIG_FILE, CLI_SETTINGS_FILE, LOOK_FILE, readJsonSafe, writeFileSafe } from './paths.mjs';

export const BAR_ITEMS = [
  'model',
  'context',
  'cache',
  'cost',
  'today',
  'run',
  'ttft',
  'speed',
  'q5',
  'qw',
  'subs',
];

export const BAR_ITEM_META = {
  model: ['模型', '界面名与思考档位；实际返回模型不一致时标黄提醒'],
  context: ['上下文', '已用比例与 token 数，含压缩次数 ↻N×'],
  cache: ['缓存命中', '最近一次调用的缓存命中率'],
  cost: ['对话花费', '当前对话累计费用，单次 ≥$0.50 标红警示'],
  today: ['今日花费', '今天桌面版 + agy CLI 合并总花费'],
  run: ['运行状态', '生成中 / 工具执行 / 等待确认 / 错误状态'],
  ttft: ['首字时间', '最近一次调用的 TTFT'],
  speed: ['生成速度', '最近一次有效调用的纯解码 tok/s（<40 慢 / 40~90 中 / >90 快）'],
  q5: ['5h 额度', '5 小时额度已用比例与重置时间'],
  qw: ['周额度', '每周额度已用比例、重置时间与匀速偏离 ↓/↑'],
  subs: ['子代理行', '每个正在运行的子代理单独占一行'],
};

export const SKINS = ['plain', 'bracket', 'pill', 'powerline'];
export const BAR_STYLES = ['pace', 'eighths', 'cells', 'thin', 'ring', 'none'];
export const GLYPH_TIERS = [
  'unicode',
  'material',
  'material-solid',
  'material-minimal',
  'material-cyber',
  'codicon',
  'octicon',
  'nerd',
  'emoji',
  'ascii',
  'none',
];
export const NERD_GLYPH_TIERS = new Set([
  'material',
  'material-solid',
  'material-minimal',
  'material-cyber',
  'codicon',
  'octicon',
  'nerd',
]);
export const FILL_STYLES = ['tinted', 'solid'];

export const ICON_KEYS = [
  'model', 'ctx', 'cache', 'cost', 'today', 'dir', 'git', 'ttft', 'speed', 'run', 'sub', 'sandbox', 'bg', 'artifact',
];

// 8 套严格风格统一的字形套件（不混搭；codicon/octicon/material 均经 Nerd Fonts v3 实机核验）
export const GLYPH_SETS = {
  unicode: {
    model: '✦', ctx: '◔', cache: '≋', cost: '◈', today: '◉',
    dir: '⌂', git: '⎇', ttft: '◷', speed: '▸', run: '●', sub: '◆',
    sandbox: '⊘', bg: '❖', artifact: '☰', sep: ' │ ',
  },
  // VS Code Codicons：最接近 Lucide 的极简细线条风格
  codicon: {
    model: '\u{ec10}', ctx: '\u{ebe4}', cache: '\u{eaf2}', cost: '\u{eac9}', today: '\u{eab0}',
    dir: '\u{ea83}', git: '\u{ea68}', ttft: '\u{eb7c}', speed: '\u{eb44}', run: '\u{eba6}', sub: '\u{eb08}',
    sandbox: '\u{eb53}', bg: '\u{eaf8}', artifact: '\u{ea7b}', sep: ' │ ',
  },
  // GitHub Primer Octicons：现代圆润线性风格
  octicon: {
    model: '\u{f51b}', ctx: '\u{f4bc}', cache: '\u{f49b}', cost: '\u{f439}', today: '\u{f455}',
    dir: '\u{f413}', git: '\u{f418}', ttft: '\u{f520}', speed: '\u{f427}', run: '\u{f500}', sub: '\u{f477}',
    sandbox: '\u{f511}', bg: '\u{f423}', artifact: '\u{f4f6}', sep: ' │ ',
  },
  // Material Design Outline：与桌面版 agy-zh-pack 视觉同源（线性通透精选混搭）
  material: {
    model: '\u{f0674}', ctx: '\u{f07b0}', cache: '\u{f140c}', cost: '\u{f01c1}', today: '\u{f1a30}',
    dir: '\u{f0d0a}', git: '\u{f02a2}', ttft: '\u{f051f}', speed: '\u{f04c5}', run: '\u{f0ec3}', sub: '\u{f199c}',
    sandbox: '\u{f0ccc}', bg: '\u{f08bb}', artifact: '\u{f09ee}', sep: ' │ ',
  },
  // Material Solid：实心饱满，高对比醒目（小字号最清晰）
  'material-solid': {
    model: '\u{f0ae2}', ctx: '\u{f07b0}', cache: '\u{f140b}', cost: '\u{f0584}', today: '\u{f00f6}',
    dir: '\u{f024b}', git: '\u{f062c}', ttft: '\u{f13ab}', speed: '\u{f14de}', run: '\u{f040c}', sub: '\u{f06a9}',
    sandbox: '\u{f099d}', bg: '\u{f0493}', artifact: '\u{f0219}', sep: ' │ ',
  },
  // Material Minimal：轻盈几何仪表盘风（克制细线）
  'material-minimal': {
    model: '\u{f0ae3}', ctx: '\u{f0aa1}', cache: '\u{f06d5}', cost: '\u{f0bdd}', today: '\u{f0b66}',
    dir: '\u{f0dcf}', git: '\u{f04c1}', ttft: '\u{f0150}', speed: '\u{f029a}', run: '\u{f0ec3}', sub: '\u{f199c}',
    sandbox: '\u{f0341}', bg: '\u{f15ff}', artifact: '\u{f09fe}', sep: ' │ ',
  },
  // Material Cyber：AI 科技机甲风（大脑/芯片/雷达/终端/火箭）
  'material-cyber': {
    model: '\u{f09d1}', ctx: '\u{f035b}', cache: '\u{f0820}', cost: '\u{f185c}', today: '\u{f16e1}',
    dir: '\u{f0d0a}', git: '\u{f02a2}', ttft: '\u{f0152}', speed: '\u{f14df}', run: '\u{f0437}', sub: '\u{f16a4}',
    sandbox: '\u{f0483}', bg: '\u{f018d}', artifact: '\u{f102b}', sep: ' │ ',
  },
  nerd: {
    model: '\u{ee9c}', ctx: '\u{f042}', cache: '\u{f0e7}', cost: '\u{f155}', today: '\u{f073}',
    dir: '\u{f07c}', git: '\u{e725}', ttft: '\u{f252}', speed: '\u{f0e4}', run: '\u{f111}', sub: '\u{f126}',
    sandbox: '\u{f023}', bg: '\u{f013}', artifact: '\u{f15c}', sep: ' │ ',
  },
  emoji: {
    model: '🤖', ctx: '🧠', cache: '⚡', cost: '💰', today: '📅',
    dir: '📁', git: '🌿', ttft: '⏱️', speed: '🚀', run: '🟢', sub: '🧩',
    sandbox: '🔒', bg: '⚙️', artifact: '📄', sep: ' │ ',
  },
  ascii: {
    model: '*', ctx: '@', cache: '~', cost: '$', today: '#',
    dir: '/', git: ':', ttft: 't', speed: '>', run: '+', sub: '&',
    sandbox: '!', bg: '%', artifact: 'a', sep: ' | ',
  },
  none: {
    model: '', ctx: '', cache: '', cost: '', today: '',
    dir: '', git: '', ttft: '', speed: '', run: '', sub: '',
    sandbox: '', bg: '', artifact: '', sep: ' │ ',
  },
};

export function resolveGlyphs(cliCfg) {
  const tier = GLYPH_SETS[cliCfg?.glyphs] ? cliCfg.glyphs : 'unicode';
  const base = { ...GLYPH_SETS[tier] };
  const overrides = cliCfg?.iconOverrides;
  if (overrides && typeof overrides === 'object') {
    for (const [k, v] of Object.entries(overrides)) {
      if (ICON_KEYS.includes(k) && typeof v === 'string') {
        base[k] = v.slice(0, 8);
      }
    }
  }
  return { tier, glyphs: base };
}

export const PRESETS = {
  single: {
    desc: '单行全能（默认）：左核心右遥测，双层节奏条 + 三级渐进缩写',
    cli: { multiline: false, skin: 'plain', barStyle: 'pace', fill: 'tinted', showPath: true, showGit: true, showMode: true, rightAlign: true },
  },
  compact: {
    desc: '单行极简：隐去目录与 Git，聚焦模型/上下文/命中/花费/速度/额度',
    cli: { multiline: false, skin: 'plain', barStyle: 'eighths', fill: 'tinted', showPath: false, showGit: false, showMode: true, rightAlign: true },
  },
  pill: {
    desc: '单行胶囊：柔和暗底微染胶囊块 + WCAG 自动对比度',
    cli: { multiline: false, skin: 'pill', barStyle: 'pace', fill: 'tinted', showPath: true, showGit: true, showMode: true, rightAlign: true },
  },
  powerline: {
    desc: '单行 Powerline：彩色无缝色块（无 Nerd Font 自动降级为方框）',
    cli: { multiline: false, skin: 'powerline', barStyle: 'pace', fill: 'tinted', showPath: true, showGit: true, showMode: true, rightAlign: true },
  },
  'two-line': {
    desc: '经典双行：复刻桌面版 agy-zh-pack 两行展开排版',
    cli: { multiline: true, skin: 'plain', barStyle: 'cells', fill: 'tinted', showPath: true, showGit: true, showMode: true, rightAlign: false },
  },
};

// 8 套完整配色（100% 复刻自 agy-zh-pack + CCometixLine，并补全 surface/onFill）
export const PALETTES = {
  cometix: {
    name: 'Cometix',
    desc: '默认预设（Catppuccin 调优）',
    dark: {
      model: '#b4befe', context: '#cba6f7', cache: '#89dceb', timing: '#f2cdcd',
      tokens: '#94e2d5', quota: '#fab387', quotaw: '#f9e2af', warn: '#f9e2af',
      crit: '#f38ba8', run: '#a6e3a1', muted: '#7f849c', agent: '#f9e2af',
      cost: '#f5c2e7', sep: '#585b70', cellOff: '#45475a', text: '#cdd6f4',
      surface: '#1e1e2e', onFill: '#11111b',
    },
    light: {
      model: '#5c64d6', context: '#8839ef', cache: '#1b8fbf', timing: '#c4566a',
      tokens: '#158a90', quota: '#e0620d', quotaw: '#c9800f', warn: '#c9800f',
      crit: '#d20f39', run: '#40a02b', muted: '#8c8fa1', agent: '#df8e1d',
      cost: '#c03d8e', sep: '#c9c6bc', cellOff: '#e6e2d8', text: '#4c4f69',
      surface: '#eff1f5', onFill: '#ffffff',
    },
  },
  catppuccin: {
    name: 'Catppuccin',
    desc: '浅色 Latte / 深色 Mocha',
    dark: {
      model: '#b4befe', context: '#cba6f7', cache: '#89dceb', timing: '#eba0ac',
      tokens: '#94e2d5', quota: '#fab387', quotaw: '#f9e2af', warn: '#f9e2af',
      crit: '#f38ba8', run: '#a6e3a1', muted: '#7f849c', agent: '#f9e2af',
      cost: '#f5c2e7', sep: '#585b70', cellOff: '#45475a', text: '#cdd6f4',
      surface: '#1e1e2e', onFill: '#11111b',
    },
    light: {
      model: '#7287fd', context: '#8839ef', cache: '#04a5e5', timing: '#e64553',
      tokens: '#179299', quota: '#fe640b', quotaw: '#df8e1d', warn: '#df8e1d',
      crit: '#d20f39', run: '#40a02b', muted: '#8c8fa1', agent: '#df8e1d',
      cost: '#ea76cb', sep: '#bcc0cc', cellOff: '#ccd0da', text: '#4c4f69',
      surface: '#eff1f5', onFill: '#ffffff',
    },
  },
  'tokyo-night': {
    name: 'Tokyo Night',
    desc: '浅色 Day / 深色 Night',
    dark: {
      model: '#7aa2f7', context: '#bb9af7', cache: '#7dcfff', timing: '#73daca',
      tokens: '#1abc9c', quota: '#ff9e64', quotaw: '#e0af68', warn: '#e0af68',
      crit: '#db4b4b', run: '#9ece6a', muted: '#737aa2', agent: '#e0af68',
      cost: '#f7768e', sep: '#3b4261', cellOff: '#292e42', text: '#c0caf5',
      surface: '#1a1b26', onFill: '#15161e',
    },
    light: {
      model: '#2e7de9', context: '#9854f1', cache: '#007197', timing: '#387068',
      tokens: '#118c74', quota: '#b15c00', quotaw: '#8c6c3e', warn: '#8c6c3e',
      crit: '#c64343', run: '#587539', muted: '#848cb5', agent: '#8c6c3e',
      cost: '#f52a65', sep: '#a8aecb', cellOff: '#c4c8da', text: '#3760bf',
      surface: '#e1e2e7', onFill: '#ffffff',
    },
  },
  'rose-pine': {
    name: 'Rosé Pine',
    desc: '浅色 Dawn / 深色 Main',
    dark: {
      model: '#c4a7e7', context: '#ebbcba', cache: '#9ccfd8', timing: '#9ccfd8',
      tokens: '#9ccfd8', quota: '#f6c177', quotaw: '#f6c177', warn: '#f6c177',
      crit: '#eb6f92', run: '#31748f', muted: '#908caa', agent: '#f6c177',
      cost: '#eb6f92', sep: '#524f67', cellOff: '#403d52', text: '#e0def4',
      surface: '#191724', onFill: '#191724',
    },
    light: {
      model: '#907aa9', context: '#d7827e', cache: '#56949f', timing: '#286983',
      tokens: '#56949f', quota: '#ea9d34', quotaw: '#ea9d34', warn: '#ea9d34',
      crit: '#b4637a', run: '#286983', muted: '#797593', agent: '#ea9d34',
      cost: '#b4637a', sep: '#cecacd', cellOff: '#dfdad9', text: '#575279',
      surface: '#faf4ed', onFill: '#fffaf3',
    },
  },
  gruvbox: {
    name: 'Gruvbox',
    desc: '浅色 light / 深色 dark',
    dark: {
      model: '#83a598', context: '#d3869b', cache: '#8ec07c', timing: '#fabd2f',
      tokens: '#8ec07c', quota: '#fe8019', quotaw: '#fabd2f', warn: '#fabd2f',
      crit: '#fb4934', run: '#b8bb26', muted: '#a89984', agent: '#fabd2f',
      cost: '#fb4934', sep: '#504945', cellOff: '#3c3836', text: '#ebdbb2',
      surface: '#282828', onFill: '#1d2021',
    },
    light: {
      model: '#076678', context: '#8f3f71', cache: '#427b58', timing: '#b57614',
      tokens: '#427b58', quota: '#af3a03', quotaw: '#b57614', warn: '#b57614',
      crit: '#9d0006', run: '#79740e', muted: '#928374', agent: '#b57614',
      cost: '#9d0006', sep: '#d5c4a1', cellOff: '#ebdbb2', text: '#3c3836',
      surface: '#fbf1c7', onFill: '#fbf1c7',
    },
  },
  nord: {
    name: 'Nord',
    desc: '北欧极地冷色调',
    dark: {
      model: '#81a1c1', context: '#b48ead', cache: '#88c0d0', timing: '#8fbcbb',
      tokens: '#8fbcbb', quota: '#d08770', quotaw: '#ebcb8b', warn: '#ebcb8b',
      crit: '#bf616a', run: '#a3be8c', muted: '#7b88a1', agent: '#ebcb8b',
      cost: '#bf616a', sep: '#434c5e', cellOff: '#3b4252', text: '#d8dee9',
      surface: '#2e3440', onFill: '#242933',
    },
    light: {
      model: '#5e81ac', context: '#987292', cache: '#65909d', timing: '#6a8e8d',
      tokens: '#6a8e8d', quota: '#b5725e', quotaw: '#b59c6a', warn: '#b59c6a',
      crit: '#bf616a', run: '#7c966a', muted: '#7b88a1', agent: '#b59c6a',
      cost: '#b0565f', sep: '#d8dee9', cellOff: '#e5e9f0', text: '#2e3440',
      surface: '#eceff4', onFill: '#ffffff',
    },
  },
  dracula: {
    name: 'Dracula',
    desc: '浅色 Alucard / 深色 Dracula',
    dark: {
      model: '#bd93f9', context: '#ff79c6', cache: '#8be9fd', timing: '#bd93f9',
      tokens: '#8be9fd', quota: '#ffb86c', quotaw: '#f1fa8c', warn: '#f1fa8c',
      crit: '#ff5555', run: '#50fa7b', muted: '#6272a4', agent: '#f1fa8c',
      cost: '#f1fa8c', sep: '#44475a', cellOff: '#44475a', text: '#f8f8f2',
      surface: '#282a36', onFill: '#1e1f29',
    },
    light: {
      model: '#644ac9', context: '#a3144d', cache: '#036a96', timing: '#644ac9',
      tokens: '#036a96', quota: '#a34d14', quotaw: '#846e15', warn: '#846e15',
      crit: '#cb3a2a', run: '#14710a', muted: '#6c664b', agent: '#846e15',
      cost: '#846e15', sep: '#cfcfde', cellOff: '#ece7d2', text: '#1f1f1f',
      surface: '#fffbeb', onFill: '#fffbeb',
    },
  },
  mono: {
    name: 'Mono',
    desc: '极简单色，仅警告/超限上色',
    dark: {
      model: '#d4d6da', context: '#bfc2c7', cache: '#a8abb1', timing: '#bfc2c7',
      tokens: '#a8abb1', quota: '#c9ccd1', quotaw: '#c9ccd1', warn: '#f9e2af',
      crit: '#f38ba8', run: '#bfc2c7', muted: '#7d8086', agent: '#a8abb1',
      cost: '#d4d6da', sep: '#4a4d53', cellOff: '#3a3d42', text: '#d4d6da',
      surface: '#1f2023', onFill: '#141517',
    },
    light: {
      model: '#3f4248', context: '#55585e', cache: '#6b6e74', timing: '#55585e',
      tokens: '#6b6e74', quota: '#4a4d53', quotaw: '#4a4d53', warn: '#b8790e',
      crit: '#c4223b', run: '#55585e', muted: '#8b8e94', agent: '#6b6e74',
      cost: '#3f4248', sep: '#cfcfd2', cellOff: '#e4e4e7', text: '#3f4248',
      surface: '#ffffff', onFill: '#ffffff',
    },
  },
};

export const DEFAULT_LOOK = {
  pal: 'cometix',
  bar: 'cells',
  dense: 'compact',
  plang: 'zh',
  skin: 'plain',
  hide: [],
  colors: null,
};

export const DEFAULT_CLI_CONFIG = {
  preset: 'single',
  themeMode: 'auto', // auto | dark | light（auto 自动检测终端/macOS 深浅色）
  color: true,
  glyphs: 'unicode', // unicode | nerd | emoji | ascii | none
  iconOverrides: {}, // 单项自定义图标覆盖，如 { cache: '⚡', ttft: '' }
  skin: 'plain',     // plain | bracket | pill | powerline
  fill: 'tinted',    // tinted | solid
  barStyle: 'pace',  // pace | eighths | cells | thin | ring | none
  showGit: true,
  showPath: true,
  showMode: true,
  cacheTtl: true,       // 显示 Prompt Cache 保鲜倒计时
  subagentLines: false, // 默认在主行显示紧凑子代理徽章 ◆N（避免与 agy 原生 Agent 行重复）
  multiline: false,     // 默认单行！
  rightAlign: true,     // 默认左右两端对齐（CCometixLine 风格）
  hideOverride: null,
};

export function readLookConfig() {
  const raw = readJsonSafe(LOOK_FILE, {}) || {};
  const pal = PALETTES[raw.pal] ? raw.pal : DEFAULT_LOOK.pal;
  const bar = ['cells', 'thin', 'ring', 'none'].includes(raw.bar) ? raw.bar : DEFAULT_LOOK.bar;
  const dense = ['compact', 'full'].includes(raw.dense) ? raw.dense : DEFAULT_LOOK.dense;
  const plang = raw.plang === 'en' ? 'en' : 'zh';
  const skin = ['plain', 'pill', 'powerline'].includes(raw.skin) ? raw.skin : DEFAULT_LOOK.skin;
  const hide = Array.isArray(raw.hide) ? raw.hide.filter((x) => BAR_ITEMS.includes(x)) : [];
  return {
    ...DEFAULT_LOOK,
    ...raw,
    pal,
    bar,
    dense,
    plang,
    skin,
    hide,
    colors: raw.colors && typeof raw.colors === 'object' ? raw.colors : null,
  };
}

/**
 * 安全更新共享 look.json（完整保留桌面版自有字段）
 */
export function updateLookConfig(patch) {
  const prev = readJsonSafe(LOOK_FILE, {}) || {};
  const next = { ...prev };
  if (patch.pal && PALETTES[patch.pal]) next.pal = patch.pal;
  if (patch.bar && ['cells', 'thin', 'ring', 'none'].includes(patch.bar)) next.bar = patch.bar;
  if (patch.dense && ['compact', 'full'].includes(patch.dense)) next.dense = patch.dense;
  if (patch.plang && ['zh', 'en'].includes(patch.plang)) next.plang = patch.plang;
  if (patch.skin && ['plain', 'pill', 'powerline'].includes(patch.skin)) next.skin = patch.skin;
  if (Array.isArray(patch.hide)) {
    const clean = [...new Set(patch.hide.filter((x) => BAR_ITEMS.includes(x)))];
    if (clean.length) next.hide = clean;
    else delete next.hide;
  }
  if (patch.colors !== undefined) {
    if (patch.colors === null) delete next.colors;
    else if (typeof patch.colors === 'object') next.colors = patch.colors;
  }
  next.at = Date.now();
  writeFileSafe(LOOK_FILE, JSON.stringify(next));
  return readLookConfig();
}

export function readCliConfig() {
  const raw = readJsonSafe(CLI_CONFIG_FILE, {}) || {};
  const merged = { ...DEFAULT_CLI_CONFIG, ...raw };
  // 兼容旧字段 icons -> glyphs
  if (!raw.glyphs && raw.icons === 'none') merged.glyphs = 'ascii';
  return merged;
}

export function updateCliConfig(patch) {
  const prev = readCliConfig();
  let next = { ...prev, ...patch };
  if (patch.preset && PRESETS[patch.preset]) {
    next = { ...next, ...PRESETS[patch.preset].cli, preset: patch.preset };
    // 允许调用方同时覆盖 preset 里的单项
    for (const [k, v] of Object.entries(patch)) {
      if (k !== 'preset' && v !== undefined) next[k] = v;
    }
  }
  writeFileSafe(CLI_CONFIG_FILE, JSON.stringify(next, null, 2));
  return next;
}

let cachedAutoTheme = null;
export function detectThemeMode() {
  if (cachedAutoTheme) return cachedAutoTheme;
  // 0) 尊重 agy 1.5.24+ /theme 显式保存的非自适应配色方案
  const agySettings = readJsonSafe(CLI_SETTINGS_FILE, null);
  const scheme = String(agySettings?.colorScheme || '').trim().toLowerCase();
  if (scheme && scheme !== 'adaptive' && scheme !== 'terminal' && scheme !== 'auto') {
    if (/(light|latte|day|dawn|alucard|paper|ivory|snow)/.test(scheme)) {
      cachedAutoTheme = 'light';
      return cachedAutoTheme;
    }
    if (/(dark|mocha|night|dracula|nord|macchiato|frappe|gruvbox|monokai|tokyo|catppuccin)/.test(scheme)) {
      cachedAutoTheme = 'dark';
      return cachedAutoTheme;
    }
  }
  // 1) 标准终端环境变量 COLORFGBG（格式如 "0;15" 表示黑字白底 -> light）
  const fgbg = process.env.COLORFGBG || '';
  if (fgbg.includes(';')) {
    const bg = parseInt(fgbg.split(';').pop(), 10);
    if (!Number.isNaN(bg)) {
      cachedAutoTheme = bg >= 7 && bg !== 8 ? 'light' : 'dark';
      return cachedAutoTheme;
    }
  }
  // 2) macOS 系统外观检测（深色模式存在 AppleInterfaceStyle=Dark，浅色模式无该键）
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('/usr/bin/defaults', ['read', '-g', 'AppleInterfaceStyle'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 150,
      }).trim();
      cachedAutoTheme = /dark/i.test(out) ? 'dark' : 'light';
      return cachedAutoTheme;
    } catch {
      cachedAutoTheme = 'light';
      return cachedAutoTheme;
    }
  }
  cachedAutoTheme = 'dark';
  return cachedAutoTheme;
}

export function resolveEffectiveThemeMode(cliCfg) {
  if (cliCfg?.themeMode === 'light') return 'light';
  if (cliCfg?.themeMode === 'dark') return 'dark';
  return detectThemeMode();
}

export function resolvePaletteColors(look, cliCfg) {
  const palObj = PALETTES[look.pal] || PALETTES.cometix;
  const mode = resolveEffectiveThemeMode(cliCfg);
  const base = { ...palObj[mode] };
  const custom = look.colors?.[mode];
  if (custom && typeof custom === 'object') {
    if (custom.cost) base.cost = custom.cost;
    if (custom.q5) base.quota = custom.q5;
    if (custom.qw) base.quotaw = custom.qw;
    if (custom.bad) base.crit = custom.bad;
  }
  return base;
}

// ---------- RGB 混色与 WCAG 对比度算法（参考 CCometixLine style/skin.rs） ----------
const ANSI_RE = /\x1b\[[0-9;]*m/g;

export function stripAnsi(s) {
  return String(s || '').replace(ANSI_RE, '');
}

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ''));
  if (!m) return [200, 200, 200];
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

export function rgbToHex([r, g, b]) {
  return (
    '#' +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
  );
}

export function lerpHex(hexA, hexB, t) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  return rgbToHex([
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ]);
}

function relLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA, hexB) {
  const la = relLuminance(hexA);
  const lb = relLuminance(hexB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * 调整文字色 from 朝 toward 移动，直到与背景 bg 达到 WCAG AA (4.5) 可读对比度
 */
export function readableColor(fromHex, towardHex, bgHex, minRatio = 4.5) {
  if (contrastRatio(fromHex, bgHex) >= minRatio) return fromHex;
  for (let i = 1; i <= 10; i++) {
    const cand = lerpHex(fromHex, towardHex, i / 10);
    if (contrastRatio(cand, bgHex) >= minRatio) return cand;
  }
  return towardHex;
}

export function fg(hex, text, enabled = true, bold = false) {
  if (!enabled || !hex) return String(text);
  const [r, g, b] = hexToRgb(hex);
  return `\x1b[${bold ? '1;' : ''}38;2;${r};${g};${b}m${text}\x1b[0m`;
}

export function fgBg(fgHex, bgHex, text, enabled = true, bold = false) {
  if (!enabled) return String(text);
  const codes = [];
  if (bold) codes.push('1');
  if (fgHex) {
    const [r, g, b] = hexToRgb(fgHex);
    codes.push(`38;2;${r};${g};${b}`);
  }
  if (bgHex) {
    const [r, g, b] = hexToRgb(bgHex);
    codes.push(`48;2;${r};${g};${b}`);
  }
  return codes.length ? `\x1b[${codes.join(';')}m${text}\x1b[0m` : String(text);
}

export function bgBadge(bgHex, fgHex, text, enabled = true) {
  return fgBg(fgHex, bgHex, text, enabled, true);
}

export function displayWidth(str) {
  const plain = stripAnsi(str);
  const chars = [...plain];
  let w = 0;
  for (let i = 0; i < chars.length; i++) {
    const cp = chars[i].codePointAt(0);
    if (
      cp <= 0x1f ||
      (cp >= 0x7f && cp <= 0x9f) ||
      (cp >= 0xfe00 && cp <= 0xfe0f) || // Variation Selectors
      cp === 0x200d // ZWJ
    ) {
      continue;
    }
    const nextCp = i + 1 < chars.length ? chars[i + 1].codePointAt(0) : 0;
    const hasEmojiVS = nextCp === 0xfe0f;
    if (
      hasEmojiVS ||
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      cp === 0x26a1 || // ⚡
      cp === 0x23f1 || // ⏱
      cp === 0x2699 || // ⚙
      cp === 0x231a ||
      cp === 0x231b
    ) {
      w += 2;
    } else {
      w += 1;
    }
  }
  return w;
}
