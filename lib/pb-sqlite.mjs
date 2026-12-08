import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CLI_CONV_DIR,
  CLI_ROOT,
  CLI_SUMMARY_DB,
  CLI_TITLE_FILE,
  DESKTOP_CONV_DIR,
  mtimeOf,
  readJsonSafe,
} from './paths.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 极简 protobuf 字段读取器（兼容 agy-zh-pack inject.mjs pbGet）
 * wire type 0 -> varint number; wire type 2 -> Buffer subarray
 */
export function pbGet(buf, fieldNum) {
  if (!buf || !buf.length) return undefined;
  let i = 0;
  const vi = () => {
    let x = 0;
    let m = 1;
    let c;
    do {
      c = buf[i++];
      x += (c & 0x7f) * m;
      m *= 128;
    } while ((c & 0x80) && i < buf.length);
    return x;
  };
  while (i < buf.length) {
    const key = vi();
    const k = Math.floor(key / 8);
    const wt = key % 8;
    if (k === 0) return undefined;
    let v;
    if (wt === 0) v = vi();
    else if (wt === 2) {
      const n = vi();
      v = buf.subarray(i, i + n);
      i += n;
    } else if (wt === 1) {
      i += 8;
    } else if (wt === 5) {
      i += 4;
    } else {
      return undefined;
    }
    if (k === fieldNum) return v;
  }
  return undefined;
}

export function pbVarints(buf) {
  const out = [];
  if (!buf || !buf.length) return out;
  let i = 0;
  while (i < buf.length) {
    let x = 0;
    let m = 1;
    let c;
    do {
      c = buf[i++];
      x += (c & 0x7f) * m;
      m *= 128;
    } while ((c & 0x80) && i < buf.length);
    out.push(x);
  }
  return out;
}

export function pbDurationSec(buf) {
  if (!Buffer.isBuffer(buf)) return 0;
  return (pbGet(buf, 1) || 0) + (pbGet(buf, 2) || 0) / 1e9;
}

function pbStr(buf, maxLen = 80) {
  return Buffer.isBuffer(buf) ? buf.toString('utf8').slice(0, maxLen) : '';
}

/**
 * 解析一行 gen_metadata 为结构化调用记录
 * 返回：{ at, model, inp, cr, cw, out, thinkOut, respOut, ttft, stream, displayName, reqId, execId, stepIdx }
 */
export function parseGenRow(data, stepAt, execWhen) {
  const g = Buffer.from(data);
  const execBuf = pbGet(g, 4);
  const execId = pbStr(execBuf, 80);
  const cm = pbGet(g, 1);
  if (!Buffer.isBuffer(cm)) return null;
  const u = pbGet(cm, 4);
  if (!Buffer.isBuffer(u)) return null;

  const inp = pbGet(u, 2) || 0;
  const cw = pbGet(u, 4) || 0;
  const cr = pbGet(u, 5) || 0;
  const thinkOut = pbGet(u, 9) || 0;
  const respOut = pbGet(u, 10) || 0;
  const out = Math.max(pbGet(u, 3) || 0, thinkOut + respOut);
  if (!inp && !cr && !cw && !out) return null;

  const stepsRaw = pbGet(g, 2);
  const stepList = Buffer.isBuffer(stepsRaw)
    ? pbVarints(stepsRaw)
    : typeof stepsRaw === 'number'
      ? [stepsRaw]
      : [];

  let at = 0;
  let stepIdx = -1;
  for (const idx of stepList) {
    if (stepIdx < 0) stepIdx = idx;
    const t = stepAt.get(idx) || 0;
    if (t > 0) {
      at = t;
      stepIdx = idx;
      break;
    }
  }
  if (!at && execId) at = execWhen.get(execId) || 0;
  if (!(at > 0)) return null;

  const model = pbStr(pbGet(cm, 19), 80) || 'unknown';
  const ttft = Math.round(pbDurationSec(pbGet(cm, 11)) * 1000) / 1000;
  const stream = Math.round(pbDurationSec(pbGet(cm, 12)) * 1000) / 1000;
  const displayName = pbStr(pbGet(cm, 21), 80);
  const reqId = pbStr(pbGet(u, 11), 80);

  return {
    at,
    model,
    inp,
    cr,
    cw,
    out,
    thinkOut,
    respOut,
    ttft,
    stream,
    displayName,
    reqId,
    execId,
    stepIdx,
  };
}

/**
 * 只读打开对话 SQLite 数据库，解析所有调用记录与元信息
 * 若数据库未被 CLI 打开（无 -wal 文件），优先 immutable 只读避免改动 -shm
 */
export function openReadOnlyDb(dbPath) {
  const hasWal = fs.existsSync(`${dbPath}-wal`);
  if (!hasWal) {
    try {
      const uri = `file:${encodeURI(dbPath)}?immutable=1`;
      return new DatabaseSync(uri, { readOnly: true });
    } catch {}
  }
  return new DatabaseSync(dbPath, { readOnly: true });
}

export function dbEffectiveMtime(dbPath) {
  return Math.max(mtimeOf(dbPath), mtimeOf(`${dbPath}-wal`));
}

export function readConversationCalls(dbPath) {
  let db = null;
  try {
    db = openReadOnlyDb(dbPath);
    const stepAt = new Map();
    const execWhen = new Map();
    for (const r of db.prepare('select idx, metadata from steps').iterate()) {
      if (!r.metadata) continue;
      const m = Buffer.from(r.metadata);
      const ts = pbGet(m, 1);
      const sec = Buffer.isBuffer(ts) ? pbGet(ts, 1) : 0;
      if (!(sec > 0)) continue;
      const ms = sec * 1000;
      stepAt.set(Number(r.idx), ms);
      const exec = pbGet(m, 12);
      if (Buffer.isBuffer(exec)) {
        const eid = exec.toString('utf8');
        if (!execWhen.has(eid)) execWhen.set(eid, ms);
      }
    }
    const calls = [];
    for (const r of db.prepare('select data from gen_metadata order by rowid').iterate()) {
      if (!r.data) continue;
      const c = parseGenRow(r.data, stepAt, execWhen);
      if (c) calls.push(c);
    }
    return calls;
  } finally {
    try {
      db && db.close();
    } catch {}
  }
}

export function callDedupeKey(convId, c) {
  return c.reqId || `${convId}:${c.at}:${c.inp}:${c.out}`;
}

/**
 * 读取对话的压缩次数（检查 brain/<id>/.system_generated/logs/transcript.jsonl 中的 CHECKPOINT）
 */
export function readCompactionCount(convId, baseRoot = CLI_ROOT) {
  if (!convId || !UUID_RE.test(convId)) return 0;
  const dir = path.join(baseRoot, 'brain', convId, '.system_generated', 'logs');
  for (const fname of ['transcript.jsonl', 'transcript_full.jsonl']) {
    const f = path.join(dir, fname);
    try {
      const text = fs.readFileSync(f, 'utf8');
      const matches = text.match(/"type"\s*:\s*"CHECKPOINT"/g);
      return matches ? matches.length : 0;
    } catch {}
  }
  return 0;
}

/**
 * 列出对话目录里所有 UUID.db 文件
 */
export function listConvDbs(dir = CLI_CONV_DIR) {
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => /^[0-9a-f-]{36}\.db$/i.test(n))
      .map((name) => ({
        name,
        id: name.slice(0, -3),
        file: path.join(dir, name),
      }));
  } catch {
    return [];
  }
}

function cleanPreview(s) {
  return String(s || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\/[\w-]+\s+/, '')
    .slice(0, 60);
}

/**
 * 读取 CLI 对话标题映射 { convId: title }
 */
export function readCliTitles() {
  const map = {};
  const metaJson = readJsonSafe(CLI_TITLE_FILE, null);
  for (const [id, c] of Object.entries(metaJson?.conversations || {})) {
    const t = c?.summary?.Title;
    if (UUID_RE.test(id) && typeof t === 'string' && t.trim()) {
      map[id] = t.trim().slice(0, 80);
    }
  }
  if (mtimeOf(CLI_SUMMARY_DB) > 0) {
    let db = null;
    try {
      db = openReadOnlyDb(CLI_SUMMARY_DB);
      for (const r of db.prepare('select conversation_id as id, title, preview from conversation_summaries').iterate()) {
        const id = String(r.id || '');
        if (!UUID_RE.test(id)) continue;
        const t = String(r.title || '').trim().slice(0, 80) || cleanPreview(r.preview);
        if (t) map[id] = t;
      }
    } catch {}
    finally {
      try { db && db.close(); } catch {}
    }
  }
  return map;
}

/**
 * 从 conversation_summaries.db 读取父子对话树（支持 Swarm 多 worker 和嵌套子代理）
 * 返回：{ rootId, nodes: [{ id, parentId, agentName, title, status, running, stepCount, depth }] }
 */
export function readConversationTree(convId) {
  if (!convId || !UUID_RE.test(convId)) return { rootId: convId || '', nodes: [] };
  if (mtimeOf(CLI_SUMMARY_DB) <= 0) return { rootId: convId, nodes: [] };
  let db = null;
  try {
    db = openReadOnlyDb(CLI_SUMMARY_DB);
    const rows = db
      .prepare(
        'select conversation_id as id, title, preview, agent_name as agentName, parent_conversation_id as parentId, status, step_count as stepCount, nesting_depth as depth, killed from conversation_summaries'
      )
      .all();
    const byId = new Map();
    const children = new Map();
    for (const r of rows) {
      const id = String(r.id || '');
      if (!UUID_RE.test(id)) continue;
      const parentId = String(r.parentId || '');
      const node = {
        id,
        parentId: UUID_RE.test(parentId) ? parentId : '',
        agentName: String(r.agentName || '').trim(),
        title: String(r.title || '').trim().slice(0, 80) || cleanPreview(r.preview),
        status: String(r.status || ''),
        running: /RUNNING/i.test(String(r.status || '')) && !Number(r.killed),
        stepCount: Number(r.stepCount) || 0,
        depth: Number(r.depth) || 0,
      };
      byId.set(id, node);
      if (node.parentId) {
        if (!children.has(node.parentId)) children.set(node.parentId, []);
        children.get(node.parentId).push(node);
      }
    }

    // 向上回溯到真正的根对话（最多 8 层防止异常环）
    let rootId = convId;
    for (let i = 0; i < 8; i++) {
      const cur = byId.get(rootId);
      if (!cur || !cur.parentId || !byId.has(cur.parentId)) break;
      rootId = cur.parentId;
    }

    // BFS 收集整棵树
    const nodes = [];
    const visited = new Set();
    const queue = [rootId];
    while (queue.length) {
      const id = queue.shift();
      if (visited.has(id)) continue;
      visited.add(id);
      const n = byId.get(id);
      if (n) nodes.push(n);
      for (const ch of children.get(id) || []) {
        if (!visited.has(ch.id)) queue.push(ch.id);
      }
    }
    return { rootId, nodes };
  } catch {
    return { rootId: convId, nodes: [] };
  } finally {
    try {
      db && db.close();
    } catch {}
  }
}

/**
 * 读取桌面版对话标题（若有）
 */
export function readDesktopConvFile(convId) {
  if (!convId || !UUID_RE.test(convId)) return null;
  const f = path.join(DESKTOP_CONV_DIR, `${convId}.db`);
  return mtimeOf(f) > 0 ? f : null;
}
