// Standalone subtitle parsers & formatters (SRT, WebVTT, YouTube JSON3, TTML/XML).
// Zero browser extension or external dependencies.

function decodeEntities(s) {
  const entities = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '',
    ndash: '\u2013', mdash: '\u2014', hellip: '\u2026', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d'
  };
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, key) => {
    if (key[0] !== '#') return Object.prototype.hasOwnProperty.call(entities, key.toLowerCase()) ? entities[key.toLowerCase()] : all;
    const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '\uFFFD';
  });
}

export function cleanText(s) {
  return decodeEntities(String(s || '').replace(/<br\s*\/?\s*>/gi, '\n').replace(/<[^>]*>/g, '').replace(/\{\\[^}]*\}/g, ''))
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\uFEFF]/g, '')
    .split('\n')
    .map(x => x.replace(/[\t \u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

export function normalizeCues(cues) {
  const seen = new Set();
  const out = [];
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

export function activeAt(cues, time) {
  if (!Number.isFinite(Number(time))) return [];
  return (Array.isArray(cues) ? cues : []).filter(c => c.start <= time && time < c.end);
}

function clock(value, rates) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return NaN;
  const r = rates || { frame: 30, tick: 1 };
  let m = /^(\d+(?:\.\d+)?)(h|m|s|ms|f|t)$/.exec(s);
  if (m) return Number(m[1]) * ({ h: 3600, m: 60, s: 1, ms: 0.001, f: 1 / r.frame, t: 1 / r.tick }[m[2]]);
  m = /^(\d+):(\d{2}):(\d{2}):(\d+(?:\.\d+)?)$/.exec(s);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / r.frame;
  m = /^(?:(\d+):)?(\d{1,2}):(\d{2}(?:[.,]\d+)?)$/.exec(s);
  if (m) return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3].replace(',', '.'));
  return /^\d+(?:\.\d+)?$/.test(s) ? Number(s) : NaN;
}

function parseLines(text, offset = 0) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const cues = [];
  const timingRe = /^\s*(\S+)\s*-->\s*(\S+)(?:\s+.*)?$/;
  const timingOf = line => {
    const m = line.match(timingRe);
    if (!m) return null;
    const start = clock(m[1]);
    const end = clock(m[2]);
    return Number.isFinite(start) && Number.isFinite(end) ? { start, end } : null;
  };
  for (let i = 0; i < lines.length; i++) {
    if (/^(NOTE(?:\s|$)|STYLE\s*$|REGION\s*$)/.test(lines[i].trim())) {
      while (i + 1 < lines.length && lines[i + 1].trim()) i++;
      continue;
    }
    const range = timingOf(lines[i]);
    if (!range) continue;
    const body = [];
    while (i + 1 < lines.length && lines[i + 1].trim() && !timingOf(lines[i + 1])) {
      if (i + 2 < lines.length && /^\d+$/.test(lines[i + 1].trim()) && timingOf(lines[i + 2])) break;
      body.push(lines[++i]);
    }
    cues.push({ start: range.start + offset, end: range.end + offset, text: body.join('\n') });
  }
  return cues;
}

function parseTranscript(text, offset = 0) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  const tsRe = /^(?:\d{1,2}:)?\d{1,2}:\d{2}$/;
  const raw = [];
  for (let i = 0; i < lines.length; i++) {
    if (!tsRe.test(lines[i])) continue;
    const start = clock(lines[i]);
    if (!Number.isFinite(start)) continue;
    const body = [];
    while (i + 1 < lines.length && !tsRe.test(lines[i + 1])) body.push(lines[++i]);
    if (body.length) raw.push({ start, text: body.join(' ') });
  }
  return raw.map((item, idx) => {
    const next = raw[idx + 1];
    const end = next && next.start > item.start ? next.start : item.start + 4;
    return { start: item.start + offset, end: end + offset, text: item.text };
  });
}

function parseJson(text, offset = 0) {
  let obj;
  try { obj = JSON.parse(text); } catch { return []; }
  const events = Array.isArray(obj.events) ? obj.events : [];
  const cues = [];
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

function attr(el, name) {
  for (const a of Array.from(el.attributes || [])) {
    if ((a.localName || a.name.split(':').pop()) === name) return a.value;
  }
  return null;
}

function nodeText(node) {
  if (node.nodeType === 3 || node.nodeType === 4) return node.nodeValue || '';
  if ((node.localName || '').toLowerCase() === 'br') return '\n';
  return Array.from(node.childNodes || []).map(nodeText).join('');
}

function parseXml(text, offset = 0) {
  if (typeof DOMParser === 'undefined') return [];
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) return [];
  const all = Array.from(doc.getElementsByTagName('*'));
  const simple = all.filter(e => e.localName === 'text' && e.hasAttribute('start'));
  if (simple.length) {
    return simple.map(e => {
      const s = Number(e.getAttribute('start'));
      const d = Number(e.getAttribute('dur'));
      return { start: s + offset, end: s + (d > 0 ? d : 5) + offset, text: nodeText(e) };
    });
  }
  const srv = all.filter(e => e.localName === 'p' && e.hasAttribute('t'));
  if (srv.length) {
    return srv.map((e, i) => {
      const s = Number(e.getAttribute('t')) / 1000;
      const d = Number(e.getAttribute('d')) / 1000;
      const next = srv[i + 1];
      return { start: s + offset, end: s + (d > 0 ? d : (next ? Math.max(0.001, Number(next.getAttribute('t')) / 1000 - s) : 5)) + offset, text: nodeText(e) };
    });
  }
  const root = doc.documentElement;
  const frame = Number(attr(root, 'frameRate')) || 30;
  const rates = { frame, tick: Number(attr(root, 'tickRate')) || 1 };
  const cues = [];
  function visit(el, parentStart, parentEnd) {
    const b = clock(attr(el, 'begin'), rates);
    const e = clock(attr(el, 'end'), rates);
    const d = clock(attr(el, 'dur'), rates);
    const start = parentStart + (Number.isFinite(b) ? b : 0);
    const end = Math.min(parentEnd, Number.isFinite(e) ? parentStart + e : Infinity, Number.isFinite(d) ? start + d : Infinity);
    if (el.localName === 'p') {
      cues.push({ start: start + offset, end: Number.isFinite(end) ? end + offset : NaN, text: nodeText(el) });
      return end;
    }
    let cursor = start;
    for (const child of Array.from(el.children || [])) {
      const base = attr(el, 'timeContainer') === 'seq' ? cursor : start;
      const childEnd = visit(child, base, end);
      if (Number.isFinite(childEnd)) cursor = childEnd;
    }
    return Number.isFinite(end) ? end : cursor;
  }
  visit(root, 0, Infinity);
  cues.sort((a, b) => a.start - b.start);
  for (let i = 0; i < cues.length; i++) {
    if (!Number.isFinite(cues[i].end)) {
      cues[i].end = cues[i + 1] && cues[i + 1].start > cues[i].start ? cues[i + 1].start : cues[i].start + 5;
    }
  }
  return cues;
}

export function parseSubtitles(text, { offset = 0 } = {}) {
  if (typeof text !== 'string') return [];
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return [];
  const off = Number.isFinite(offset) ? offset : 0;
  if (/^[{[]/.test(trimmed)) return normalizeCues(parseJson(trimmed, off));
  if (trimmed[0] === '<') return normalizeCues(parseXml(trimmed, off));
  const timed = normalizeCues(parseLines(trimmed, off));
  if (timed.length) return timed;
  return normalizeCues(parseTranscript(trimmed, off));
}

export function cueContext(cues, index) {
  const list = Array.isArray(cues) ? cues : [];
  const target = list[index];
  if (!target) return { before: '', after: '' };
  const before = list[index - 1];
  const after = list[index + 1];
  return {
    before: before && before.end <= target.start && target.start - before.end <= 8 ? before.text.slice(-400) : '',
    after: after && after.start >= target.end && after.start - target.end <= 8 ? after.text.slice(0, 400) : ''
  };
}

export function formatTime(seconds, sep = ',') {
  const ms = Math.max(0, Math.round(Number(seconds || 0) * 1000));
  const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
  const m = String(Math.floor(ms / 60000) % 60).padStart(2, '0');
  const s = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
  const rest = String(ms % 1000).padStart(3, '0');
  return `${h}:${m}:${s}${sep}${rest}`;
}

export function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds || 0)));
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatSrt(cues) {
  const rows = [];
  for (const c of Array.isArray(cues) ? cues : []) {
    const text = String(c?.text || '').trim();
    if (!text || !Number.isFinite(Number(c.start)) || !Number.isFinite(Number(c.end))) continue;
    rows.push(`${rows.length + 1}\n${formatTime(c.start, ',')} --> ${formatTime(c.end, ',')}\n${text}\n`);
  }
  return rows.join('\n');
}

export function formatVtt(cues) {
  const rows = ['WEBVTT\n'];
  for (const c of Array.isArray(cues) ? cues : []) {
    const text = String(c?.text || '').trim();
    if (!text || !Number.isFinite(Number(c.start)) || !Number.isFinite(Number(c.end))) continue;
    rows.push(`${formatTime(c.start, '.')} --> ${formatTime(c.end, '.')}\n${text}\n`);
  }
  return rows.join('\n');
}

export function extractYouTubeId(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) return raw;
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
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
  } catch { /* not a URL */ }
  return null;
}
