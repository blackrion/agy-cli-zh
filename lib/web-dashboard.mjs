import crypto from 'node:crypto';
import http from 'node:http';
import {
  buildMergedLedger,
  getDayCallsDetail,
  getSpeedAnalytics,
  resolveAndRecordQuota,
} from './ledger.mjs';
import {
  BAR_ITEMS,
  BAR_ITEM_META,
  GLYPH_SETS,
  ICON_KEYS,
  PALETTES,
  readCliConfig,
  readLookConfig,
  updateCliConfig,
  updateLookConfig,
} from './palettes.mjs';
import { syncRemotePrices } from './remote-prices.mjs';

function sendJson(res, code, data) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function buildOverviewPayload() {
  const ledger = buildMergedLedger({ daysLimit: 400 });
  const speed = getSpeedAnalytics(24);
  const look = readLookConfig();
  const cliConfig = readCliConfig();
  return {
    ledger,
    speed,
    look,
    cliConfig,
    palettes: PALETTES,
    glyphSets: GLYPH_SETS,
    iconKeys: ICON_KEYS,
    barItems: BAR_ITEMS.map((k) => ({ key: k, label: BAR_ITEM_META[k][0], desc: BAR_ITEM_META[k][1] })),
  };
}

export async function startWebDashboard({ port = 0, host = '127.0.0.1' } = {}) {
  const csrfToken = crypto.randomBytes(16).toString('hex');

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${host}`);

    if (url.pathname.startsWith('/api/')) {
      const reqToken = req.headers['x-csrf-token'] || '';
      if (req.method === 'POST' && reqToken !== csrfToken) {
        return sendJson(res, 403, { error: 'invalid token' });
      }
      try {
        if (req.method === 'GET' && url.pathname === '/api/overview') {
          const base = buildOverviewPayload();
          const quota = await resolveAndRecordQuota(null);
          const todayCalls = getDayCallsDetail(base.ledger.today);
          return sendJson(res, 200, { ...base, quota, todayCalls });
        }
        if (req.method === 'GET' && url.pathname === '/api/calls') {
          const day = url.searchParams.get('day') || undefined;
          return sendJson(res, 200, getDayCallsDetail(day));
        }
        if (req.method === 'POST' && url.pathname === '/api/config') {
          let body = '';
          req.on('data', (c) => {
            body += c;
            if (body.length > 20000) req.destroy();
          });
          req.on('end', () => {
            try {
              const payload = JSON.parse(body || '{}');
              const look = payload.look ? updateLookConfig(payload.look) : readLookConfig();
              const cliConfig = payload.cliConfig ? updateCliConfig(payload.cliConfig) : readCliConfig();
              sendJson(res, 200, { ok: true, look, cliConfig });
            } catch (e) {
              sendJson(res, 400, { error: e.message });
            }
          });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/sync-prices') {
          const result = await syncRemotePrices();
          return sendJson(res, result.ok ? 200 : 502, result);
        }
        return sendJson(res, 404, { error: 'not found' });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      return res.end(renderHtml(csrfToken));
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return {
    server,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

function renderHtml(csrfToken) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>agy-cli-zh 用量看板</title>
<style>
  :root {
    --bg: #14161f; --card: #1c1f2e; --card2: #24283b; --fg: #c0caf5; --muted: #737aa2;
    --line: #2f354d; --cost: #f7768e; --q5: #ff9e64; --qw: #e0af68; --cache: #7dcfff;
    --model: #7aa2f7; --ok: #9ece6a; --bad: #db4b4b; --ctx: #bb9af7;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  [data-theme="light"] {
    --bg: #f4f5f9; --card: #ffffff; --card2: #eef0f6; --fg: #2c324c; --muted: #6c7293;
    --line: #dce0ec; --cost: #d62d5c; --q5: #c96200; --qw: #9b6c00; --cache: #00749c;
    --model: #3465d8; --ok: #3a7d2b; --bad: #c42b3c; --ctx: #7b3fe4;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif; background: var(--bg); color: var(--fg); font-size: 13.5px; line-height: 1.5; }
  .wrap { max-width: 1120px; margin: 0 auto; padding: 20px 22px 48px; }
  header { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 18px; }
  header h1 { font-size: 19px; margin: 0; font-weight: 700; letter-spacing: -.01em; }
  .badge { font-size: 11.5px; padding: 2px 8px; border-radius: 999px; background: var(--card2); color: var(--muted); border: 1px solid var(--line); }
  .sp { flex: 1; }
  .tabs { display: flex; gap: 6px; background: var(--card); padding: 4px; border-radius: 10px; border: 1px solid var(--line); }
  .tabs button { border: 0; background: transparent; color: var(--muted); padding: 6px 13px; border-radius: 7px; cursor: pointer; font: inherit; font-weight: 500; }
  .tabs button.on { background: var(--card2); color: var(--fg); }
  .btn { border: 1px solid var(--line); background: var(--card); color: var(--fg); padding: 5px 11px; border-radius: 7px; cursor: pointer; font: inherit; font-size: 12.5px; }
  .btn:hover { background: var(--card2); }
  .btn.pri { border-color: var(--model); color: var(--model); }
  .grid4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin-bottom: 14px; }
  .kpi-title { font-size: 12px; color: var(--muted); margin-bottom: 4px; }
  .kpi-val { font-size: 24px; font-weight: 700; font-family: var(--mono); }
  .kpi-sub { font-size: 12px; color: var(--muted); margin-top: 4px; }
  .bar-bg { height: 7px; border-radius: 999px; background: var(--card2); overflow: hidden; margin-top: 6px; }
  .bar-fill { height: 100%; border-radius: 999px; }
  .sec-hd { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
  .sec-hd h2 { margin: 0; font-size: 15px; font-weight: 600; }
  .pills { display: inline-flex; gap: 4px; background: var(--card2); padding: 2px; border-radius: 7px; }
  .pills button { border: 0; background: transparent; color: var(--muted); padding: 3px 10px; border-radius: 5px; cursor: pointer; font-size: 12px; }
  .pills button.on { background: var(--card); color: var(--fg); }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { padding: 8px 9px; border-bottom: 1px solid var(--line); text-align: left; }
  th { color: var(--muted); font-weight: 500; font-size: 11.5px; }
  td.num, th.num { text-align: right; font-family: var(--mono); }
  tr:hover td { background: rgba(128, 138, 180, 0.06); }
  .costly { color: var(--bad); font-weight: 700; }
  .warn { color: var(--qw); }
  .ok { color: var(--ok); }
  .muted { color: var(--muted); }
  .mono { font-family: var(--mono); }
  .chart-wrap { width: 100%; overflow-x: auto; }
  .chart-svg { width: 100%; height: 190px; display: block; }
  .preview-box { background: #0f111a; color: #c0caf5; border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; font-family: var(--mono); font-size: 12.5px; line-height: 1.8; margin-bottom: 14px; }
  .cfg-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
  .chip-list { display: flex; flex-wrap: wrap; gap: 7px; }
  .chip { border: 1px solid var(--line); background: var(--card2); color: var(--muted); padding: 5px 10px; border-radius: 8px; cursor: pointer; font-size: 12px; }
  .chip.on { border-color: var(--model); color: var(--fg); background: rgba(122,162,247,0.14); }
  .toast { position: fixed; right: 18px; bottom: 18px; background: var(--card2); border: 1px solid var(--model); color: var(--fg); padding: 8px 14px; border-radius: 8px; font-size: 12.5px; display: none; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>agy-cli-zh</h1>
    <span class="badge" id="acct-badge">加载中...</span>
    <span class="badge" id="price-badge"></span>
    <div class="sp"></div>
    <div class="tabs" id="nav-tabs">
      <button data-tab="overview" class="on">每日总览</button>
      <button data-tab="calls">调用明细</button>
      <button data-tab="speed">24h 速度</button>
      <button data-tab="config">外观设置</button>
    </div>
    <button class="btn" id="btn-theme">深/浅色</button>
    <button class="btn" id="btn-refresh">刷新</button>
  </header>

  <div id="view-overview"></div>
  <div id="view-calls" style="display:none"></div>
  <div id="view-speed" style="display:none"></div>
  <div id="view-config" style="display:none"></div>
</div>
<div class="toast" id="toast"></div>

<script>
const CSRF = ${JSON.stringify(csrfToken)};
let DATA = null;
let TAB = 'overview';
let RANGE = 7;
let SELECTED_DAY = '';
let CALLS_DATA = null;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const usd = (v) => { const x = Number(v)||0; if (x < 0.00005) return '$0.00'; if (x < 0.01) return '<$0.01'; if (x < 99.995) return '$' + x.toFixed(2); return '$' + Math.round(x).toLocaleString('en-US'); };
const usdFine = (v) => { const x = Number(v)||0; if (x < 0.00005) return '$0'; return '$' + (x < 0.01 ? x.toFixed(4) : x < 1 ? x.toFixed(3) : x.toFixed(2)); };
const tok = (n) => { const x = Number(n)||0; if (x>=1e6) return (x/1e6).toFixed(2)+'M'; if (x>=1e3) return (x/1e3).toFixed(1)+'k'; return String(Math.round(x)); };
const pad2 = (n) => String(n).padStart(2,'0');
const fmtHm = (ms) => { if (!ms) return '-'; const d = new Date(ms); return (d.getMonth()+1)+'-'+d.getDate()+' '+pad2(d.getHours())+':'+pad2(d.getMinutes()); };
const fmtHms = (ms) => { if (!ms) return '-'; const d = new Date(ms); return pad2(d.getHours())+':'+pad2(d.getMinutes())+':'+pad2(d.getSeconds()); };

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.style.display = 'none'; }, 2800);
}

function applyPaletteTheme() {
  if (!DATA) return;
  const mode = DATA.cliConfig.themeMode === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = mode;
  const pal = DATA.palettes[DATA.look.pal] || DATA.palettes.cometix;
  const p = pal[mode];
  const s = document.documentElement.style;
  s.setProperty('--cost', p.cost);
  s.setProperty('--q5', p.quota);
  s.setProperty('--qw', p.quotaw);
  s.setProperty('--cache', p.cache);
  s.setProperty('--model', p.model);
  s.setProperty('--ok', p.run);
  s.setProperty('--bad', p.crit);
  s.setProperty('--ctx', p.context);
}

async function fetchOverview() {
  const r = await fetch('/api/overview');
  DATA = await r.json();
  if (!SELECTED_DAY) SELECTED_DAY = DATA.ledger.today;
  CALLS_DATA = DATA.todayCalls;
  applyPaletteTheme();
  const acct = DATA.quota.account;
  $('acct-badge').textContent = acct ? (acct.m + (acct.t ? ' · ' + acct.t : '')) : '本机共享账本';
  const ps = DATA.ledger.priceSource;
  $('price-badge').textContent = ps.online ? ('在线价格表 ' + ps.updated) : '内置价格表';
  renderAll();
}

async function fetchDayCalls(day) {
  SELECTED_DAY = day;
  const r = await fetch('/api/calls?day=' + encodeURIComponent(day));
  CALLS_DATA = await r.json();
  renderCalls();
}

async function saveConfig(patch) {
  const r = await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': CSRF },
    body: JSON.stringify(patch),
  });
  const j = await r.json();
  if (!j.ok) return toast('保存失败: ' + (j.error || ''));
  DATA.look = j.look;
  DATA.cliConfig = j.cliConfig;
  applyPaletteTheme();
  renderConfig();
  toast('已保存并同步到共享配置 (look.json)');
}

function renderOverview() {
  const { ledger, quota, todayCalls, speed } = DATA;
  const today = ledger.days[ledger.today] || { totalUsd:0, desktopUsd:0, cliUsd:0, totalCalls:0, totalConvs:0, models:{} };
  const bWk = quota.buckets.find((b) => b.fam === 'gemini' && b.w === 'weekly') || quota.buckets.find((b) => b.w === 'weekly');
  const b5h = quota.buckets.find((b) => b.fam === 'gemini' && b.w === '5h') || quota.buckets.find((b) => b.w === '5h');
  const topSpeed = speed.models[0];

  const allDays = Object.values(ledger.days).filter((d) => d.totalUsd > 0 || d.totalCalls > 0).sort((a,b)=>a.day.localeCompare(b.day));
  const slice = RANGE === 'all' ? allDays : allDays.slice(-RANGE);
  const maxUsd = Math.max(0.01, ...slice.map((d) => d.totalUsd));

  // SVG 堆叠柱状图（桌面 + CLI）
  const W = 900, H = 175, padL = 44, padR = 12, padT = 16, padB = 26;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const colW = slice.length ? plotW / slice.length : plotW;
  const barW = Math.min(34, Math.max(6, colW * 0.62));
  let barsSvg = '';
  slice.forEach((d, i) => {
    const x = padL + i * colW + (colW - barW) / 2;
    const totH = (d.totalUsd / maxUsd) * plotH;
    const cliH = d.totalUsd > 0 ? (d.cliUsd / d.totalUsd) * totH : 0;
    const deskH = Math.max(0, totH - cliH);
    const yDesk = padT + plotH - totH;
    const yCli = padT + plotH - cliH;
    barsSvg += '<g style="cursor:pointer" data-pick-day="'+d.day+'">' +
      '<title>'+d.day+'\\n总计 '+usd(d.totalUsd)+' (桌面 '+usd(d.desktopUsd)+' / CLI '+usd(d.cliUsd)+')\\n调用 '+d.totalCalls+' 次</title>' +
      (deskH > 0 ? '<rect x="'+x.toFixed(1)+'" y="'+yDesk.toFixed(1)+'" width="'+barW.toFixed(1)+'" height="'+deskH.toFixed(1)+'" rx="3" fill="var(--cost)" opacity="0.88"/>' : '') +
      (cliH > 0 ? '<rect x="'+x.toFixed(1)+'" y="'+yCli.toFixed(1)+'" width="'+barW.toFixed(1)+'" height="'+cliH.toFixed(1)+'" rx="3" fill="var(--cache)" opacity="0.95"/>' : '') +
      (slice.length <= 16 || i % Math.ceil(slice.length / 10) === 0 ? '<text x="'+(x+barW/2).toFixed(1)+'" y="'+(H-8)+'" text-anchor="middle" fill="var(--muted)" font-size="10.5">'+d.day.slice(5)+'</text>' : '') +
      '</g>';
  });

  // 合并区间模型表
  const agg = {};
  let sumUsd = 0, sumCli = 0, sumDesk = 0;
  for (const d of slice) {
    sumUsd += d.totalUsd; sumCli += d.cliUsd; sumDesk += d.desktopUsd;
    for (const [m, arr] of Object.entries(d.models || {})) {
      const a = agg[m] || (agg[m] = [0,0,0,0,0,0]);
      for (let i=0;i<6;i++) a[i] += arr[i];
    }
  }
  const mRows = Object.entries(agg).sort((a,b)=>b[1][0]-a[1][0]);

  $('view-overview').innerHTML =
    '<div class="grid4">' +
      '<div class="card"><div class="kpi-title">今日总花费 (桌面 + CLI)</div><div class="kpi-val" style="color:var(--cost)">'+usd(today.totalUsd)+'</div><div class="kpi-sub">桌面 '+usd(today.desktopUsd)+' · CLI '+usd(today.cliUsd)+' · '+today.totalCalls+' 次调用</div></div>' +
      '<div class="card"><div class="kpi-title">当前额度 (5h / 每周)</div><div class="kpi-val" style="color:var(--q5)">'+(b5h?Math.round(b5h.used*100)+'%':'-')+' <span style="color:var(--muted);font-size:16px">/</span> <span style="color:var(--qw)">'+(bWk?Math.round(bWk.used*100)+'%':'-')+'</span></div><div class="kpi-sub">'+(bWk&&bWk.paceDelta!=null?('周额度比匀速'+(bWk.paceDelta>0?'快 ':'慢 ')+Math.abs(bWk.paceDelta)+'%'):'等待额度采样')+(bWk&&bWk.estimate?(' · 预计 → '+Math.round(bWk.estimate.projWeek*100)+'%'):'')+'</div></div>' +
      '<div class="card"><div class="kpi-title">CLI 缓存未命中多花 (今日)</div><div class="kpi-val" style="color:var(--qw)">'+usd(todayCalls.missUsd)+'</div><div class="kpi-sub">今日未命中 '+todayCalls.missCount+' / '+todayCalls.count+' 次调用</div></div>' +
      '<div class="card"><div class="kpi-title">主力模型速度 (CLI 近7天)</div><div class="kpi-val" style="color:var(--ok)">'+(topSpeed?(topSpeed.now||topSpeed.usual||'-')+' <span style="font-size:14px">tok/s</span>':'-')+'</div><div class="kpi-sub">'+(topSpeed?(esc(topSpeed.name)+' · 首字 '+(topSpeed.ttftMed||'-')+'s'):'暂无足够样本')+'</div></div>' +
    '</div>' +
    '<div class="card">' +
      '<div class="sec-hd"><h2>每日花费趋势</h2><span class="muted">区间合计 '+usd(sumUsd)+' (桌面 '+usd(sumDesk)+' · CLI '+usd(sumCli)+') · 点击柱子查看当天 CLI 调用明细</span><div class="sp"></div>' +
      '<span class="muted" style="font-size:12px"><span style="color:var(--cost)">■</span> 桌面 <span style="color:var(--cache);margin-left:6px">■</span> CLI</span>' +
      '<div class="pills">'+[7,30,'all'].map((r)=>'<button data-range="'+r+'" class="'+(RANGE===r?'on':'')+'">'+(r==='all'?'全部':r+'天')+'</button>').join('')+'</div></div>' +
      '<div class="chart-wrap"><svg class="chart-svg" viewBox="0 0 '+W+' '+H+'">' +
        '<line x1="'+padL+'" y1="'+padT+'" x2="'+(W-padR)+'" y2="'+padT+'" stroke="var(--line)" stroke-dasharray="3 3"/>' +
        '<line x1="'+padL+'" y1="'+(padT+plotH)+'" x2="'+(W-padR)+'" y2="'+(padT+plotH)+'" stroke="var(--line)"/>' +
        '<text x="'+(padL-6)+'" y="'+(padT+4)+'" text-anchor="end" fill="var(--muted)" font-size="10.5">'+usd(maxUsd)+'</text>' +
        '<text x="'+(padL-6)+'" y="'+(padT+plotH+3)+'" text-anchor="end" fill="var(--muted)" font-size="10.5">$0</text>' +
        barsSvg +
      '</svg></div>' +
    '</div>' +
    '<div class="card"><div class="sec-hd"><h2>按模型汇总</h2></div><table><thead><tr><th>模型</th><th class="num">花费</th><th class="num">占比</th><th class="num">调用</th><th class="num">输入</th><th class="num">缓存读</th><th class="num">输出</th><th class="num">命中率</th></tr></thead><tbody>' +
      (mRows.map(([m, a]) => {
        const hit = a[3]+a[2] > 0 ? Math.round(a[3]/(a[3]+a[2])*100)+'%' : '-';
        const pct = sumUsd > 0 ? Math.round(a[0]/sumUsd*100)+'%' : '0%';
        return '<tr><td><b>'+esc(m)+'</b></td><td class="num" style="color:var(--cost)">'+usd(a[0])+'</td><td class="num muted">'+pct+'</td><td class="num">'+a[1]+'</td><td class="num">'+tok(a[2])+'</td><td class="num" style="color:var(--cache)">'+tok(a[3])+'</td><td class="num">'+tok(a[5])+'</td><td class="num">'+hit+'</td></tr>';
      }).join('') || '<tr><td colspan="8" class="muted">暂无数据</td></tr>') +
    '</tbody></table></div>';

  $('view-overview').querySelectorAll('[data-range]').forEach((b) => {
    b.onclick = () => { RANGE = b.dataset.range === 'all' ? 'all' : Number(b.dataset.range); renderOverview(); };
  });
  $('view-overview').querySelectorAll('[data-pick-day]').forEach((g) => {
    g.onclick = () => { switchTab('calls'); fetchDayCalls(g.dataset.pickDay); };
  });
}

function renderCalls() {
  const days = Object.keys(DATA.ledger.days).sort().reverse().slice(0, 45);
  const c = CALLS_DATA || { day: SELECTED_DAY, count: 0, totalUsd: 0, missUsd: 0, missCount: 0, rows: [] };
  $('view-calls').innerHTML =
    '<div class="card">' +
      '<div class="sec-hd"><h2>CLI 调用明细</h2>' +
        '<select id="day-sel" class="btn">' + days.map((d) => '<option value="'+d+'"'+(d===SELECTED_DAY?' selected':'')+'>'+d+'</option>').join('') + '</select>' +
        '<span class="muted">共 '+c.count+' 次 · 合计 <b style="color:var(--cost)">'+usd(c.totalUsd)+'</b>'+(c.missCount?' · 缓存未命中 '+c.missCount+' 次 (<span class="warn">+'+usd(c.missUsd)+'</span>)':'')+'</span>' +
      '</div>' +
      '<table><thead><tr><th>时间</th><th>模型</th><th class="num">花费</th><th class="num">命中</th><th class="num">输入</th><th class="num">缓存读</th><th class="num">输出</th><th class="num">首字</th><th class="num">速度</th><th>对话 / 归因</th></tr></thead><tbody>' +
        (c.rows.map((r) => '<tr><td class="mono muted">'+fmtHms(r.at)+'</td><td>'+esc(r.priceModel)+'</td><td class="num '+(r.costly?'costly':'')+'">'+usdFine(r.usd)+'</td><td class="num '+(r.hit!=null&&r.hit<50?'warn':'')+'">'+(r.hit!=null?r.hit+'%':'-')+'</td><td class="num">'+tok(r.inp)+'</td><td class="num" style="color:var(--cache)">'+tok(r.cr)+'</td><td class="num">'+tok(r.out)+'</td><td class="num">'+(r.ttft>0?r.ttft.toFixed(1)+'s':'-')+'</td><td class="num">'+(r.tps!=null?r.tps+' t/s':'-')+'</td><td>'+esc(r.title)+(r.miss?' <span class="warn">[未命中 +'+usdFine(r.miss.usd)+']</span>':'')+'</td></tr>').join('') || '<tr><td colspan="10" class="muted">当天暂无 CLI 调用记录</td></tr>') +
      '</tbody></table>' +
    '</div>';
  $('day-sel').onchange = (e) => fetchDayCalls(e.target.value);
}

function renderSpeed() {
  const sp = DATA.speed;
  const W = 900, H = 180, padL = 42, padR = 16, padT = 18, padB = 26;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const paletteCols = ['var(--model)', 'var(--cost)', 'var(--ok)', 'var(--qw)', 'var(--cache)'];
  const allVals = sp.models.flatMap((m) => m.pts.filter((v) => v != null));
  const maxV = Math.max(60, ...allVals, 100);
  let paths = '';
  sp.models.slice(0, 5).forEach((m, idx) => {
    const col = paletteCols[idx % paletteCols.length];
    let d = '';
    m.pts.forEach((v, i) => {
      if (v == null) return;
      const x = padL + ((i + 0.5) / sp.hours) * plotW;
      const y = padT + (1 - v / maxV) * plotH;
      d += (d ? ' L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
      paths += '<circle cx="'+x.toFixed(1)+'" cy="'+y.toFixed(1)+'" r="3.2" fill="'+col+'"><title>'+esc(m.name)+' · '+v+' tok/s ('+m.ns[i]+' 次)</title></circle>';
    });
    if (d) paths += '<path d="'+d+'" fill="none" stroke="'+col+'" stroke-width="2"/>';
  });
  let xLabels = '';
  for (let i = 0; i < sp.hours; i += 3) {
    const t = new Date(sp.start + i * 3600e3);
    const x = padL + ((i + 0.5) / sp.hours) * plotW;
    xLabels += '<text x="'+x.toFixed(1)+'" y="'+(H-8)+'" text-anchor="middle" fill="var(--muted)" font-size="10.5">'+pad2(t.getHours())+':00</text>';
  }

  $('view-speed').innerHTML =
    '<div class="card"><div class="sec-hd"><h2>最近 24 小时生成速度 (tok/s 中位数)</h2></div>' +
      (allVals.length ? '<svg class="chart-svg" viewBox="0 0 '+W+' '+H+'"><line x1="'+padL+'" y1="'+padT+'" x2="'+(W-padR)+'" y2="'+padT+'" stroke="var(--line)" stroke-dasharray="3 3"/><line x1="'+padL+'" y1="'+(padT+plotH)+'" x2="'+(W-padR)+'" y2="'+(padT+plotH)+'" stroke="var(--line)"/><text x="'+(padL-6)+'" y="'+(padT+4)+'" text-anchor="end" fill="var(--muted)" font-size="10.5">'+Math.round(maxV)+'</text><text x="'+(padL-6)+'" y="'+(padT+plotH+3)+'" text-anchor="end" fill="var(--muted)" font-size="10.5">0</text>'+paths+xLabels+'</svg>' : '<div class="muted">近 24 小时暂无足够 CLI 速度样本</div>') +
      '<table style="margin-top:12px"><thead><tr><th>模型</th><th class="num">近 60m</th><th class="num">7 天平时</th><th class="num">TTFT 中位</th><th class="num">TTFT p90</th><th class="num">样本数</th></tr></thead><tbody>' +
      (sp.models.map((m, i) => '<tr><td><span style="color:'+paletteCols[i%paletteCols.length]+'">●</span> '+esc(m.name)+'</td><td class="num '+(m.slow?'warn':'ok')+'">'+(m.now!=null?m.now+' tok/s':'-')+'</td><td class="num">'+(m.usual!=null?m.usual+' tok/s':'-')+'</td><td class="num">'+(m.ttftMed!=null?m.ttftMed+'s':'-')+'</td><td class="num">'+(m.ttftP90!=null?m.ttftP90+'s':'-')+'</td><td class="num">'+m.totalCalls+'</td></tr>').join('') || '<tr><td colspan="6" class="muted">暂无数据</td></tr>') +
      '</tbody></table></div>';
}

function renderConfig() {
  const { look, cliConfig, palettes, barItems } = DATA;
  const hidden = new Set(look.hide || []);
  const pal = palettes[look.pal] || palettes.cometix;
  const p = pal[cliConfig.themeMode === 'light' ? 'light' : 'dark'];

  $('view-config').innerHTML =
    '<div class="card">' +
      '<div class="sec-hd"><h2>状态栏实时外观预览</h2><span class="muted">修改实时写入共享 look.json（与桌面版 agy-zh-pack 同步）</span><div class="sp"></div><button class="btn pri" id="btn-sync-prices">立即同步在线价格表</button></div>' +
      '<div class="preview-box">' +
        (() => {
          const g = { ...(DATA.glyphSets[cliConfig.glyphs || 'unicode'] || DATA.glyphSets.unicode), ...(cliConfig.iconOverrides || {}) };
          const ic = (k) => (g[k] ? esc(g[k]) + ' ' : '');
          return '<div><span style="color:'+p.model+'">'+ic('model')+'Gemini 4 Neon (High) [Auto]</span> <span style="color:'+p.sep+'">│</span> <span style="color:'+p.context+'">'+ic('ctx')+'28%·145k</span> <span style="color:'+p.sep+'">│</span> <span style="color:'+p.cache+'">'+ic('cache')+(g.cache?'94%':'94% hit')+' 3m</span> <span style="color:'+p.sep+'">│</span> <span style="color:'+p.cost+'">'+ic('today')+(look.plang==='en'?'$12.40 today':'今日 $12.40')+'</span> <span style="color:'+p.sep+'">│</span> <span style="color:'+p.timing+'">'+ic('ttft')+'3.2s</span> · <span style="color:'+p.run+'">'+ic('speed')+'72t/s</span> <span style="color:'+p.sep+'">│</span> <span style="color:'+p.quota+'">5h 18%</span> <span style="color:'+p.sep+'">│</span> <span style="color:'+p.quotaw+'">7d 42%</span> <span style="color:'+p.run+'">↓12%</span></div>';
        })() +
      '</div>' +
      '<div class="cfg-grid">' +
        '<div><div class="kpi-title">布局预设 (preset)</div><div class="chip-list">' +
          [['single','单行全能'],['compact','单行极简'],['pill','单行胶囊'],['powerline','Powerline'],['two-line','经典双行']].map(([k,t]) => '<button class="chip '+(cliConfig.preset===k?'on':'')+'" data-preset="'+k+'">'+t+'</button>').join('') +
        '</div></div>' +
        '<div><div class="kpi-title">配色方案 (pal)</div><div class="chip-list">' +
          Object.entries(palettes).map(([k, v]) => '<button class="chip '+(look.pal===k?'on':'')+'" data-pal="'+k+'">'+esc(v.name)+'</button>').join('') +
        '</div></div>' +
        '<div><div class="kpi-title">进度条 (bar) / 皮肤 (skin) / 密度 / 语言</div><div class="chip-list">' +
          [['pace','双层节奏条'],['eighths','八分位条'],['cells','10格块'],['thin','细条'],['ring','圆环'],['none','纯数字']].map(([k,t]) => '<button class="chip '+((cliConfig.barStyle||look.bar)===k?'on':'')+'" data-bar="'+k+'">'+t+'</button>').join('') +
          [['plain','Plain'],['bracket','[方框]'],['pill','胶囊'],['powerline','Powerline']].map(([k,t]) => '<button class="chip '+((cliConfig.skin||'plain')===k?'on':'')+'" data-skin="'+k+'">'+t+'</button>').join('') +
          [['compact','紧凑'],['full','完整']].map(([k,t]) => '<button class="chip '+(look.dense===k?'on':'')+'" data-dense="'+k+'">'+t+'</button>').join('') +
          [['zh','中文'],['en','English']].map(([k,t]) => '<button class="chip '+(look.plang===k?'on':'')+'" data-plang="'+k+'">'+t+'</button>').join('') +
        '</div></div>' +
        '<div><div class="kpi-title">图标风格套件 (glyphs，严格风格统一)</div><div class="chip-list">' +
          [['unicode','Unicode 几何'],['nerd','Nerd Font'],['emoji','Emoji 彩色'],['ascii','ASCII 纯字符'],['none','无图标']].map(([k,t]) => '<button class="chip '+((cliConfig.glyphs||'unicode')===k?'on':'')+'" data-glyphs="'+k+'">'+t+'</button>').join('') +
          (Object.keys(cliConfig.iconOverrides||{}).length ? '<button class="chip" id="btn-reset-icons">还原自定义图标</button>' : '') +
        '</div></div>' +
      '</div>' +
      '<div style="margin-top:14px"><div class="kpi-title">状态栏显示项开关</div><div class="chip-list">' +
        barItems.map((it) => '<button class="chip '+(!hidden.has(it.key)?'on':'')+'" data-toggle-item="'+it.key+'" title="'+esc(it.desc)+'">'+esc(it.label)+'</button>').join('') +
      '</div></div>' +
    '</div>';

  $('view-config').querySelectorAll('[data-glyphs]').forEach((b) => { b.onclick = () => saveConfig({ cliConfig: { glyphs: b.dataset.glyphs } }); });
  if ($('btn-reset-icons')) $('btn-reset-icons').onclick = () => saveConfig({ cliConfig: { iconOverrides: {} } });
  $('view-config').querySelectorAll('[data-preset]').forEach((b) => { b.onclick = () => saveConfig({ cliConfig: { preset: b.dataset.preset } }); });
  $('view-config').querySelectorAll('[data-pal]').forEach((b) => { b.onclick = () => saveConfig({ look: { pal: b.dataset.pal } }); });
  $('view-config').querySelectorAll('[data-skin]').forEach((b) => { b.onclick = () => saveConfig({ cliConfig: { skin: b.dataset.skin }, look: ['plain','pill','powerline'].includes(b.dataset.skin) ? { skin: b.dataset.skin } : undefined }); });
  $('view-config').querySelectorAll('[data-bar]').forEach((b) => { b.onclick = () => saveConfig({ cliConfig: { barStyle: b.dataset.bar }, look: ['cells','thin','ring','none'].includes(b.dataset.bar) ? { bar: b.dataset.bar } : undefined }); });
  $('view-config').querySelectorAll('[data-dense]').forEach((b) => { b.onclick = () => saveConfig({ look: { dense: b.dataset.dense } }); });
  $('view-config').querySelectorAll('[data-plang]').forEach((b) => { b.onclick = () => saveConfig({ look: { plang: b.dataset.plang } }); });
  $('view-config').querySelectorAll('[data-toggle-item]').forEach((b) => {
    b.onclick = () => {
      const k = b.dataset.toggleItem;
      const next = new Set(DATA.look.hide || []);
      if (next.has(k)) next.delete(k); else next.add(k);
      saveConfig({ look: { hide: [...next] } });
    };
  });
  $('btn-sync-prices').onclick = async () => {
    toast('正在同步在线价格表...');
    const r = await fetch('/api/sync-prices', { method: 'POST', headers: { 'x-csrf-token': CSRF } });
    const j = await r.json();
    if (j.ok) { toast('已更新价格表 (' + j.updated + ', ' + j.modelsCount + ' 个模型)'); fetchOverview(); }
    else toast('同步失败: ' + (j.error || ''));
  };
}

function renderAll() {
  renderOverview();
  renderCalls();
  renderSpeed();
  renderConfig();
}

function switchTab(t) {
  TAB = t;
  $('nav-tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  for (const k of ['overview', 'calls', 'speed', 'config']) {
    $('view-' + k).style.display = k === t ? '' : 'none';
  }
}

$('nav-tabs').querySelectorAll('button').forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
$('btn-refresh').onclick = () => fetchOverview();
$('btn-theme').onclick = () => {
  const next = DATA?.cliConfig?.themeMode === 'light' ? 'dark' : 'light';
  saveConfig({ cliConfig: { themeMode: next } });
};

fetchOverview();
</script>
</body>
</html>`;
}
