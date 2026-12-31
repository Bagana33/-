// Pure TypeScript subtitle parsers & formatters for React Native (Hermes).
// Zero DOMParser or browser dependencies. Supports SRT, WebVTT, YouTube JSON3,
// YouTube timedtext format="3" XML, legacy <text start="" dur=""> XML, and copied transcripts.

export interface Cue {
  id: string;
  start: number;
  end: number;
  text: string;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  lrm: '',
  rlm: '',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
};

function decodeEntities(s: string): string {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, key: string) => {
    if (key[0] !== '#') {
      const k = key.toLowerCase();
      return Object.prototype.hasOwnProperty.call(ENTITIES, k) ? ENTITIES[k] : all;
    }
    const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '\uFFFD';
  });
}

export function cleanText(s: string): string {
  return decodeEntities(
    String(s || '')
      .replace(/<br\s*\/?\s*>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/\{\\[^}]*\}/g, '')
  )
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\uFEFF]/g, '')
    .split('\n')
    .map(x => x.replace(/[\t \u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

export function normalizeCues(cues: Array<{ start: number; end: number; text: string }>): Cue[] {
  const seen = new Set<string>();
  const out: Cue[] = [];
  for (const c of Array.isArray(cues) ? cues : []) {
    if (!c) continue;
    const start = Number(c.start);
    const end = Number(c.end);
    const text = cleanText(c.text);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= 0 || end <= start || !text) continue;
    const a = Math.max(0, start);
    const key = `${Math.round(a * 1000)}|${Math.round(end * 1000)}|${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: `cc-${hash(key)}`, start: a, end, text });
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end || a.text.localeCompare(b.text));
}

export function activeAt(cues: Cue[], time: number): Cue[] {
  if (!Number.isFinite(time)) return [];
  return cues.filter(c => c.start <= time && time < c.end);
}

function parseClock(value: string): number {
  const s = String(value ?? '').trim();
  if (!s) return NaN;
  let m = /^(\d+(?:\.\d+)?)(h|m|s|ms)$/.exec(s);
  if (m) return Number(m[1]) * ({ h: 3600, m: 60, s: 1, ms: 0.001 }[m[2]] || 1);
  m = /^(?:(\d+):)?(\d{1,2}):(\d{2}(?:[.,]\d+)?)$/.exec(s);
  if (m) return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3].replace(',', '.'));
  return /^\d+(?:\.\d+)?$/.test(s) ? Number(s) : NaN;
}

function parseLines(text: string, offset = 0): Array<{ start: number; end: number; text: string }> {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const cues: Array<{ start: number; end: number; text: string }> = [];
  const timingRe = /^\s*(\S+)\s*-->\s*(\S+)(?:\s+.*)?$/;
  const timingOf = (line: string) => {
    const m = line.match(timingRe);
    if (!m) return null;
    const start = parseClock(m[1]);
    const end = parseClock(m[2]);
    return Number.isFinite(start) && Number.isFinite(end) ? { start, end } : null;
  };
  for (let i = 0; i < lines.length; i++) {
    if (/^(NOTE(?:\s|$)|STYLE\s*$|REGION\s*$)/.test(lines[i].trim())) {
      while (i + 1 < lines.length && lines[i + 1].trim()) i++;
      continue;
    }
    const range = timingOf(lines[i]);
    if (!range) continue;
    const body: string[] = [];
    while (i + 1 < lines.length && lines[i + 1].trim() && !timingOf(lines[i + 1])) {
      if (i + 2 < lines.length && /^\d+$/.test(lines[i + 1].trim()) && timingOf(lines[i + 2])) break;
      body.push(lines[++i]);
    }
    cues.push({ start: range.start + offset, end: range.end + offset, text: body.join('\n') });
  }
  return cues;
}

function parseTranscript(text: string, offset = 0): Array<{ start: number; end: number; text: string }> {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  const tsRe = /^(?:\d{1,2}:)?\d{1,2}:\d{2}$/;
  const raw: Array<{ start: number; text: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    if (!tsRe.test(lines[i])) continue;
    const start = parseClock(lines[i]);
    if (!Number.isFinite(start)) continue;
    const body: string[] = [];
    while (i + 1 < lines.length && !tsRe.test(lines[i + 1])) body.push(lines[++i]);
    if (body.length) raw.push({ start, text: body.join(' ') });
  }
  return raw.map((item, idx) => {
    const next = raw[idx + 1];
    const end = next && next.start > item.start ? next.start : item.start + 4;
    return { start: item.start + offset, end: end + offset, text: item.text };
  });
}

function parseJson3(text: string, offset = 0): Array<{ start: number; end: number; text: string }> {
  let obj: { events?: Array<{ tStartMs?: number; dDurationMs?: number; segs?: Array<{ utf8?: string }> }> };
  try {
    obj = JSON.parse(text);
  } catch {
    return [];
  }
  const events = Array.isArray(obj?.events) ? obj.events : [];
  const cues: Array<{ start: number; end: number; text: string }> = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!Array.isArray(e?.segs) || !Number.isFinite(Number(e.tStartMs))) continue;
    const startMs = Number(e.tStartMs);
    const start = startMs / 1000;
    const body = e.segs.map(s => (typeof s?.utf8 === 'string' ? s.utf8 : '')).join('');
    let duration = Number(e.dDurationMs) / 1000;
    if (!(duration > 0)) {
      let nextMs = NaN;
      for (let j = i + 1; j < events.length; j++) {
        const cand = events[j];
        const candMs = Number(cand?.tStartMs);
        if (candMs > startMs && Array.isArray(cand.segs) && cand.segs.some(s => typeof s?.utf8 === 'string' && s.utf8.trim())) {
          nextMs = candMs;
          break;
        }
      }
      duration = Number.isFinite(nextMs) ? (nextMs - startMs) / 1000 : 5;
    }
    cues.push({ start: start + offset, end: start + duration + offset, text: body });
  }
  return cues;
}

function getAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = attrs.match(re);
  return m ? (m[1] ?? m[2] ?? '') : null;
}

function clampRollingOverlaps(cues: Cue[]): Cue[] {
  if (cues.length < 2) return cues;
  let overlaps = 0;
  for (let i = 0; i + 1 < cues.length; i++) {
    if (cues[i].start < cues[i + 1].start && cues[i].end > cues[i + 1].start) overlaps++;
  }
  // Native YouTube ASR XML keeps the previous rolling line open while the next
  // line starts. Clamp end times so only one spoken line is active at a time.
  if (overlaps === 0 || overlaps / cues.length < 0.25) return cues;
  const out = cues.map(c => ({ ...c }));
  let nextStart = Infinity;
  for (let i = out.length - 1; i >= 0; i--) {
    if (i + 1 < out.length && out[i + 1].start > out[i].start) nextStart = out[i + 1].start;
    if (nextStart > out[i].start) {
      out[i].end = Math.min(out[i].end, nextStart);
    }
  }
  return out.filter(c => c.end > c.start);
}

function parseXml(text: string, offset = 0): Array<{ start: number; end: number; text: string }> {
  const cues: Array<{ start: number; end: number; text: string }> = [];

  // YouTube timedtext format="3": <p t="1230" d="4000"><s>...</s></p>
  // Skip empty newline separator tags (e.g. a="1") BEFORE computing fallback durations.
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  const pMatches: Array<{ t: number; d: number; body: string }> = [];
  let pm: RegExpExecArray | null;
  while ((pm = pRe.exec(text)) !== null) {
    const tAttr = getAttr(pm[1], 't');
    if (tAttr == null) continue;
    const t = Number(tAttr);
    if (!Number.isFinite(t)) continue;
    if (!cleanText(pm[2])) continue;
    const d = Number(getAttr(pm[1], 'd') || 0);
    pMatches.push({ t, d: Number.isFinite(d) ? d : 0, body: pm[2] });
  }
  if (pMatches.length) {
    for (let i = 0; i < pMatches.length; i++) {
      const s = pMatches[i].t / 1000;
      const next = pMatches[i + 1];
      const dur = pMatches[i].d > 0 ? pMatches[i].d / 1000 : next ? Math.max(0.25, next.t / 1000 - s) : 4;
      cues.push({ start: s + offset, end: s + dur + offset, text: pMatches[i].body });
    }
    return clampRollingOverlaps(normalizeCues(cues));
  }

  // Legacy YouTube XML: <text start="1.5" dur="3.0">...</text>
  const tRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let tm: RegExpExecArray | null;
  while ((tm = tRe.exec(text)) !== null) {
    const s = Number(getAttr(tm[1], 'start'));
    if (!Number.isFinite(s)) continue;
    if (!cleanText(tm[2])) continue;
    const d = Number(getAttr(tm[1], 'dur') || 4);
    cues.push({ start: s + offset, end: s + (d > 0 ? d : 4) + offset, text: tm[2] });
  }
  if (cues.length) return clampRollingOverlaps(normalizeCues(cues));

  // TTML: <p begin="00:00:01.000" end="00:00:04.000">...</p>
  pRe.lastIndex = 0;
  while ((pm = pRe.exec(text)) !== null) {
    const begin = getAttr(pm[1], 'begin');
    if (!begin) continue;
    const s = parseClock(begin);
    if (!Number.isFinite(s)) continue;
    const endAttr = getAttr(pm[1], 'end');
    const durAttr = getAttr(pm[1], 'dur');
    const e = endAttr ? parseClock(endAttr) : durAttr ? s + parseClock(durAttr) : s + 4;
    if (Number.isFinite(e) && e > s) {
      cues.push({ start: s + offset, end: e + offset, text: pm[2] });
    }
  }
  return cues;
}

export function parseSubtitles(text: string, { offset = 0 } = {}): Cue[] {
  if (typeof text !== 'string') return [];
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return [];
  const off = Number.isFinite(offset) ? offset : 0;
  if (/^[{[]/.test(trimmed)) return normalizeCues(parseJson3(trimmed, off));
  if (trimmed[0] === '<') return normalizeCues(parseXml(trimmed, off));
  const timed = normalizeCues(parseLines(trimmed, off));
  if (timed.length) return timed;
  return normalizeCues(parseTranscript(trimmed, off));
}

export function cueContext(cues: Cue[], index: number): { before: string; after: string } {
  const target = cues[index];
  if (!target) return { before: '', after: '' };
  const before = cues[index - 1];
  const after = cues[index + 1];
  return {
    before: before && before.end <= target.start && target.start - before.end <= 8 ? before.text.slice(-400) : '',
    after: after && after.start >= target.end && after.start - target.end <= 8 ? after.text.slice(0, 400) : '',
  };
}

export function formatTime(seconds: number, sep = ','): string {
  const ms = Math.max(0, Math.round(Number(seconds || 0) * 1000));
  const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
  const m = String(Math.floor(ms / 60000) % 60).padStart(2, '0');
  const s = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
  const rest = String(ms % 1000).padStart(3, '0');
  return `${h}:${m}:${s}${sep}${rest}`;
}

export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(Number(seconds || 0)));
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatSrt(cues: Array<{ start: number; end: number; text: string }>): string {
  const rows: string[] = [];
  for (const c of cues) {
    const text = String(c?.text || '').trim();
    if (!text || !Number.isFinite(c.start) || !Number.isFinite(c.end)) continue;
    rows.push(`${rows.length + 1}\n${formatTime(c.start, ',')} --> ${formatTime(c.end, ',')}\n${text}\n`);
  }
  return rows.join('\n');
}

export function formatVtt(cues: Array<{ start: number; end: number; text: string }>): string {
  const rows = ['WEBVTT\n'];
  for (const c of cues) {
    const text = String(c?.text || '').trim();
    if (!text || !Number.isFinite(c.start) || !Number.isFinite(c.end)) continue;
    rows.push(`${formatTime(c.start, '.')} --> ${formatTime(c.end, '.')}\n${text}\n`);
  }
  return rows.join('\n');
}

export function extractYouTubeId(input: string): string | null {
  const raw = String(input || '').trim();
  if (!raw) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) return raw;
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^(?:www|m)\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
      const v = u.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const m = /^\/(?:embed|shorts|live|v)\/([a-zA-Z0-9_-]{11})(?:[/?#]|$)/.exec(u.pathname);
      if (m) return m[1];
    }
  } catch {
    // not a URL
  }
  return null;
}
