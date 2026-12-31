// Universal Multi-Site WebView Bridge for Mongol CC Mobile (v2).
// Ports the Chrome extension's full caption discovery pipeline (page-hook.js + content.js)
// into Android & iPhone WebView so it works on ALL video websites, not just YouTube:
//   1. Intercepts window.fetch & XMLHttpRequest for VTT / SRT / TTML / JSON3 / timedtext / HLS .m3u8 subtitles.
//   2. Walks ALL <video> elements (including Shadow DOM) & reads native textTracks + <track src>.
//   3. Parses HLS master playlists (#EXT-X-MEDIA:TYPE=SUBTITLES) to discover subtitle tracks.
//   4. Observes live DOM captions across Netflix, YouTube, Video.js, JW Player, Plyr, Shaka, Vimeo,
//      Coursera, Udemy, TED, ArtPlayer, Vidstack, and generic caption containers.
//   5. Runs in BOTH main frame and cross-origin iframes (relays via postMessage when needed).
//   6. Renders a crisp floating Mongolian subtitle overlay over the active video (including fullscreen)
//      and softly hides the original caption container while Mongolian subtitles are showing.

export const WEBVIEW_BRIDGE_JS = `
(function() {
  if (window.__MCC_BRIDGE_V2__) return;
  window.__MCC_BRIDGE_V2__ = true;

  var IS_TOP = (window === window.top);
  var IFRAME_CH = '__mcc_iframe_v2__';
  var MAX_CAPTION_BYTES = 3 * 1024 * 1024;
  var CAPTION_URL_RE = /(?:\\.(?:vtt|srt|ttml|dfxp|m3u8)(?:[?#]|$)|timedtext|\\/captions?\\b|\\/subtitles?\\b)/i;
  var CAPTION_TYPE_RE = /^(?:text\\/vtt|application\\/ttml\\+xml|application\\/dfxp\\+xml|application\\/x-subrip|text\\/srt|application\\/srt|text\\/x-srt|application\\/vnd\\.apple\\.mpegurl|application\\/x-mpegurl)/i;

  function post(msg) {
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify(msg));
      } else if (!IS_TOP && window.top && window.top.postMessage) {
        window.top.postMessage({ __mcc: IFRAME_CH, payload: msg }, '*');
      }
    } catch (_) {}
  }

  if (IS_TOP) {
    window.addEventListener('message', function(e) {
      if (e && e.data && e.data.__mcc === IFRAME_CH && e.data.payload) {
        post(e.data.payload);
      }
    });
  }

  // ---- Timed text validation ----
  function isValidCaptionText(text, contentType) {
    if (typeof text !== 'string') return false;
    if (text.length < 12 || text.length > MAX_CAPTION_BYTES) return false;
    if (contentType && /text\\/html/i.test(contentType)) return false;
    var t = text.trim().replace(/^\\uFEFF/, '');
    if (/^<(?:!doctype\\s+html|html)\\b/i.test(t)) return false;
    if (/^[{\\[]/.test(t)) {
      try {
        var j = JSON.parse(t);
        return !j.error && Array.isArray(j.events) && j.events.some(function(e) {
          return e && isFinite(Number(e.tStartMs)) && Array.isArray(e.segs) && e.segs.some(function(s) {
            return s && typeof s.utf8 === 'string' && s.utf8.trim();
          });
        });
      } catch (_) { return false; }
    }
    return /(?:^|\\n)\\s*(?:\\d+:)?\\d{1,2}:\\d{2}(?:[.,]\\d+)?\\s+-->\\s+/.test(t)
      || /<text\\b[^>]*\\bstart\\s*=\\s*["'][\\d.]+["'][^>]*>/i.test(t)
      || /<p\\b[^>]*\\b(?:t|begin)\\s*=\\s*["'][^"']+["'][^>]*>/i.test(t);
  }

  function isHlsPlaylist(text) {
    return typeof text === 'string' && /^\\s*#EXTM3U/i.test(text);
  }

  var sentUrls = {};
  var parsedPlaylists = {};

  function resolveUrl(rel, base) {
    try { return new URL(rel, base || location.href).href; } catch (_) { return rel; }
  }

  function hostLabel() {
    try { return location.hostname.replace(/^(?:www|m)\\./, '') || 'Web'; } catch (_) { return 'Web'; }
  }

  function guessLangFromUrl(url) {
    try {
      var u = new URL(url, location.href);
      var qp = u.searchParams.get('lang') || u.searchParams.get('srclang') || u.searchParams.get('language');
      if (qp) return qp;
      var m = /[._-](en|mn|ru|ja|ko|zh|es|fr|de|pt|it|tr|ar|hi)(?:[-_][A-Za-z]{2})?(?:\\.(?:vtt|srt|ttml|dfxp|xml|m3u8)|[?#]|$)/i.exec(u.pathname);
      if (m) return m[1].toLowerCase();
    } catch (_) {}
    return 'auto';
  }

  function guessNameFromUrl(url, fallback) {
    try {
      var u = new URL(url, location.href);
      var nm = u.searchParams.get('name');
      if (nm) return decodeURIComponent(nm);
      var lang = guessLangFromUrl(url);
      if (lang && lang !== 'auto') return lang.toUpperCase();
    } catch (_) {}
    return fallback || (hostLabel() + ' · CC');
  }

  function emitCaptionText(raw, src, label, lang, sourceKind, auto) {
    var key = (src || '') + '|' + raw.length + '|' + raw.slice(0, 60);
    if (sentUrls[key]) return;
    sentUrls[key] = true;
    var resolvedLang = (lang && lang !== 'auto') ? lang : guessLangFromUrl(src || '');
    var resolvedLabel = label || guessNameFromUrl(src || '', hostLabel() + ' · ' + (sourceKind || 'CC'));
    post({
      type: 'TRACK_DATA',
      src: src || location.href,
      label: resolvedLabel,
      lang: resolvedLang || 'auto',
      auto: Boolean(auto || /[?&]kind=asr/i.test(src || '')),
      sourceKind: sourceKind || 'network',
      raw: raw,
      title: document.title || hostLabel()
    });
  }

  function inspectBody(text, url, contentType, sourceKind) {
    if (!text || typeof text !== 'string') return;
    if (isValidCaptionText(text, contentType)) {
      emitCaptionText(text, url, guessNameFromUrl(url, hostLabel() + ' · ' + (sourceKind || 'CC')), guessLangFromUrl(url), sourceKind || 'network', /[?&]kind=asr/i.test(url || ''));
      return;
    }
    if (isHlsPlaylist(text) && !parsedPlaylists[url]) {
      parsedPlaylists[url] = true;
      // Master HLS playlist: look for #EXT-X-MEDIA:TYPE=SUBTITLES
      if (/#EXT-X-MEDIA:[^\\n]*TYPE=SUBTITLES/i.test(text)) {
        var lines = text.split(/\\r?\\n/);
        for (var i = 0; i < lines.length; i++) {
          var line = lines[i];
          if (!/#EXT-X-MEDIA:[^\\n]*TYPE=SUBTITLES/i.test(line)) continue;
          var uriM = /URI="([^"]+)"/i.exec(line);
          if (!uriM) continue;
          var langM = /LANGUAGE="([^"]+)"/i.exec(line);
          var nameM = /NAME="([^"]+)"/i.exec(line);
          var subUrl = resolveUrl(uriM[1], url);
          fetchSubtitleUrl(subUrl, (nameM && nameM[1]) || (langM && langM[1]) || 'HLS', (langM && langM[1]) || 'auto', 'hls');
        }
      }
    }
  }

  function fetchSubtitleUrl(url, label, lang, sourceKind) {
    if (!url || sentUrls['f:' + url]) return;
    sentUrls['f:' + url] = true;
    var f = origFetch || window.fetch;
    if (typeof f !== 'function') return;
    f.call(window, url, { credentials: 'include' })
      .then(function(r) { return r.ok ? r.text().then(function(t) { return { t: t, ct: r.headers.get('content-type') || '' }; }) : null; })
      .then(function(res) {
        if (!res || !res.t) return;
        if (isValidCaptionText(res.t, res.ct)) {
          emitCaptionText(res.t, url, label || (hostLabel() + ' · CC'), lang || 'auto', sourceKind || 'track');
        } else if (isHlsPlaylist(res.t)) {
          // Media subtitle playlist: fetch VTT segment URLs (first 60 segments cap for safety)
          var segs = res.t.split(/\\r?\\n/).filter(function(l) { return l && l[0] !== '#'; }).slice(0, 60);
          if (!segs.length) return;
          var segUrls = segs.map(function(s) { return resolveUrl(s.trim(), url); });
          Promise.all(segUrls.map(function(su) {
            return f.call(window, su, { credentials: 'include' }).then(function(r) { return r.ok ? r.text() : ''; }).catch(function() { return ''; });
          })).then(function(parts) {
            var merged = parts.filter(Boolean).join('\\n\\n');
            if (isValidCaptionText(merged, 'text/vtt')) {
              emitCaptionText(merged, url, label || (hostLabel() + ' · HLS'), lang || 'auto', 'hls');
            }
          }).catch(function() {});
        }
      })
      .catch(function() {});
  }

  // ---- 1. Network interception: fetch & XMLHttpRequest ----
  var origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function() {
      var args = arguments;
      var reqUrl = '';
      try { reqUrl = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || ''; } catch (_) {}
      var p = origFetch.apply(this, args);
      if (p && typeof p.then === 'function') {
        p.then(function(resp) {
          try {
            if (!resp || !resp.ok || typeof resp.clone !== 'function') return;
            var u = resp.url || reqUrl || '';
            var ct = (resp.headers && resp.headers.get('content-type')) || '';
            if (!CAPTION_URL_RE.test(u) && !CAPTION_TYPE_RE.test(ct)) return;
            resp.clone().text().then(function(body) {
              inspectBody(body, u, ct, /timedtext/i.test(u) ? 'timedtext' : /m3u8/i.test(u) ? 'hls' : 'network');
            }).catch(function() {});
          } catch (_) {}
        }).catch(function() {});
      }
      return p;
    };
  }

  var origOpen = XMLHttpRequest.prototype.open;
  var origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url) {
    try { this.__mccUrl = typeof url === 'string' ? url : String(url || ''); } catch (_) {}
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function() {
    var xhr = this;
    try {
      xhr.addEventListener('load', function() {
        try {
          if (xhr.status < 200 || xhr.status >= 300) return;
          if (xhr.responseType && xhr.responseType !== '' && xhr.responseType !== 'text') return;
          var u = xhr.responseURL || xhr.__mccUrl || '';
          var ct = xhr.getResponseHeader('content-type') || '';
          if (!CAPTION_URL_RE.test(u) && !CAPTION_TYPE_RE.test(ct)) return;
          inspectBody(xhr.responseText || '', u, ct, /timedtext/i.test(u) ? 'timedtext' : /m3u8/i.test(u) ? 'hls' : 'xhr');
        } catch (_) {}
      });
    } catch (_) {}
    return origSend.apply(this, arguments);
  };

  // ---- Floating Mongolian Subtitle Overlay ----
  var overlay = document.createElement('div');
  overlay.id = '__mcc_sub_overlay__';
  overlay.style.cssText = [
    'position:fixed',
    'left:10px',
    'right:10px',
    'bottom:14%',
    'z-index:2147483647',
    'pointer-events:none',
    'display:flex',
    'flex-direction:column',
    'align-items:center',
    'gap:4px',
    'text-align:center',
    'font-family:-apple-system,BlinkMacSystemFont,Roboto,sans-serif'
  ].join(';');

  var mnBox = document.createElement('div');
  mnBox.style.cssText = [
    'display:none',
    'max-width:92%',
    'padding:3px 9px',
    'border-radius:4px',
    'background:rgba(0,0,0,0.68)',
    'color:#ffffff',
    'font-size:17px',
    'font-weight:600',
    'line-height:1.35',
    'text-shadow:0 1px 2px rgba(0,0,0,0.85)',
    'white-space:pre-line'
  ].join(';');

  var origBox = document.createElement('div');
  origBox.style.cssText = [
    'display:none',
    'max-width:88%',
    'padding:2px 7px',
    'border-radius:4px',
    'background:rgba(0,0,0,0.5)',
    'color:rgba(255,255,255,0.82)',
    'font-size:12px',
    'font-weight:400',
    'line-height:1.3',
    'white-space:pre-line'
  ].join(';');

  overlay.appendChild(mnBox);
  overlay.appendChild(origBox);

  function mountOverlay() {
    var fs = document.fullscreenElement || document.webkitFullscreenElement;
    var parent = fs || document.body || document.documentElement;
    if (parent && overlay.parentNode !== parent) {
      parent.appendChild(overlay);
    }
  }
  mountOverlay();
  document.addEventListener('fullscreenchange', mountOverlay);
  document.addEventListener('webkitfullscreenchange', mountOverlay);

  // Softly hide original player captions while Mongolian translation is actively showing
  var CAPTION_CONTAINER_SELECTORS = [
    '.ytp-caption-window-container',
    'ytm-caption-window-renderer',
    '.vjs-text-track-display',
    '.jw-captions',
    '.plyr__captions',
    '.art-subtitle',
    '.shaka-text-container',
    '[data-media-captions]',
    '.vds-captions',
    '.vp-captions',
    '.player-timedtext-text-container'
  ];
  var hiddenEls = [];
  var lastHiddenOrig = '';
  function normTxt(s) {
    return String(s || '').replace(/\\s+/g, ' ').trim();
  }
  function setOriginalHidden(hide, origText) {
    if (!hide) {
      for (var i = 0; i < hiddenEls.length; i++) {
        try { hiddenEls[i].el.style.visibility = hiddenEls[i].prev; } catch (_) {}
      }
      hiddenEls = [];
      lastHiddenOrig = '';
      return;
    }
    var target = normTxt(origText);
    if (hiddenEls.length && target === lastHiddenOrig) return;
    // Restore previous custom nodes before hiding the next cue's node
    for (var r = 0; r < hiddenEls.length; r++) {
      try { hiddenEls[r].el.style.visibility = hiddenEls[r].prev; } catch (_) {}
    }
    hiddenEls = [];
    lastHiddenOrig = target;

    for (var s = 0; s < CAPTION_CONTAINER_SELECTORS.length; s++) {
      var list = document.querySelectorAll(CAPTION_CONTAINER_SELECTORS[s]);
      for (var j = 0; j < list.length; j++) {
        var el = list[j];
        if (el === overlay || overlay.contains(el)) continue;
        hiddenEls.push({ el: el, prev: el.style.visibility || '' });
        el.style.setProperty('visibility', 'hidden', 'important');
      }
    }

    // Universal fallback: match exact active subtitle text inside custom movie players (e.g. cinejoy/React players)
    if (target && target.length >= 3) {
      var parts = origText.split('\\n').map(normTxt).filter(function(p) { return p.length >= 3; });
      var cands = document.querySelectorAll('div, span, p');
      for (var k = 0; k < cands.length && k < 500; k++) {
        var cel = cands[k];
        if (cel === overlay || overlay.contains(cel)) continue;
        if (cel.querySelector && cel.querySelector('video, button, input, select, a, h1, h2')) continue;
        var txt = normTxt(cel.textContent);
        if (!txt) continue;
        if (txt === target || parts.indexOf(txt) >= 0) {
          hiddenEls.push({ el: cel, prev: cel.style.visibility || '' });
          cel.style.setProperty('visibility', 'hidden', 'important');
        }
      }
    }
  }

  window.__MCC_RENDER_SUB = function(mnText, origText, opts) {
    mountOverlay();
    var o = opts || {};
    var enabled = o.enabled !== false;
    var bilingual = Boolean(o.bilingual);
    var fontSize = Math.max(13, Math.min(32, Number(o.fontSize) || 17));
    var bottomPct = Math.max(4, Math.min(45, Number(o.bottomOffset) || 22));

    overlay.style.bottom = bottomPct + '%';
    mnBox.style.fontSize = fontSize + 'px';
    origBox.style.fontSize = Math.max(11, Math.round(fontSize * 0.68)) + 'px';

    if (!enabled) {
      mnBox.style.display = 'none';
      origBox.style.display = 'none';
      setOriginalHidden(false, '');
      return;
    }

    if (mnText) {
      setOriginalHidden(!bilingual, origText);
      mnBox.textContent = mnText;
      mnBox.style.display = 'inline-block';
      if (bilingual && origText) {
        origBox.textContent = origText;
        origBox.style.display = 'inline-block';
      } else {
        origBox.style.display = 'none';
      }
    } else if (origText) {
      setOriginalHidden(false, '');
      mnBox.style.display = 'none';
      origBox.textContent = origText;
      origBox.style.display = 'inline-block';
    } else {
      setOriginalHidden(false, '');
      mnBox.style.display = 'none';
      origBox.style.display = 'none';
    }
  };

  // ---- URL / SPA navigation detection ----
  var lastUrl = '';
  function reportUrl() {
    if (!IS_TOP) return;
    var href = location.href || '';
    if (href === lastUrl) return;
    lastUrl = href;
    sentUrls = {};
    parsedPlaylists = {};
    lastDomCaption = '';
    nativeStamps = {};
    setOriginalHidden(false, '');
    post({ type: 'URL', url: href, title: document.title || '' });
  }

  if (IS_TOP) {
    ['pushState', 'replaceState'].forEach(function(fn) {
      var orig = history[fn];
      if (typeof orig !== 'function') return;
      history[fn] = function() {
        var res = orig.apply(this, arguments);
        setTimeout(reportUrl, 80);
        return res;
      };
    });
    window.addEventListener('popstate', function() { setTimeout(reportUrl, 80); });
    window.addEventListener('yt-navigate-finish', function() { setTimeout(reportUrl, 120); });
    setInterval(reportUrl, 800);
    reportUrl();
  }

  // ---- 2. Active HTML5 <video> finder (including Shadow DOM!) ----
  var lastPauseState = null;
  var nativeStamps = {};

  function collectVideos(root, out) {
    try {
      var list = root.querySelectorAll('video');
      for (var i = 0; i < list.length; i++) out.push(list[i]);
      var all = root.querySelectorAll('*');
      for (var j = 0; j < all.length && j < 600; j++) {
        if (all[j].shadowRoot) collectVideos(all[j].shadowRoot, out);
      }
    } catch (_) {}
    return out;
  }

  function findBestVideo() {
    var videos = collectVideos(document, []);
    if (!videos.length) return null;
    videos = videos.filter(function(v) {
      try {
        var r = v.getBoundingClientRect();
        return r.width > 80 && r.height > 50;
      } catch (_) { return true; }
    });
    if (!videos.length) return null;
    videos.sort(function(a, b) {
      var pa = a.paused ? 0 : 1;
      var pb = b.paused ? 0 : 1;
      if (pb !== pa) return pb - pa;
      var ar = a.getBoundingClientRect();
      var br = b.getBoundingClientRect();
      return (br.width * br.height) - (ar.width * ar.height);
    });
    return videos[0];
  }

  function scanNativeTracks(video) {
    if (!video) return;
    // a) <track src="...">
    var tracks = video.querySelectorAll('track[src]');
    for (var i = 0; i < tracks.length; i++) {
      var t = tracks[i];
      var kind = (t.kind || '').toLowerCase();
      if (kind && kind !== 'subtitles' && kind !== 'captions') continue;
      if (t.src) fetchSubtitleUrl(t.src, t.label || t.srclang || (hostLabel() + ' · CC'), t.srclang || 'auto', 'track');
    }

    // b) video.textTracks (works even for blob/in-memory VTT cues!)
    var tts = video.textTracks || [];
    for (var j = 0; j < tts.length; j++) {
      var tt = tts[j];
      if (!tt || tt.label === 'Mongol CC') continue;
      if (tt.kind !== 'subtitles' && tt.kind !== 'captions') continue;
      if (tt.mode === 'disabled') {
        try { tt.mode = 'hidden'; } catch (_) {}
      }
      var list = tt.cues;
      if (list && list.length > 0) {
        var tid = 'tt-' + j + '-' + (tt.language || '') + '-' + (tt.label || '');
        var stamp = list.length + ':' + list[0].startTime;
        if (nativeStamps[tid] !== stamp) {
          nativeStamps[tid] = stamp;
          var cues = [];
          for (var k = 0; k < list.length && k < 5000; k++) {
            var c = list[k];
            if (c && typeof c.text === 'string' && c.text.trim()) {
              cues.push({ start: Number(c.startTime) || 0, end: Number(c.endTime) || 0, text: c.text });
            }
          }
          if (cues.length) {
            post({
              type: 'TRACK_CUES',
              trackId: tid,
              label: tt.label || tt.language || (hostLabel() + ' · HTML5'),
              lang: tt.language || 'auto',
              sourceKind: 'html5',
              cues: cues,
              title: document.title || hostLabel()
            });
          }
        }
      }
    }
  }

  // ---- 3. Universal live DOM caption observer (strict player caption containers only!) ----
  // Avoid broad [class*="subtitle"] selectors that can accidentally translate page titles/comments.
  var lastDomCaption = '';
  var DOM_CAPTION_SELECTORS = [
    '.ytp-caption-segment',
    'ytm-caption-window-renderer .caption-visual-line',
    '.captions-text span',
    '.player-timedtext-text-container span',
    '.vjs-text-track-display .vjs-text-track-cue',
    '.jw-text-track-cue',
    '.plyr__captions .plyr__caption',
    '.art-subtitle',
    '.shaka-text-container span',
    '.vp-captions span',
    '[data-purpose="captions-cue-text"]',
    '[data-media-captions] span',
    '.vds-captions span'
  ];

  function readDomCaption() {
    for (var i = 0; i < DOM_CAPTION_SELECTORS.length; i++) {
      var nodes = document.querySelectorAll(DOM_CAPTION_SELECTORS[i]);
      if (!nodes || !nodes.length) continue;
      var parts = [];
      for (var j = 0; j < nodes.length && j < 10; j++) {
        var el = nodes[j];
        if (el === overlay || overlay.contains(el)) continue;
        var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (rect && (rect.width < 10 || rect.height < 8)) continue;
        var txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
        if (txt && parts[parts.length - 1] !== txt) parts.push(txt);
      }
      var joined = parts.join(' ').trim();
      if (joined && joined.length > 1 && joined.length < 320) return joined;
    }
    return '';
  }

  setInterval(function() {
    var v = findBestVideo();
    if (v) {
      scanNativeTracks(v);
      var paused = Boolean(v.paused);
      if (lastPauseState !== paused) {
        lastPauseState = paused;
        post({ type: 'PLAYSTATE', paused: paused, currentTime: Number(v.currentTime) || 0 });
      }
      post({
        type: 'TIME',
        currentTime: Number(v.currentTime) || 0,
        duration: Number(v.duration) || 0,
        paused: paused,
        title: document.title || hostLabel()
      });
    }
    var domTxt = readDomCaption();
    if (domTxt && domTxt !== lastDomCaption) {
      lastDomCaption = domTxt;
      post({ type: 'DOM_CAPTION', text: domTxt, title: document.title || hostLabel() });
    }
  }, 200);
})();
true;
`;

export function buildRenderSubScript(
  mnText: string,
  origText: string,
  opts: { enabled: boolean; bilingual: boolean; fontSize: number; bottomOffset: number }
): string {
  return `window.__MCC_RENDER_SUB && window.__MCC_RENDER_SUB(${JSON.stringify(mnText)}, ${JSON.stringify(origText)}, ${JSON.stringify(opts)}); true;`;
}
