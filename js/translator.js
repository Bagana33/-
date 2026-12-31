// Progressive foreground-first batch translator with local caching & clean abort handling.
import { cueContext } from './captions.js';

const CACHE_KEY = 'mcc_web_translation_cache_v1';
const MAX_CACHE_ENTRIES = 2000;

export class TranslationCache {
  constructor() {
    this.map = new Map();
    this.load();
  }
  load() {
    try {
      const raw = globalThis.localStorage?.getItem(CACHE_KEY);
      if (!raw) return;
      const entries = JSON.parse(raw);
      if (!Array.isArray(entries)) return;
      for (const [k, v] of entries.slice(-MAX_CACHE_ENTRIES)) {
        if (typeof k === 'string' && typeof v === 'string') this.map.set(k, v);
      }
    } catch { /* ignore corrupt cache */ }
  }
  key(text, topic = '') {
    return `${String(topic || '').trim().toLowerCase().slice(0, 60)}||${String(text || '').replace(/\s+/g, ' ').trim()}`;
  }
  get(text, topic = '') {
    return this.map.get(this.key(text, topic));
  }
  set(text, value, topic = '') {
    const k = this.key(text, topic);
    this.map.delete(k);
    this.map.set(k, value);
    while (this.map.size > MAX_CACHE_ENTRIES) {
      this.map.delete(this.map.keys().next().value);
    }
  }
  persist() {
    try {
      globalThis.localStorage?.setItem(CACHE_KEY, JSON.stringify([...this.map]));
    } catch { /* ignore storage quota */ }
  }
}

export class ProgressiveTranslator {
  constructor({ auth, cache = new TranslationCache(), batchSize = 8, onUpdate, onFatalError } = {}) {
    this.auth = auth;
    this.cache = cache;
    this.batchSize = batchSize;
    this.onUpdate = onUpdate;
    this.onFatalError = onFatalError;
    this.controller = null;
    this.running = false;
  }

  stop() {
    this.running = false;
    if (this.controller) {
      this.controller.abort();
      this.controller = null;
    }
  }

  async translateAll({ cues, translations, topic = '', startTime = 0, forceTakeover = false }) {
    this.stop();
    this.running = true;
    const controller = new AbortController();
    this.controller = controller;

    // 1. Apply instant cache hits first
    let cacheHits = 0;
    for (const c of cues) {
      if (translations.has(c.id)) continue;
      const hit = this.cache.get(c.text, topic);
      if (hit) {
        translations.set(c.id, hit);
        cacheHits++;
      }
    }
    if (cacheHits > 0) this.onUpdate?.({ cached: cacheHits });

    // 2. Order remaining cues starting from current playback position, then wrap around
    const pending = cues
      .map((cue, index) => ({ cue, index }))
      .filter(row => !translations.has(row.cue.id));

    if (!pending.length) {
      this.running = false;
      this.onUpdate?.({ done: true });
      return;
    }

    const fromNow = pending.filter(r => r.cue.end >= startTime);
    const earlier = pending.filter(r => r.cue.end < startTime);
    const ordered = [...fromNow, ...earlier];

    let takeoverFlag = forceTakeover;
    try {
      for (let i = 0; i < ordered.length; i += this.batchSize) {
        if (!this.running || controller.signal.aborted) break;
        const slice = ordered.slice(i, i + this.batchSize);
        const payloadCues = slice.map(r => ({
          id: r.cue.id,
          start: r.cue.start,
          end: r.cue.end,
          text: r.cue.text,
          context: cueContext(cues, r.index)
        }));

        const res = await this.auth.translateChunk({
          cues: payloadCues,
          topic,
          forceTakeover: takeoverFlag,
          signal: controller.signal
        });
        takeoverFlag = false;

        const rows = Array.isArray(res?.translations) ? res.translations : [];
        for (const r of rows) {
          const orig = slice.find(s => s.cue.id === r.id);
          if (orig && typeof r.text === 'string' && r.text.trim()) {
            const clean = r.text.trim();
            translations.set(orig.cue.id, clean);
            this.cache.set(orig.cue.text, clean, topic);
          }
        }
        this.cache.persist();
        this.onUpdate?.({ batchDone: true });
      }
      if (this.running && !controller.signal.aborted) {
        this.onUpdate?.({ done: true });
      }
    } catch (err) {
      if (err?.name === 'AbortError' || !this.running) return;
      this.running = false;
      this.onFatalError?.(err);
    } finally {
      if (this.controller === controller) {
        this.controller = null;
        this.running = false;
      }
    }
  }
}
