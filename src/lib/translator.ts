// Realtime progressive translator for Mongol CC Mobile (v3).
// - Prioritizes upcoming cues starting from the active playhead (fast first subtitle).
// - Uses small batches (4 cues) with gentle spacing so long movies (800+ cues) never hit rate limits.
// - On a failing 503/502/429 batch, AUTOMATICALLY splits it down to 1-cue requests so one
//   safety-blocked or glitched movie line NEVER kills the entire movie!
// - NEVER caches untranslated English fallback lines.

import AsyncStorage from '@react-native-async-storage/async-storage';

import { ApiError, translateChunk } from './auth';
import { Cue, cueContext } from './captions';

const CACHE_KEY = 'mcc_mob_tr_cache_v2';
const MAX_CACHE = 3000;

const FATAL_CODES = new Set([
  'LOGIN_REQUIRED',
  'SESSION_EXPIRED',
  'SESSION_REVOKED',
  'ACTIVE_ON_OTHER_DEVICE',
  'TRIAL_EXPIRED',
  'PLAN_EXPIRED',
  'TRIAL_QUOTA_REACHED',
  'MONTHLY_QUOTA_REACHED',
]);

let cacheLoaded = false;
let memCache: Record<string, string> = {};
let saveTimer: ReturnType<typeof setTimeout> | null = null;

async function ensureCache() {
  if (cacheLoaded) return;
  cacheLoaded = true;
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (raw) memCache = JSON.parse(raw) || {};
  } catch {
    memCache = {};
  }
}

function scheduleCacheSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const keys = Object.keys(memCache);
    if (keys.length > MAX_CACHE) {
      for (const k of keys.slice(0, keys.length - MAX_CACHE)) delete memCache[k];
    }
    AsyncStorage.setItem(CACHE_KEY, JSON.stringify(memCache)).catch(() => {});
  }, 600);
}

function cacheKey(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

function hasCyrillic(text: string): boolean {
  return /[А-Яа-яӨөҮүЁё]/.test(text);
}

function isLikelySoundTag(text: string): boolean {
  return /^[\[(][^\]\)]{1,32}[\])]$/.test(text.trim());
}

export function isUsableTranslation(sourceText: string, translatedText: string): boolean {
  const src = cacheKey(sourceText);
  const tr = cacheKey(translatedText);
  if (!tr) return false;
  if (isLikelySoundTag(src)) return true;
  if (hasCyrillic(src)) return true;
  if (tr.toLowerCase() === src.toLowerCase()) return false;
  if (!hasCyrillic(tr)) return false;
  return true;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class RealtimeTranslator {
  private abortController: AbortController | null = null;
  private running = false;
  private batchSize: number;
  private onUpdate?: (info: { done: boolean; translated: number; total: number; skipped?: number }) => void;
  private onFatalError?: (err: ApiError) => void;

  constructor({
    batchSize = 4,
    onUpdate,
    onFatalError,
  }: {
    batchSize?: number;
    onUpdate?: (info: { done: boolean; translated: number; total: number; skipped?: number }) => void;
    onFatalError?: (err: ApiError) => void;
  } = {}) {
    this.batchSize = batchSize;
    this.onUpdate = onUpdate;
    this.onFatalError = onFatalError;
  }

  isRunning(): boolean {
    return this.running;
  }

  stop(): void {
    this.running = false;
    this.abortController?.abort();
    this.abortController = null;
  }

  private async requestBatch(
    batch: Array<{ id: string; text: string; start: number; end: number; before?: string; after?: string }>,
    topic: string,
    forceTakeover: boolean,
    signal: AbortSignal,
    maxAttempts = 2
  ): Promise<{ translations?: Array<{ id?: string; text?: string }> } | null> {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (!this.running || signal.aborted) return null;
      try {
        return await translateChunk({
          cues: batch,
          topic,
          forceTakeover: attempt === 0 && forceTakeover,
          signal,
        });
      } catch (err) {
        if (signal.aborted) return null;
        const apiErr =
          err instanceof ApiError
            ? err
            : new ApiError(err instanceof Error ? err.message : 'Орчуулгын алдаа гарлаа.');
        if (FATAL_CODES.has(apiErr.code) || apiErr.status === 401 || apiErr.status === 409) {
          throw apiErr;
        }
        if ([429, 500, 502, 503, 504, 0].includes(apiErr.status) && attempt + 1 < maxAttempts) {
          await sleep(apiErr.status === 429 ? 2500 : 1200);
          continue;
        }
        return null;
      }
    }
    return null;
  }

  private storeRows(
    rows: Array<{ id?: string; text?: string }> | undefined,
    cueById: Map<string, Cue>,
    translations: Map<string, string>
  ): number {
    let saved = 0;
    for (const row of rows || []) {
      const id = String(row?.id || '');
      const text = String(row?.text || '').trim();
      const source = cueById.get(id);
      if (id && source && isUsableTranslation(source.text, text)) {
        translations.set(id, text);
        memCache[cacheKey(source.text)] = text;
        saved++;
      }
    }
    if (saved > 0) scheduleCacheSave();
    return saved;
  }

  async translateAll({
    cues,
    translations,
    topic = '',
    startTime = 0,
    forceTakeover = false,
  }: {
    cues: Cue[];
    translations: Map<string, string>;
    topic?: string;
    startTime?: number;
    forceTakeover?: boolean;
  }): Promise<void> {
    this.stop();
    await ensureCache();

    const controller = new AbortController();
    this.abortController = controller;
    this.running = true;

    // Restore valid cached lines immediately
    for (const c of cues) {
      if (!translations.has(c.id)) {
        const key = cacheKey(c.text);
        const hit = memCache[key];
        if (hit && isUsableTranslation(c.text, hit)) {
          translations.set(c.id, hit);
        } else if (hit) {
          delete memCache[key];
        }
      }
    }
    this.onUpdate?.({ done: false, translated: translations.size, total: cues.length });

    // Foreground-first ordering from the active playhead
    const firstAhead = cues.findIndex(c => c.end > startTime);
    const pivot = firstAhead >= 0 ? firstAhead : 0;
    const ordered: number[] = [];
    for (let i = pivot; i < cues.length; i++) ordered.push(i);
    for (let i = 0; i < pivot; i++) ordered.push(i);

    const pending = ordered.filter(idx => !translations.has(cues[idx].id));
    if (!pending.length) {
      this.running = false;
      this.onUpdate?.({ done: true, translated: translations.size, total: cues.length });
      return;
    }

    let firstBatch = true;
    let skipped = 0;
    let emptyStreak = 0;

    try {
      for (let p = 0; p < pending.length; p += this.batchSize) {
        if (!this.running || controller.signal.aborted) break;
        const idxs = pending.slice(p, p + this.batchSize);
        const cueById = new Map<string, Cue>();
        const batch = idxs.map(i => {
          const cue = cues[i];
          cueById.set(cue.id, cue);
          const ctx = cueContext(cues, i);
          return {
            id: cue.id,
            text: cue.text,
            start: cue.start,
            end: cue.end,
            before: ctx.before,
            after: ctx.after,
          };
        });

        const data = await this.requestBatch(batch, topic, firstBatch && forceTakeover, controller.signal, 2);
        firstBatch = false;

        let saved = 0;
        if (data) {
          saved = this.storeRows(data.translations, cueById, translations);
        }

        // If the whole batch failed or missed lines, retry missing cues ONE BY ONE
        // so a single glitched/safety-blocked movie line NEVER kills the whole movie!
        const missing = batch.filter(item => !translations.has(item.id));
        if (missing.length > 0 && missing.length <= batch.length && this.running && !controller.signal.aborted) {
          for (const single of missing) {
            if (!this.running || controller.signal.aborted) break;
            const singleMap = new Map<string, Cue>();
            const cue = cueById.get(single.id);
            if (!cue) continue;
            singleMap.set(single.id, cue);
            const sData = await this.requestBatch([single], topic, false, controller.signal, 2);
            if (sData) {
              saved += this.storeRows(sData.translations, singleMap, translations);
            }
            if (!translations.has(single.id)) skipped++;
            await sleep(180);
          }
        }

        if (saved === 0 && !data) {
          emptyStreak++;
          // Only stop if the cloud API appears completely down for 4 full batches in a row
          if (emptyStreak >= 4) {
            throw new ApiError('Сервер түр завгүй байна. Хэдэн секундын дараа «Орчуулах» дарна уу.', 'SERVER_BUSY', 503);
          }
          await sleep(2500);
        } else {
          emptyStreak = 0;
        }

        this.onUpdate?.({ done: false, translated: translations.size, total: cues.length, skipped });
        // Gentle spacing between batches for long movies (800+ cues)
        await sleep(220);
      }

      if (this.running && !controller.signal.aborted) {
        this.running = false;
        this.onUpdate?.({ done: true, translated: translations.size, total: cues.length, skipped });
      }
    } catch (err) {
      this.running = false;
      if (controller.signal.aborted) return;
      const apiErr =
        err instanceof ApiError
          ? err
          : new ApiError(err instanceof Error ? err.message : 'Орчуулгын алдаа гарлаа.');
      this.onFatalError?.(apiErr);
    }
  }

  async translateLiveText(rawText: string, topic = '', forceTakeover = false): Promise<string> {
    await ensureCache();
    const key = cacheKey(rawText);
    if (!key) return '';
    const cached = memCache[key];
    if (cached && isUsableTranslation(rawText, cached)) return cached;
    if (cached) delete memCache[key];

    const data = await translateChunk({
      cues: [{ id: 'live-0', text: rawText, start: 0, end: 3 }],
      topic,
      forceTakeover,
    });
    const out = String(data.translations?.[0]?.text || '').trim();
    if (isUsableTranslation(rawText, out)) {
      memCache[key] = out;
      scheduleCacheSave();
      return out;
    }
    return '';
  }
}
