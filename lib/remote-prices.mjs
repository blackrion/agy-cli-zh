import {
  REMOTE_PRICES_FILE,
  REMOTE_STATE_FILE,
  readJsonSafe,
  writeFileSafe,
} from './paths.mjs';
import { loadPricePack, validateRemotePrices } from './prices.mjs';

const REPO = 'ncdeng/agy-zh-pack';
const SOURCES = [
  `https://cdn.jsdelivr.net/gh/${REPO}@main/data/prices.json`,
  `https://raw.githubusercontent.com/${REPO}/main/data/prices.json`,
];

export async function syncRemotePrices({ timeoutMs = 8000 } = {}) {
  let lastErr = null;
  for (const url of SOURCES) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'user-agent': 'agy-cli-zh/1.0' },
      });
      clearTimeout(timer);
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status} (${url})`);
        continue;
      }
      const text = await res.text();
      const parsed = JSON.parse(text);
      if (!validateRemotePrices(parsed)) {
        lastErr = new Error(`Invalid prices.json schema from ${url}`);
        continue;
      }
      writeFileSafe(REMOTE_PRICES_FILE, JSON.stringify(parsed));
      const state = readJsonSafe(REMOTE_STATE_FILE, {}) || {};
      state.pricesAt = Date.now();
      state.pricesSource = url;
      state.pricesUpdated = parsed.updated || '';
      writeFileSafe(REMOTE_STATE_FILE, JSON.stringify(state));
      loadPricePack(true);
      return {
        ok: true,
        updated: parsed.updated || '',
        modelsCount: Object.keys(parsed.models || {}).length,
        source: url,
      };
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }
  return {
    ok: false,
    error: lastErr ? lastErr.message : 'Unable to fetch remote prices',
  };
}
