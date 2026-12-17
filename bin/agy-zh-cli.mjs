#!/usr/bin/env node
import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import {
  printCallsView,
  printConfigView,
  printQuotaView,
  printSpeedView,
  printStatsView,
  printTodayView,
  printTreeView,
} from '../lib/cli-views.mjs';
import {
  CLI_CONV_DIR,
  CLI_DATA_DIR,
  CLI_SETTINGS_FILE,
  DESKTOP_DATA_DIR,
  HISTORY_FILE,
  LOOK_FILE,
  REMOTE_PRICES_FILE,
  isDesktopPackRunning,
  readJsonSafe,
} from '../lib/paths.mjs';
import {
  BAR_ITEMS,
  BAR_STYLES,
  FILL_STYLES,
  GLYPH_TIERS,
  ICON_KEYS,
  PALETTES,
  PRESETS,
  SKINS,
  readCliConfig,
  readLookConfig,
  updateCliConfig,
  updateLookConfig,
} from '../lib/palettes.mjs';
import { loadPricePack } from '../lib/prices.mjs';
import { syncRemotePrices } from '../lib/remote-prices.mjs';
import { renderStatusLine, renderWindowTitle } from '../lib/statusline.mjs';
import { startWebDashboard } from '../lib/web-dashboard.mjs';

function readStdinSafe(timeoutMs = 150) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let data = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(data);
    };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => {
      clearTimeout(timer);
      finish();
    });
    process.stdin.on('error', () => {
      clearTimeout(timer);
      finish();
    });
    process.stdin.resume();
  });
}

function parseFlags(args) {
  const flags = {};
  const multi = {};
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      let key;
      let val;
      if (eq > 0) {
        key = a.slice(2, eq);
        val = a.slice(eq + 1);
      } else {
        key = a.slice(2);
        const next = args[i + 1];
        if (next && !next.startsWith('--')) {
          val = next;
          i++;
        } else {
          val = true;
        }
      }
      flags[key] = val;
      if (!multi[key]) multi[key] = [];
      multi[key].push(val);
    } else {
      pos.push(a);
    }
  }
  return { flags, multi, pos };
}

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const p = spawn(cmd, args, { stdio: 'ignore', detached: true });
    p.unref();
  } catch {}
}

function printHelp() {
  console.log(`agy-zh-cli - Antigravity CLI 用量监控、状态栏与本地看板（移植自 agy-zh-pack）

用法:
  agy-zh-cli statusline             读取 agy statusLine stdin JSON 并渲染多行状态栏
  agy-zh-cli title                  读取 agy title stdin JSON 并输出单行纯文本窗口标题
  agy-zh-cli today                  查看今日花费、按模型明细与当前额度
  agy-zh-cli stats [7|30|all]       查看近 N 天每日花费柱状图与模型汇总
  agy-zh-cli calls [YYYY-MM-DD]     查看指定日期 CLI 调用明细与缓存未命中分析（--limit N）
  agy-zh-cli tree [convId]          查看 Swarm / 子代理整棵对话树的分项账单（默认最近 Swarm）
  agy-zh-cli speed                  查看 24h 模型生成速度趋势与 7 天基线
  agy-zh-cli quota [--live]         查看 5h / 周额度、匀速偏离与周期预估（--live 调 agy usage --json 强刷）
  agy-zh-cli web [--port N]         启动本地 Web 每日用量看板（默认随机端口并自动打开浏览器，加 --no-open 不弹窗）
  agy-zh-cli config [选项]          查看或修改预设、皮肤、配色、进度条、布局与显示项
     --preset <name>                一键预设: ${Object.keys(PRESETS).join(' | ')}
     --pal <name>                   配色: ${Object.keys(PALETTES).join(' | ')}
     --skin <style>                 皮肤: ${SKINS.join(' | ')}
     --fill <style>                 胶囊/Powerline 填充: ${FILL_STYLES.join(' | ')}
     --bar <style>                  进度条: ${BAR_STYLES.join(' | ')}
     --glyphs <tier>                整套字形风格: ${GLYPH_TIERS.join(' | ')}
     --icon <key=val>               自定义单项图标（可重复传，val=none 表示隐藏该图标；键: ${ICON_KEYS.join(',')}）
     --reset-icons                  清除所有单项图标覆盖，恢复整套默认
     --dense <mode>                 密度: compact | full
     --plang <zh|en>                状态栏标签语言
     --mode <auto|dark|light>       终端深浅色主题（默认 auto 自动跟随系统）
     --cache-ttl <on|off>           是否显示缓存保鲜倒计时（默认 on）
     --subagent-lines <on|off>      是否展开多行子代理（默认 off，主行显示 ◆N 徽章）
     --multiline <on|off>           单行(off，默认) / 经典双行(on)
     --right-align <on|off>         单行右侧遥测贴齐右边界
     --show <item1,item2>           显示指定项 (${BAR_ITEMS.join(', ')})
     --hide <item1,item2>           隐藏指定项
  agy-zh-cli preview                以多种终端宽度(80/105/140列)和皮肤实时预览状态栏
  agy-zh-cli sync                   从 ncdeng/agy-zh-pack 同步最新在线模型价格表
  agy-zh-cli doctor                 检查运行环境、共享数据互通和 statusLine 接线状态
`);
}

async function runStatusLine() {
  const watchdog = setTimeout(() => {
    process.stdout.write('agy-cli-zh\n');
    process.exit(0);
  }, 2400);
  if (typeof watchdog.unref === 'function') watchdog.unref();

  try {
    const raw = await readStdinSafe(150);
    let meta = {};
    if (raw && raw.trim()) {
      try {
        meta = JSON.parse(raw.replace(/^\uFEFF/, ''));
      } catch {}
    }
    const lines = await renderStatusLine(meta);
    clearTimeout(watchdog);
    process.stdout.write(`${lines.join('\n')}\n`);
  } catch {
    clearTimeout(watchdog);
    process.stdout.write('Antigravity\n');
  }
}

async function runTitle() {
  const watchdog = setTimeout(() => {
    process.stdout.write('Antigravity\n');
    process.exit(0);
  }, 1200);
  if (typeof watchdog.unref === 'function') watchdog.unref();

  try {
    const raw = await readStdinSafe(150);
    let meta = {};
    if (raw && raw.trim()) {
      try {
        meta = JSON.parse(raw.replace(/^\uFEFF/, ''));
      } catch {}
    }
    const line = renderWindowTitle(meta);
    clearTimeout(watchdog);
    process.stdout.write(`${line}\n`);
  } catch {
    clearTimeout(watchdog);
    process.stdout.write('Antigravity\n');
  }
}

async function runConfig(flags, multi = {}) {
  const lookPatch = {};
  const cliPatch = {};
  const look = readLookConfig();
  const prevCli = readCliConfig();

  if (typeof flags.preset === 'string') {
    if (!PRESETS[flags.preset]) {
      console.error(`未知预设 "${flags.preset}"，可选: ${Object.keys(PRESETS).join(', ')}`);
      process.exit(1);
    }
    cliPatch.preset = flags.preset;
  }
  if (typeof flags.pal === 'string') {
    if (!PALETTES[flags.pal]) {
      console.error(`未知配色 "${flags.pal}"，可选: ${Object.keys(PALETTES).join(', ')}`);
      process.exit(1);
    }
    lookPatch.pal = flags.pal;
  }
  if (typeof flags.skin === 'string') {
    if (!SKINS.includes(flags.skin)) {
      console.error(`未知皮肤 "${flags.skin}"，可选: ${SKINS.join(', ')}`);
      process.exit(1);
    }
    cliPatch.skin = flags.skin;
    if (['plain', 'pill', 'powerline'].includes(flags.skin)) lookPatch.skin = flags.skin;
  }
  if (typeof flags.fill === 'string' && FILL_STYLES.includes(flags.fill)) {
    cliPatch.fill = flags.fill;
  }
  if (typeof flags.bar === 'string') {
    if (!BAR_STYLES.includes(flags.bar)) {
      console.error(`未知进度条样式 "${flags.bar}"，可选: ${BAR_STYLES.join(', ')}`);
      process.exit(1);
    }
    cliPatch.barStyle = flags.bar;
    if (['cells', 'thin', 'ring', 'none'].includes(flags.bar)) lookPatch.bar = flags.bar;
  }
  if (typeof flags.glyphs === 'string') {
    if (!GLYPH_TIERS.includes(flags.glyphs)) {
      console.error(`未知字形套件 "${flags.glyphs}"，可选: ${GLYPH_TIERS.join(', ')}`);
      process.exit(1);
    }
    cliPatch.glyphs = flags.glyphs;
  }
  if (flags['reset-icons']) {
    cliPatch.iconOverrides = {};
  } else if (Array.isArray(multi.icon) && multi.icon.length) {
    const nextOverrides = { ...(prevCli.iconOverrides || {}) };
    for (const pair of multi.icon) {
      if (typeof pair !== 'string' || !pair.includes('=')) continue;
      const idx = pair.indexOf('=');
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      if (!ICON_KEYS.includes(k)) {
        console.error(`未知图标项 "${k}"，可选: ${ICON_KEYS.join(', ')}`);
        process.exit(1);
      }
      if (v === 'default' || v === 'reset') delete nextOverrides[k];
      else if (v === 'none' || v === 'off') nextOverrides[k] = '';
      else nextOverrides[k] = v;
    }
    cliPatch.iconOverrides = nextOverrides;
  }
  if (typeof flags.dense === 'string') lookPatch.dense = flags.dense;
  if (typeof flags.plang === 'string') lookPatch.plang = flags.plang;
  if (typeof flags.mode === 'string') {
    cliPatch.themeMode = flags.mode === 'light' ? 'light' : flags.mode === 'dark' ? 'dark' : 'auto';
  }
  if (flags['subagent-lines'] !== undefined) {
    cliPatch.subagentLines = flags['subagent-lines'] !== 'off' && flags['subagent-lines'] !== 'false' && flags['subagent-lines'] !== '0';
  }
  if (flags['cache-ttl'] !== undefined) {
    cliPatch.cacheTtl = flags['cache-ttl'] !== 'off' && flags['cache-ttl'] !== 'false' && flags['cache-ttl'] !== '0';
  }
  if (flags.multiline !== undefined) {
    cliPatch.multiline = flags.multiline !== 'off' && flags.multiline !== 'false' && flags.multiline !== '0';
  }
  if (flags['right-align'] !== undefined) {
    cliPatch.rightAlign = flags['right-align'] !== 'off' && flags['right-align'] !== 'false' && flags['right-align'] !== '0';
  }
  if (flags.color !== undefined) {
    cliPatch.color = flags.color !== 'off' && flags.color !== 'false';
  }
  if (typeof flags.icons === 'string') {
    cliPatch.glyphs = flags.icons === 'none' || flags.icons === 'off' ? 'ascii' : 'unicode';
  }

  let hideSet = new Set(look.hide || []);
  let hideChanged = false;
  if (typeof flags.hide === 'string') {
    for (const k of flags.hide.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (BAR_ITEMS.includes(k)) {
        hideSet.add(k);
        hideChanged = true;
      } else if (k === 'path') {
        cliPatch.showPath = false;
      } else if (k === 'git') {
        cliPatch.showGit = false;
      }
    }
  }
  if (typeof flags.show === 'string') {
    for (const k of flags.show.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (BAR_ITEMS.includes(k)) {
        hideSet.delete(k);
        hideChanged = true;
      } else if (k === 'path') {
        cliPatch.showPath = true;
      } else if (k === 'git') {
        cliPatch.showGit = true;
      }
    }
  }
  if (hideChanged) lookPatch.hide = [...hideSet];

  if (Object.keys(lookPatch).length) updateLookConfig(lookPatch);
  if (Object.keys(cliPatch).length) updateCliConfig(cliPatch);
  console.log(await printConfigView());
}

async function runDoctor() {
  const settings = readJsonSafe(CLI_SETTINGS_FILE, {}) || {};
  const pricePack = loadPricePack();
  const desktopRunning = await isDesktopPackRunning(80);
  const convCount = (() => {
    try {
      return fs.readdirSync(CLI_CONV_DIR).filter((n) => n.endsWith('.db')).length;
    } catch {
      return 0;
    }
  })();

  let agyVersion = null;
  try {
    agyVersion = execFileSync(process.env.AGY_BIN || 'agy', ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trim();
  } catch {}

  const report = {
    nodeVersion: process.version,
    agyVersion,
    sqliteSupport: true,
    desktopDataDir: DESKTOP_DATA_DIR,
    desktopSharedFound: {
      look: fs.existsSync(LOOK_FILE),
      history: fs.existsSync(HISTORY_FILE),
      remotePrices: fs.existsSync(REMOTE_PRICES_FILE),
    },
    desktopPackRunning: desktopRunning,
    cliDataDir: CLI_DATA_DIR,
    cliConversationsFound: convCount,
    priceSource: pricePack.source,
    statusLine: settings.statusLine || null,
    title: settings.title || null,
    usageIndicators: settings.usageIndicators || null,
    colorScheme: settings.colorScheme || null,
    look: readLookConfig(),
    cliConfig: readCliConfig(),
  };
  console.log(JSON.stringify(report, null, 2));
}

async function main() {
  const [, , cmd = 'today', ...rest] = process.argv;
  const { flags, multi, pos } = parseFlags(rest);

  switch (cmd) {
    case 'statusline':
      await runStatusLine();
      break;
    case 'title':
      await runTitle();
      break;
    case 'today':
      console.log(await printTodayView());
      break;
    case 'stats':
      console.log(printStatsView(pos[0] || flags.days || '7'));
      break;
    case 'calls':
      console.log(printCallsView(pos[0], Number(flags.limit) || 30));
      break;
    case 'tree':
      console.log(printTreeView(pos[0]));
      break;
    case 'speed':
      console.log(printSpeedView());
      break;
    case 'quota':
      console.log(await printQuotaView({ live: Boolean(flags.live) }));
      break;
    case 'config':
    case 'preview':
      await runConfig(flags, multi);
      break;
    case 'sync': {
      const res = await syncRemotePrices();
      if (res.ok) {
        console.log(`价格表同步成功：更新日期 ${res.updated}，共 ${res.modelsCount} 个模型 (${res.source})`);
      } else {
        console.error(`同步失败：${res.error}`);
        process.exit(1);
      }
      break;
    }
    case 'web': {
      const port = Number(flags.port) || 0;
      const srv = await startWebDashboard({ port });
      console.log(`agy-cli-zh 本地看板已启动: ${srv.url}`);
      console.log('按 Ctrl+C 退出服务');
      if (!flags['no-open']) openBrowser(srv.url);
      break;
    }
    case 'doctor':
      await runDoctor();
      break;
    case '-h':
    case '--help':
    case 'help':
      printHelp();
      break;
    default:
      console.error(`未知命令: ${cmd}`);
      printHelp();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
