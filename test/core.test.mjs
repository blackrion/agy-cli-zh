import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPriceRules,
  calcCallCost,
  fmtUsd,
  priceFor,
  sameModel,
  scanCacheMisses,
} from '../lib/prices.mjs';
import {
  computeWeeklyEstimate,
  noteQuota,
  parseQuotaFromMeta,
  parseQuotaFromUsageJson,
  recordReset,
} from '../lib/quota.mjs';
import { calcDecodeTps } from '../lib/ledger.mjs';
import { contrastRatio, displayWidth, readableColor, stripAnsi } from '../lib/palettes.mjs';
import { renderBar, renderStatusLine, renderWindowTitle, simplifyModelName } from '../lib/statusline.mjs';
import { startWebDashboard } from '../lib/web-dashboard.mjs';

test('pricing handles time-based price cutovers accurately', () => {
  const beforeCut = Date.parse('2026-11-30T00:00:00Z');
  const afterCut = Date.parse('2026-12-02T00:00:00Z');
  const pBefore = priceFor('gemini-4-carbon', beforeCut);
  const pAfter = priceFor('gemini-4-carbon', afterCut);
  assert.equal(pBefore.p.in, 2);
  assert.equal(pBefore.p.out, 10);
  assert.equal(pAfter.p.in, 4);
  assert.equal(pAfter.p.out, 20);

  const cc = calcCallCost({ inp: 1_000_000, cr: 1_000_000, cw: 0, out: 100_000 }, 'gemini-4-neon', afterCut);
  // 3 + 0.15 + 1.5 = 4.65
  assert.ok(Math.abs(cc.usd - 4.65) < 1e-6);
});

test('remote prices override builtin tiers and register extra models', () => {
  const { rules, source } = buildPriceRules({
    schema: 1,
    updated: '2026-12-08',
    models: {
      'gemini-4-neon': { title: 'Gemini 4 Neon', t: [[null, { in: 3.5, cache: 0.1, out: 14 }]] },
      'gemini-5-alpha': { title: 'Gemini 5 Alpha', t: [[null, { in: 6, cache: 0.3, out: 30 }]] },
      'claude-opus-5-5': { title: 'Claude Opus 5.5', t: [[null, { in: 4, cache: 0.2, cw: 5, out: 20 }]] },
    },
  });
  assert.equal(source.online, true);
  assert.equal(priceFor('gemini-4-neon', Date.now(), rules).p.in, 3.5);
  assert.equal(priceFor('gemini-5-alpha', Date.now(), rules).p.out, 30);
});

test('sameModel detects mismatch between UI label and API model', () => {
  assert.equal(sameModel('Gemini 4 Neon (High)', 'gemini-4-neon'), true);
  assert.equal(sameModel('Claude Opus 5.5 (High)', 'claude-opus-5-5-high'), true);
  assert.equal(sameModel('Gemini 3.8 Flash (High)', 'gemini-3.8-flash-n'), false);
  assert.equal(sameModel('Orchestrator (Neon)', 'gemini-pro-orchestrator'), null);
});

test('scanCacheMisses attributes pause and compaction misses', () => {
  const t0 = Date.parse('2026-12-08T10:00:00Z');
  const calls = [
    { at: t0, model: 'gemini-4-neon', inp: 50000, cr: 0, cw: 0, out: 500, ttft: 2, stream: 5 },
    { at: t0 + 180_000, model: 'gemini-4-neon', inp: 55000, cr: 0, cw: 0, out: 500, ttft: 2, stream: 5 },
    { at: t0 + 190_000, model: 'gemini-4-neon', inp: 25000, cr: 0, cw: 0, out: 400, ttft: 1, stream: 3 },
  ];
  const misses = scanCacheMisses(calls);
  assert.equal(misses[0], null);
  assert.equal(misses[1].cause, 'wait');
  assert.ok(misses[1].tok >= 50000);
  assert.ok(misses[1].usd > 0.1);
  assert.equal(misses[2].cause, 'compact');
});

test('quota segmentation handles period reset and glitch revocation', () => {
  const qs = {};
  const lists = { resets: [], cycles: [] };
  const t0 = Date.parse('2026-12-08T01:00:00Z');
  const rOld = t0 + 3 * 86400e3;
  const rNew = t0 + 7 * 86400e3;

  const fire = (at, used, reset) => {
    const b = { id: 'gemini-weekly', name: 'Gemini Models', w: 'weekly', used, reset };
    noteQuota(qs, [b], () => null, at, (bucket, ev) => recordReset(lists, 'acct1', bucket, at, ev));
  };

  fire(t0, 0.2, rOld);
  fire(t0 + 60e3, 0.25, rOld);
  // Glitch: reset jumps to new period with 0 usage
  fire(t0 + 120e3, 0, rNew);
  assert.equal(lists.resets.length, 1);
  // Jumps back to old period -> should revoke false early reset
  fire(t0 + 180e3, 0.26, rOld);
  assert.equal(lists.resets.length, 0);
  assert.ok(Math.abs(qs['gemini-weekly'].u - 0.06) < 1e-4);
});

test('parseQuotaFromMeta and computeWeeklyEstimate compute projections', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  const buckets = parseQuotaFromMeta(
    {
      quota: {
        'gemini-5h': { remaining_fraction: 0.7, reset_in_seconds: 3600 },
        'gemini-weekly': { remaining_fraction: 0.6, reset_in_seconds: 3 * 86400 },
      },
    },
    now
  );
  assert.equal(buckets.length, 2);
  const wk = buckets.find((b) => b.id === 'gemini-weekly');
  assert.equal(wk.used, 0.4);

  const samples = [
    [now - 24 * 3600e3, 'gemini-weekly', 0.25, wk.reset],
    [now, 'gemini-weekly', 0.4, wk.reset],
  ];
  const est = computeWeeklyEstimate(samples, now);
  assert.ok(est['gemini-weekly'].proj24 > 0.8);
  assert.ok(est['gemini-weekly'].projWeek > 0.6);
});

test('simplifyModelName and WCAG contrast helper work as expected', () => {
  const m1 = simplifyModelName('Gemini 4 Neon (High)');
  assert.equal(m1.full, 'Gemini 4 Neon (High)');
  assert.equal(m1.compact, 'Neon H');
  assert.equal(m1.minimal, 'Neon');

  const m2 = simplifyModelName('Claude Opus 5.5 (XHigh)');
  assert.equal(m2.compact, 'Opus 5.5 XH');

  const safeFg = readableColor('#333333', '#ffffff', '#1a1b26', 4.5);
  assert.ok(contrastRatio(safeFg, '#1a1b26') >= 4.5);
});

test('pace bar and eighths bar render compactly', () => {
  const paceOut = renderBar({
    used: 0.4,
    elapsed: 0.6,
    style: 'pace',
    cells: 5,
    fillHex: '#ff9e64',
    trackHex: '#292e42',
    elapsedHex: '#737aa2',
    colorOn: true,
    glyphTier: 'unicode',
  });
  assert.equal(stripAnsi(paceOut), '▀▀▀▀▀');

  const eighthsOut = renderBar({
    used: 0.35,
    style: 'eighths',
    cells: 5,
    fillHex: '#7aa2f7',
    trackHex: '#292e42',
    colorOn: true,
    glyphTier: 'unicode',
  });
  assert.equal(displayWidth(eighthsOut), 5);
});

test('renderStatusLine fits single-line across wide, medium, and narrow terminals', async () => {
  const sample = {
    model: { display_name: 'Gemini 4 Neon (High)', id: 'gemini-4-neon-high' },
    context_window: { used_percentage: 42, used_tokens: 215000, max_tokens: 512000 },
    agent_state: 'thinking',
    cycle_mode: 'auto',
    workspace: { current_dir: '/workspace/demo-project' },
    quota: {
      'gemini-5h': { remaining_fraction: 0.65, reset_in_seconds: 5400 },
      'gemini-weekly': { remaining_fraction: 0.82, reset_in_seconds: 4 * 86400 },
    },
    subagents: [{ role: 'Codebase Researcher', model: 'Gemini 4 Hydrogen (High)', status: 'running' }],
  };

  for (const w of [140, 100, 72]) {
    const lines = await renderStatusLine(
      { ...sample, terminal_width: w },
      {
        readonly: true,
        look: { pal: 'tokyo-night', bar: 'cells', dense: 'compact', plang: 'zh', hide: [] },
        cliConfig: {
          themeMode: 'dark', color: true, glyphs: 'unicode', skin: 'plain', fill: 'tinted',
          barStyle: 'pace', showGit: true, showPath: true, showMode: true, multiline: false, rightAlign: true,
        },
      }
    );
    // Default single-line: subagents fold into compact ◆N badge on the same line (never dumps multiline prompts)
    assert.equal(lines.length, 1);
    assert.ok(displayWidth(lines[0]) <= w, `width ${displayWidth(lines[0])} exceeded ${w}: ${stripAnsi(lines[0])}`);
    const plain = stripAnsi(lines[0]);
    assert.match(plain, /Neon/);
    assert.match(plain, /42%/);
    assert.match(plain, /35%/);
    assert.match(plain, /18%/);
  }

  // Verify multiline subagent brief sanitization when subagentLines is enabled
  const subLines = await renderStatusLine(
    {
      ...sample,
      terminal_width: 120,
      subagents: [{ role: 'You are a very long multiline\nprompt that must never\noverflow the terminal', status: 'running' }],
    },
    {
      readonly: true,
      look: { pal: 'tokyo-night', bar: 'cells', dense: 'compact', plang: 'zh', hide: [] },
      cliConfig: {
        themeMode: 'light', color: true, glyphs: 'unicode', skin: 'plain', fill: 'tinted',
        barStyle: 'pace', showGit: false, showPath: false, showMode: true, multiline: false, rightAlign: true, subagentLines: true,
      },
    }
  );
  assert.equal(subLines.length, 2);
  assert.ok(!subLines[1].includes('\n'));
  assert.ok(displayWidth(subLines[1]) <= 60);

  // Verify context_window total tokens includes cache_read_input_tokens (not just uncached 2.8k)
  const ctxLines = await renderStatusLine(
    {
      model: { display_name: 'Gemini 4 Neon (High)' },
      context_window: {
        used_percentage: 32,
        context_window_size: 512000,
        current_usage: { input_tokens: 2800, cache_read_input_tokens: 161000 },
      },
      terminal_width: 140,
    },
    {
      readonly: true,
      look: { pal: 'tokyo-night', bar: 'cells', dense: 'compact', plang: 'zh', hide: [] },
      cliConfig: {
        themeMode: 'light', color: true, glyphs: 'unicode', skin: 'plain', fill: 'tinted',
        barStyle: 'pace', showGit: false, showPath: false, showMode: false, multiline: false, rightAlign: true,
      },
    }
  );
  assert.match(stripAnsi(ctxLines[0]), /164k/);

  // Verify bracket & pill skins
  for (const skin of ['bracket', 'pill']) {
    const lines = await renderStatusLine(
      { ...sample, subagents: [], terminal_width: 130 },
      {
        readonly: true,
        look: { pal: 'tokyo-night', bar: 'cells', dense: 'compact', plang: 'zh', hide: [] },
        cliConfig: {
          themeMode: 'dark', color: true, glyphs: 'unicode', skin, fill: 'tinted',
          barStyle: 'pace', showGit: false, showPath: false, showMode: true, multiline: false, rightAlign: true,
        },
      }
    );
    assert.equal(lines.length, 1);
    assert.ok(displayWidth(lines[0]) <= 130);
  }

  assert.equal(fmtUsd(0.004), '<$0.01');
  assert.equal(fmtUsd(128.4), '$128');

  // Verify zero-noise conditional badges (sandbox no-net, background_tasks, pending_input, jj vcs)
  const badgeLines = await renderStatusLine(
    {
      model: { display_name: 'Gemini 4 Neon (High)' },
      workspace: { current_dir: '/workspace/demo-project' },
      vcs: { type: 'jj', branch: 'feat-kms', dirty: true },
      sandbox: { enabled: true, allow_network: false },
      background_tasks: [{ id: 't1' }, { id: 't2' }],
      pending_input_count: 1,
      terminal_width: 150,
    },
    {
      readonly: true,
      look: { pal: 'tokyo-night', bar: 'cells', dense: 'compact', plang: 'zh', hide: [] },
      cliConfig: {
        themeMode: 'light', color: true, glyphs: 'unicode', skin: 'plain', fill: 'tinted',
        barStyle: 'pace', showGit: true, showPath: true, showMode: false, multiline: false, rightAlign: true,
      },
    }
  );
  const badgePlain = stripAnsi(badgeLines[0]);
  assert.match(badgePlain, /jj:feat-kms\*/);
  assert.match(badgePlain, /⊘ 无网/);
  assert.match(badgePlain, /❖ 2/);
  assert.match(badgePlain, /\+1队/);

  // Verify unified glyph tiers (unicode / emoji / ascii / none) & custom per-item icon override
  const emojiLines = await renderStatusLine(
    {
      model: { display_name: 'Gemini 4 Neon (High)' },
      context_window: { used_percentage: 30, used_tokens: 150000, max_tokens: 512000 },
      workspace: { current_dir: '/workspace/demo-project' },
      terminal_width: 150,
    },
    {
      readonly: true,
      look: { pal: 'tokyo-night', bar: 'cells', dense: 'compact', plang: 'zh', hide: [] },
      cliConfig: {
        themeMode: 'light', color: true, glyphs: 'emoji', iconOverrides: { model: '★' },
        skin: 'plain', fill: 'tinted', barStyle: 'pace', showGit: false, showPath: true, showMode: false, multiline: false, rightAlign: true,
      },
    }
  );
  const emojiPlain = stripAnsi(emojiLines[0]);
  assert.match(emojiPlain, /★ Gemini 4 Neon/);
  assert.match(emojiPlain, /🧠 30%/);
  assert.match(emojiPlain, /📁 demo-project/);
  assert.ok(displayWidth(emojiLines[0]) <= 150);
});

test('agy 1.5.28-1.5.32 schema adaptation: quota omission, countOnly, task_count, auto-compact ceiling, vim, banked_resets, cost, waiting subagents, title', async () => {
  const now = Date.parse('2026-12-17T01:00:00Z');

  // 1) agy 1.5.28+: omitted remaining_fraction with reset_time must NOT report 100% used; remaining_amount produces countOnly bucket
  const qBuckets = parseQuotaFromMeta(
    {
      quota: {
        'gemini-5h': { reset_time: '2026-12-17T06:00:00Z' },
        '3p-weekly': { remaining_amount: 12, reset_in_seconds: 86400 },
      },
    },
    now
  );
  assert.equal(qBuckets.length, 1);
  assert.equal(qBuckets[0].id, '3p-weekly');
  assert.equal(qBuckets[0].countOnly, true);
  assert.equal(qBuckets[0].remainingAmount, 12);

  // 2) agy 1.5.22+: parseQuotaFromUsageJson parses `agy usage --json`
  const usageBuckets = parseQuotaFromUsageJson(
    {
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.36, reset_time: '2026-12-20T01:00:45Z' },
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.9, reset_time: '2026-12-17T04:05:06Z' },
              ],
            },
          ],
        },
      },
    },
    now
  );
  assert.equal(usageBuckets.length, 2);
  assert.equal(usageBuckets.find((b) => b.id === 'gemini-weekly').used, 0.64);

  // 3) agy 1.5.30 auto-compaction ceiling: 40k used with 20% of 200k ceiling in 1M window must NOT inflate to 200k
  const ceilingLines = await renderStatusLine(
    {
      model: { id: 'gemini-4-neon', display_name: 'Gemini 4 Neon', effort: 'high' },
      agent: { name: 'architect' },
      context_window: {
        context_window_size: 1048576,
        used_percentage: 20,
        current_usage: { input_tokens: 5000, cache_read_input_tokens: 35000 },
      },
      exceeds_200k_tokens: false,
      vim: { mode: 'INSERT' },
      task_count: 3,
      artifact_count: 2,
      banked_resets: { total_remaining: 2, claimable_count: 1 },
      battle: { status: 'active', focused_arm: 2 },
      subagents: [
        { name: 'w1', role: 'Verifier', status: 'running' },
        { name: 'w2', role: 'Builder', status: 'waiting' },
      ],
      tool_confirmation_pending: true,
      cost: { total_usd: 1.25, subagent_usd: 0.45, estimated: true },
      terminal_width: 180,
    },
    {
      readonly: true,
      look: { pal: 'tokyo-night', bar: 'cells', dense: 'compact', plang: 'zh', hide: [] },
      cliConfig: {
        themeMode: 'dark', color: true, glyphs: 'unicode', skin: 'plain', fill: 'tinted',
        barStyle: 'pace', showGit: false, showPath: false, showMode: false, multiline: false, rightAlign: true,
      },
    }
  );
  const plain = stripAnsi(ceilingLines[0]);
  assert.match(plain, /\[INS\]/);
  assert.match(plain, /Gemini 4 Neon \(High\)/);
  assert.match(plain, /@architect/);
  assert.match(plain, /20%·40\.0k/);
  assert.doesNotMatch(plain, /210k|209k/);
  assert.match(plain, /❖ 3/);
  assert.match(plain, /☰ 2/);
  assert.match(plain, /↻\+1券/);
  assert.match(plain, /⚔B/);
  assert.match(plain, /Approve/);
  assert.match(plain, /2代理\(1等\)·\$0\.45/);
  assert.match(plain, /\$1\.25/);

  // 4) renderWindowTitle produces clean single-line plain text
  const title = renderWindowTitle(
    {
      cwd: '/Users/rain/MacOps',
      conversation_title: '适配 agy 1.5.32 statusline\n多行测试',
      model: { display_name: 'Gemini 4 Neon (High)' },
      context_window: { used_percentage: 42.4 },
      tool_confirmation_pending: true,
      subagents: [{ name: 'w1', status: 'waiting' }],
    },
    { look: { plang: 'zh' } }
  );
  assert.equal(title, '[?审批] MacOps — 适配 agy 1.5.32 statusline 多行测试 (Neon 42% 1sub)');
  assert.ok(!title.includes('\n'));
  assert.ok(!/\x1b/.test(title));
});

test('calcDecodeTps matches Magpie decode-only speed and filters short/burst outliers', () => {
  // Normal call: 591 tokens over 2.80s stream (7.72s ttft excluded) -> ~211 t/s
  const normal = calcDecodeTps({ out: 591, thinkOut: 182, respOut: 409, ttft: 7.722, stream: 2.8 });
  assert.equal(Math.round(normal), 211);

  // Short tool-call sample (<60 out or <0.25s stream) must be ignored instead of showing 5 t/s
  assert.equal(calcDecodeTps({ out: 39, thinkOut: 8, respOut: 31, ttft: 7.149, stream: 0.111 }), 0);
  assert.equal(calcDecodeTps({ out: 80, ttft: 5.0, stream: 0.12 }), 0);

  // Held burst after long wait (stream < 1s && ttft > 4*stream, e.g. buffered tool-call payload) must be filtered out
  assert.equal(calcDecodeTps({ out: 540, thinkOut: 102, respOut: 438, ttft: 10.26, stream: 0.35 }), 0);
  assert.equal(calcDecodeTps({ out: 3162, thinkOut: 70, respOut: 3092, ttft: 25.08, stream: 0.46 }), 0);
});

test('visual polish: Material 8-step dynamic ring, per-cell gradient bar, Approve reverse badge, effort color hierarchy', async () => {
  const matLines = await renderStatusLine(
    {
      model: { id: 'gemini-4-neon', display_name: 'Gemini 4 Neon', effort: 'xhigh' },
      context_window: { used_percentage: 50, used_tokens: 250000, context_window_size: 1048576 },
      tool_confirmation_pending: true,
      quota: {
        'gemini-5h': { remaining_fraction: 0.25, reset_in_seconds: 3600 },
        'gemini-weekly': { remaining_fraction: 0.35, reset_in_seconds: 250000 },
      },
      terminal_width: 150,
    },
    {
      readonly: true,
      look: { pal: 'tokyo-night', bar: 'cells', dense: 'compact', plang: 'zh', hide: [] },
      cliConfig: {
        themeMode: 'dark', color: true, glyphs: 'material', skin: 'plain', fill: 'tinted',
        barStyle: 'pace', showGit: false, showPath: false, showMode: false, multiline: false, rightAlign: true,
      },
    }
  );
  // 50% -> Material 4/8 slice ring (\u{f0aa1})
  assert.match(stripAnsi(matLines[0]), /\u{f0aa1} 50%/u);
  // Approve urgent badge renders background ANSI (48;2;...)
  assert.match(matLines[0], /48;2;\d+;\d+;\d+m[^\x1b]*Approve/);
  assert.ok(displayWidth(matLines[0]) <= 150);

  // Per-cell gradient bar emits distinct RGB colors across cells
  const gradBar = renderBar({
    used: 0.8,
    elapsed: 0.5,
    style: 'pace',
    cells: 5,
    fillHex: '#ff9e64',
    gradientColors: ['#73daca', '#e0af68', '#db4b4b'],
    trackHex: '#292e42',
    elapsedHex: '#565f89',
    colorOn: true,
    glyphTier: 'material',
  });
  const fgMatches = [...gradBar.matchAll(/38;2;(\d+;\d+;\d+)/g)].map((m) => m[1]);
  assert.ok(new Set(fgMatches).size >= 3, `expected gradient colors, got: ${fgMatches.join(', ')}`);
});

test('web dashboard serves HTML and overview JSON API on localhost', async () => {
  const srv = await startWebDashboard({ port: 0 });
  try {
    const htmlRes = await fetch(`${srv.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /agy-cli-zh/);

    const apiRes = await fetch(`${srv.url}/api/overview`);
    assert.equal(apiRes.status, 200);
    const data = await apiRes.json();
    assert.ok(data.ledger && data.look && data.quota && data.speed);

    // POST without CSRF token must be rejected
    const badPost = await fetch(`${srv.url}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ look: { pal: 'nord' } }),
    });
    assert.equal(badPost.status, 403);
  } finally {
    await srv.close();
  }
});
