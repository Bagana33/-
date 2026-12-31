// Main controller for Mongol CC Standalone Web Video Player (PWA).
import { APP_CONFIG } from './config.js';
import { parseSubtitles, activeAt, formatClock, formatSrt, formatVtt, extractYouTubeId } from './captions.js';
import { createAuthClient } from './auth.js';
import { ProgressiveTranslator } from './translator.js';

const $ = id => document.getElementById(id);

const DEMO_SRT = `1
00:00:00,500 --> 00:00:04,500
I really believe there's only one main thing separating you from the person you want to become.

2
00:00:04,700 --> 00:00:08,500
See, when you literally freeze under pressure, you kind of lose it.

3
00:00:08,700 --> 00:00:12,500
Back in 2018 we used to struggle, but next year we're going to crush it.

4
00:00:12,700 --> 00:00:16,500
Hold on, you didn't mess up—you just need to figure out what works.

5
00:00:16,700 --> 00:00:20,500
At the end of the day, consistent habits always beat motivation.`;

const auth = createAuthClient();
const state = {
  sourceType: 'none', // 'none' | 'local' | 'url' | 'youtube'
  ytVideoId: '',
  ytTracks: [],
  mediaObjectUrl: '',
  ytPlayer: null,
  ytReady: false,
  ytApiLoading: null,
  cues: [],
  translations: new Map(), // cue.id -> Mongolian text
  trackName: '',
  selectedPlanId: 'pro_quarterly',
  authState: { loggedIn: false, profile: null, pendingOtp: null, leaseConflict: null },
  prefs: loadPrefs(),
  lastActiveCueKey: ''
};

function loadPrefs() {
  try {
    return Object.assign(
      { captions: true, bilingual: false, fontSize: 28, pos: 9, offset: 0, autoScroll: true },
      JSON.parse(localStorage.getItem('mcc_web_prefs') || '{}')
    );
  } catch {
    return { captions: true, bilingual: false, fontSize: 28, pos: 9, offset: 0, autoScroll: true };
  }
}
function savePrefs() {
  try { localStorage.setItem('mcc_web_prefs', JSON.stringify(state.prefs)); } catch {}
}

function showAlert(msg) {
  const box = $('alert-box');
  if (!msg) { box.hidden = true; box.textContent = ''; return; }
  box.textContent = msg;
  box.hidden = false;
}

function getCurrentTime() {
  if (state.sourceType === 'youtube' && state.ytPlayer?.getCurrentTime) {
    try { return Number(state.ytPlayer.getCurrentTime()) || 0; } catch { return 0; }
  }
  return Number($('video').currentTime) || 0;
}

function seekTo(seconds) {
  const t = Math.max(0, Number(seconds) || 0);
  if (state.sourceType === 'youtube' && state.ytPlayer?.seekTo) {
    state.ytPlayer.seekTo(t, true);
  } else {
    $('video').currentTime = t;
  }
}

function togglePlay() {
  if (state.sourceType === 'youtube' && state.ytPlayer?.getPlayerState) {
    const s = state.ytPlayer.getPlayerState();
    if (s === 1) state.ytPlayer.pauseVideo();
    else state.ytPlayer.playVideo();
    return;
  }
  const v = $('video');
  if (!v.src) return;
  if (v.paused) v.play().catch(() => {});
  else v.pause();
}

const translator = new ProgressiveTranslator({
  auth,
  batchSize: 8,
  onUpdate: ({ done } = {}) => {
    updateProgress();
    renderCueListTranslations();
    renderOverlay();
    if (done) {
      $('btn-stop').hidden = true;
      $('btn-translate').disabled = !state.cues.length;
      $('status-text').textContent = `Бэлэн · ${state.translations.size}/${state.cues.length} мөр`;
      auth.fetchProfile().then(applyAuthState).catch(() => {});
    }
  },
  onFatalError: err => {
    $('btn-stop').hidden = true;
    $('btn-translate').disabled = !state.cues.length;
    const code = err?.code;
    if (code === 'LOGIN_REQUIRED' || code === 'SESSION_EXPIRED' || code === 'SESSION_REVOKED') {
      state.authState = { loggedIn: false, profile: null, pendingOtp: auth.getPendingOtp(), leaseConflict: null };
      applyAuthState(state.authState);
      openAccountModal();
      $('status-text').textContent = 'Имэйлээр нэвтэрнэ үү';
      return;
    }
    if (code === 'ACTIVE_ON_OTHER_DEVICE') {
      $('lease-banner').hidden = false;
      $('lease-banner-text').textContent = `${err.activeDeviceLabel || 'Өөр төхөөрөмж'} дээр идэвхтэй байна.`;
      $('status-text').textContent = 'Өөр төхөөрөмж дээр идэвхтэй';
      return;
    }
    if (code === 'TRIAL_EXPIRED' || code === 'PLAN_EXPIRED' || code === 'TRIAL_QUOTA_REACHED' || code === 'MONTHLY_QUOTA_REACHED') {
      showAlert(err.message);
      openAccountModal();
      $('status-text').textContent = 'Багцаа сунгана уу';
      return;
    }
    showAlert(err?.message || 'Орчуулгын алдаа гарлаа.');
    $('status-text').textContent = 'Алдаа гарлаа';
  }
});

// ---- Media Loading ----
function clearYt() {
  if (state.ytPlayer?.destroy) {
    try { state.ytPlayer.destroy(); } catch {}
  }
  state.ytPlayer = null;
  state.ytVideoId = '';
  state.ytTracks = [];
  $('yt-track-select').hidden = true;
  $('yt-track-select').replaceChildren();
  $('yt-mount').innerHTML = '';
  $('yt-mount').hidden = true;
}

function loadLocalVideo(file) {
  if (!file) return;
  showAlert('');
  clearYt();
  if (state.mediaObjectUrl) URL.revokeObjectURL(state.mediaObjectUrl);
  state.mediaObjectUrl = URL.createObjectURL(file);
  const v = $('video');
  v.src = state.mediaObjectUrl;
  v.hidden = false;
  state.sourceType = 'local';
  $('empty-state').hidden = true;
  if (!$('input-topic').value) {
    $('input-topic').value = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 80);
  }
  if (!state.cues.length) {
    $('status-text').textContent = 'Видео нээгдлээ — SRT/VTT хадмал оруулна уу';
  }
}

function renderYtTracks(tracks, selectedLang) {
  const sel = $('yt-track-select');
  sel.replaceChildren();
  if (!Array.isArray(tracks) || tracks.length <= 1) {
    sel.hidden = true;
    return;
  }
  for (const t of tracks) {
    const opt = document.createElement('option');
    opt.value = t.languageCode;
    opt.textContent = t.name || t.languageCode;
    if (t.languageCode === selectedLang) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.hidden = false;
}

async function fetchYouTubeCaptions(videoId, lang = '') {
  if (!videoId) return;
  $('status-text').textContent = 'YouTube хадмал хайж байна…';
  showAlert('');
  try {
    const q = new URLSearchParams({ v: videoId });
    if (lang) q.set('lang', lang);
    const res = await fetch(`./api/youtube-captions?${q.toString()}`, {
      signal: AbortSignal.timeout(15000)
    });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json().catch(() => null) : null;
    if (!res.ok || !data?.ok || !data?.raw) {
      if (data?.title && !$('input-topic').value) $('input-topic').value = data.title.slice(0, 80);
      $('status-text').textContent = 'Хадмал автоматаар олдсонгүй — оруулах эсвэл наана уу';
      showAlert(data?.message || 'Энэ видеоноос хадмал автоматаар татаж чадсангүй. «Хадмал оруулах» эсвэл «Хадмал наах» товчоор SRT/VTT/YouTube transcript оруулна уу.');
      return;
    }
    if (state.ytVideoId !== videoId) return; // user switched video meanwhile
    if (data.title) $('input-topic').value = data.title.slice(0, 80);
    state.ytTracks = Array.isArray(data.tracks) ? data.tracks : [];
    renderYtTracks(state.ytTracks, data.languageCode);
    loadSubtitleText(data.raw, `YouTube · ${data.trackName || data.languageCode || 'CC'}`);
    $('status-text').textContent = `YouTube хадмал бэлэн (${state.cues.length} мөр)`;
  } catch {
    if (state.ytVideoId !== videoId) return;
    $('status-text').textContent = 'Хадмал автоматаар олдсонгүй — оруулах эсвэл наана уу';
    showAlert('YouTube хадмал автоматаар татаж чадсангүй. «Хадмал оруулах» эсвэл «Хадмал наах» товчоор SRT/VTT/YouTube transcript оруулна уу.');
  }
}

function loadYouTubeApi() {
  if (globalThis.YT?.Player) return Promise.resolve();
  if (state.ytApiLoading) return state.ytApiLoading;
  state.ytApiLoading = new Promise(resolve => {
    const prev = globalThis.onYouTubeIframeAPIReady;
    globalThis.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(tag);
  });
  return state.ytApiLoading;
}

async function loadYouTubeVideo(videoId) {
  showAlert('');
  const v = $('video');
  v.pause();
  v.removeAttribute('src');
  v.hidden = true;
  clearYt();
  state.sourceType = 'youtube';
  state.ytVideoId = videoId;
  state.cues = [];
  state.translations.clear();
  $('track-meta').textContent = 'YouTube хадмал шалгаж байна…';
  $('btn-translate').disabled = true;
  $('btn-export-srt').disabled = true;
  $('btn-export-vtt').disabled = true;
  renderCueList();
  updateProgress();
  renderOverlay();
  $('empty-state').hidden = true;
  $('yt-mount').hidden = false;
  const host = document.createElement('div');
  host.id = 'yt-player-inner';
  $('yt-mount').appendChild(host);
  const captionPromise = fetchYouTubeCaptions(videoId);
  await loadYouTubeApi();
  state.ytPlayer = new globalThis.YT.Player('yt-player-inner', {
    videoId,
    playerVars: { rel: 0, modestbranding: 1, cc_load_policy: 0 },
    events: {
      onStateChange: e => {
        // 2 = PAUSED, 0 = ENDED -> release active lease lock cleanly
        if (e.data === 2 || e.data === 0) auth.releaseLease();
      }
    }
  });
  await captionPromise;
}

async function loadUrlSource(raw) {
  const value = String(raw || '').trim();
  if (!value) return;
  const ytId = extractYouTubeId(value);
  if (ytId) {
    await loadYouTubeVideo(ytId);
    $('url-bar').hidden = true;
    return;
  }
  if (/^https?:\/\//i.test(value)) {
    showAlert('');
    clearYt();
    const v = $('video');
    v.src = value;
    v.hidden = false;
    state.sourceType = 'url';
    $('empty-state').hidden = true;
    $('url-bar').hidden = true;
    if (!state.cues.length) {
      $('status-text').textContent = 'Видео нээгдлээ — SRT/VTT хадмал оруулна уу';
    }
    return;
  }
  showAlert('YouTube холбоос эсвэл http(s) видео URL оруулна уу.');
}

async function loadSubtitleFile(file) {
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    showAlert('Хадмалын файл 5 МБ-аас бага байх ёстой.');
    return;
  }
  const text = await file.text();
  loadSubtitleText(text, file.name);
}

function loadSubtitleText(text, label = 'Хадмал') {
  translator.stop();
  const cues = parseSubtitles(text);
  if (!cues.length) {
    showAlert('Хүчинтэй хадмалын мөр олдсонгүй (SRT, VTT, TTML, JSON3 дэмжинэ).');
    return;
  }
  showAlert('');
  state.cues = cues;
  state.translations.clear();
  state.trackName = label;
  $('track-meta').textContent = `${label} · ${cues.length} мөр`;
  $('btn-translate').disabled = false;
  $('btn-stop').hidden = true;
  $('btn-export-srt').disabled = false;
  $('btn-export-vtt').disabled = false;
  $('status-text').textContent = 'Орчуулахад бэлэн';
  renderCueList();
  updateProgress();
  renderOverlay();
}

// ---- Subtitle List & Overlay ----
function updateProgress() {
  const total = state.cues.length;
  const done = state.translations.size;
  $('progress-fill').style.width = total ? `${Math.round((done / total) * 100)}%` : '0%';
  $('progress-label').textContent = `${done} / ${total}`;
}

function renderCueList() {
  const list = $('cue-list');
  const query = $('input-search').value.trim().toLowerCase();
  list.replaceChildren();
  if (!state.cues.length) {
    const empty = document.createElement('div');
    empty.className = 'cue-empty';
    empty.textContent = 'Хадмал оруулсны дараа бүх мөр энд гарна.';
    list.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const cue of state.cues) {
    const mn = state.translations.get(cue.id) || '';
    if (query && !cue.text.toLowerCase().includes(query) && !mn.toLowerCase().includes(query)) continue;
    const item = document.createElement('div');
    item.className = 'cue-item';
    item.dataset.id = cue.id;
    item.onclick = e => {
      if (e.target.isContentEditable) return;
      seekTo(cue.start);
    };

    const timeEl = document.createElement('div');
    timeEl.className = 'cue-time';
    timeEl.textContent = `${formatClock(cue.start)} → ${formatClock(cue.end)}`;

    const origEl = document.createElement('div');
    origEl.className = 'cue-orig';
    origEl.textContent = cue.text;

    const mnEl = document.createElement('div');
    mnEl.className = `cue-mn${mn ? '' : ' pending'}`;
    mnEl.contentEditable = 'true';
    mnEl.spellcheck = false;
    mnEl.textContent = mn || 'Орчуулаагүй… (дарж бичиж болно)';
    mnEl.addEventListener('focus', () => {
      if (mnEl.classList.contains('pending')) {
        mnEl.classList.remove('pending');
        mnEl.textContent = '';
      }
    });
    mnEl.addEventListener('blur', () => {
      const val = mnEl.textContent.trim();
      if (val) {
        state.translations.set(cue.id, val);
        mnEl.classList.remove('pending');
      } else {
        state.translations.delete(cue.id);
        mnEl.classList.add('pending');
        mnEl.textContent = 'Орчуулаагүй… (дарж бичиж болно)';
      }
      updateProgress();
      renderOverlay();
    });

    item.append(timeEl, origEl, mnEl);
    frag.appendChild(item);
  }
  list.appendChild(frag);
}

function renderCueListTranslations() {
  for (const el of document.querySelectorAll('.cue-item')) {
    const id = el.dataset.id;
    const mnEl = el.querySelector('.cue-mn');
    if (!mnEl || document.activeElement === mnEl) continue;
    const val = state.translations.get(id);
    if (val) {
      mnEl.textContent = val;
      mnEl.classList.remove('pending');
    }
  }
}

function renderOverlay() {
  const overlay = $('sub-overlay');
  overlay.style.bottom = `${state.prefs.pos}%`;
  const mnEl = $('sub-mn');
  const origEl = $('sub-orig');
  mnEl.style.fontSize = `${state.prefs.fontSize}px`;
  origEl.style.fontSize = `${Math.max(12, Math.round(state.prefs.fontSize * 0.62))}px`;

  if (!state.prefs.captions || !state.cues.length) {
    mnEl.hidden = true;
    origEl.hidden = true;
    return;
  }

  const time = getCurrentTime() - (Number(state.prefs.offset) || 0);
  const active = activeAt(state.cues, time);
  const key = active.map(c => c.id).join(',');

  if (key !== state.lastActiveCueKey) {
    state.lastActiveCueKey = key;
    for (const row of document.querySelectorAll('.cue-item.active')) row.classList.remove('active');
    if (active.length) {
      const firstEl = document.querySelector(`.cue-item[data-id="${active[0].id}"]`);
      if (firstEl) {
        firstEl.classList.add('active');
        if (state.prefs.autoScroll) {
          firstEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    }
  }

  if (!active.length) {
    mnEl.hidden = true;
    origEl.hidden = true;
    return;
  }

  const mnText = active.map(c => state.translations.get(c.id)).filter(Boolean).join('\n');
  const origText = active.map(c => c.text).join('\n');

  if (mnText) {
    mnEl.textContent = mnText;
    mnEl.hidden = false;
    origEl.textContent = origText;
    origEl.hidden = !state.prefs.bilingual;
  } else {
    mnEl.hidden = true;
    origEl.textContent = origText;
    origEl.hidden = false;
  }
}

function startTranslation(forceTakeover = false) {
  if (!state.cues.length) return;
  if (!auth.getSessionToken()) {
    openAccountModal();
    $('auth-msg').textContent = 'Орчуулга эхлүүлэхийн тулд имэйлээр нэвтэрнэ үү.';
    return;
  }
  showAlert('');
  $('lease-banner').hidden = true;
  $('btn-translate').disabled = true;
  $('btn-stop').hidden = false;
  $('status-text').textContent = 'Орчуулж байна…';
  translator.translateAll({
    cues: state.cues,
    translations: state.translations,
    topic: $('input-topic').value.trim(),
    startTime: getCurrentTime(),
    forceTakeover
  });
}

// ---- Export ----
function downloadFile(filename, content, mime) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function getExportCues() {
  return state.cues.map(c => ({
    start: c.start,
    end: c.end,
    text: state.translations.get(c.id) || c.text
  }));
}

// ---- Auth & Payment Modal ----
let resendTimer = null;
function startResendCooldown(seconds = 60) {
  const btn = $('btn-resend-otp');
  clearInterval(resendTimer);
  let left = Math.max(1, Number(seconds) || 60);
  btn.disabled = true;
  btn.textContent = `Дахин авах (${left}с)`;
  resendTimer = setInterval(() => {
    left--;
    if (left <= 0) {
      clearInterval(resendTimer);
      btn.disabled = false;
      btn.textContent = 'Дахин код авах';
    } else {
      btn.textContent = `Дахин авах (${left}с)`;
    }
  }, 1000);
}

function formatQuota(p) {
  if (!p) return '';
  if (p.mode === 'paid') {
    const hrs = Math.max(0, ((Number(p.quota_seconds_month) || 180000) - (Number(p.seconds_used_month) || 0)) / 3600).toFixed(1);
    const d = p.paid_until ? new Date(p.paid_until).toLocaleDateString('mn-MN') : '';
    return `Pro идэвхтэй (${d} хүртэл) · Квот: ${hrs} цаг · Солих: ${p.switches_left ?? 3}`;
  }
  const min = Math.max(0, Math.ceil(((Number(p.trial_seconds_limit) || 5400) - (Number(p.trial_seconds_used) || 0)) / 60));
  return `Туршилт · ${min} мин үлдсэн`;
}

function renderPaymentUI(p) {
  const planGrid = $('plan-grid');
  planGrid.replaceChildren();
  const plans = APP_CONFIG.plans;
  const active = plans.find(x => x.id === state.selectedPlanId) || plans[0];
  state.selectedPlanId = active.id;
  $('pay-step-title').textContent = `Данс руу ${active.priceMnt.toLocaleString('en-US')}₮ шилжүүлэх`;
  for (const pl of plans) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `plan-card${pl.id === state.selectedPlanId ? ' selected' : ''}`;
    if (pl.badge) {
      const b = document.createElement('span');
      b.className = 'plan-badge';
      b.textContent = pl.badge;
      btn.append(b);
    }
    btn.insertAdjacentHTML('beforeend', `<span class="plan-label">${pl.label}</span><span class="plan-price">${pl.priceMnt.toLocaleString('en-US')}₮</span><span class="plan-sub">${pl.days} хоног</span>`);
    btn.onclick = () => { state.selectedPlanId = pl.id; renderPaymentUI(p); };
    planGrid.append(btn);
  }

  const banks = $('pay-banks');
  banks.replaceChildren();
  for (const b of APP_CONFIG.bankAccounts) {
    const row = document.createElement('div');
    row.className = 'bank-item';
    const info = document.createElement('div');
    info.innerHTML = `<div class="bank-name">${b.bankName} · ${b.shortAccount}</div><div class="bank-acc">${b.account}</div>`;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'btn secondary sm';
    copy.textContent = 'Хуулах';
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(b.account);
        copy.textContent = 'Хууллаа ✓';
        setTimeout(() => { copy.textContent = 'Хуулах'; }, 1500);
      } catch {}
    };
    row.append(info, copy);
    banks.append(row);
  }
  $('prof-code').textContent = p?.license_code || 'EXT-XXXXXX';
  $('link-support').href = APP_CONFIG.supportUrl;
}

function applyAuthState(s) {
  state.authState = s;
  const loggedIn = Boolean(s?.loggedIn && s?.profile);
  $('auth-view').hidden = loggedIn;
  $('profile-view').hidden = !loggedIn;
  $('lease-banner').hidden = !(loggedIn && s?.leaseConflict);
  if (s?.leaseConflict) {
    $('lease-banner-text').textContent = `${s.leaseConflict.activeDeviceLabel || 'Өөр төхөөрөмж'} дээр идэвхтэй байна.`;
  }

  if (loggedIn) {
    const p = s.profile;
    $('btn-account').textContent = p.mode === 'paid' ? 'Pro ✓' : (p.email?.split('@')[0] || 'Бүртгэл');
    $('prof-email').textContent = p.email || '';
    $('prof-quota').textContent = formatQuota(p);
    renderPaymentUI(p);
    if (p.referred_by) {
      $('ref-input-row').hidden = true;
      $('ref-msg').textContent = p.referral_rewarded
        ? `✓ ${p.referred_by} кодын +${APP_CONFIG.referralBonusDays} хоног орсон.`
        : `✓ ${p.referred_by} код холбогдсон. Анхны төлбөрөөр +${APP_CONFIG.referralBonusDays} хоног нэмэгдэнэ.`;
    } else {
      $('ref-input-row').hidden = false;
      const cnt = Number(p.referral_count) || 0;
      $('ref-msg').textContent = cnt > 0 ? `Урьсан найз: ${cnt} · Нийт үнэгүй: +${p.referral_bonus_days || 0} хоног` : '';
    }
  } else {
    $('btn-account').textContent = 'Нэвтрэх';
    if (s?.pendingOtp?.email) {
      $('auth-email').value = s.pendingOtp.email;
      $('otp-step-email').hidden = true;
      $('otp-step-code').hidden = false;
      if (!$('auth-msg').textContent) $('auth-msg').textContent = `${s.pendingOtp.email} руу код илгээсэн. Кодоо оруулна уу.`;
      const left = Math.ceil(((Number(s.pendingOtp.resendUntil) || 0) - Date.now()) / 1000);
      if (left > 0) startResendCooldown(left);
    } else {
      $('otp-step-email').hidden = false;
      $('otp-step-code').hidden = true;
    }
  }
}

function openAccountModal() { $('modal-account').hidden = false; }
function closeAccountModal() { $('modal-account').hidden = true; }

// ---- Bind Events ----
function syncPrefsUI() {
  $('chk-captions').checked = state.prefs.captions;
  $('chk-bilingual').checked = state.prefs.bilingual;
  $('num-font').value = state.prefs.fontSize;
  $('num-pos').value = state.prefs.pos;
  $('num-offset').value = state.prefs.offset;
  $('chk-autoscroll').checked = state.prefs.autoScroll;
}

$('btn-open-video').onclick = () => $('input-video').click();
$('btn-empty-video').onclick = () => $('input-video').click();
$('btn-open-sub').onclick = () => $('input-sub').click();
$('btn-empty-sub').onclick = () => $('input-sub').click();
$('btn-paste-sub').onclick = () => { $('paste-msg').textContent = ''; $('modal-paste-sub').hidden = false; $('textarea-paste-sub').focus(); };
$('btn-empty-paste').onclick = () => $('btn-paste-sub').click();
$('btn-close-paste').onclick = () => { $('modal-paste-sub').hidden = true; };
$('modal-paste-sub').onclick = e => { if (e.target === $('modal-paste-sub')) $('modal-paste-sub').hidden = true; };
$('btn-apply-paste').onclick = () => {
  const raw = $('textarea-paste-sub').value;
  if (!raw.trim()) {
    $('paste-msg').textContent = 'Хадмалын текстээ наана уу.';
    return;
  }
  const cues = parseSubtitles(raw);
  if (!cues.length) {
    $('paste-msg').textContent = 'Хугацаатай хадмал (SRT/VTT/0:00 transcript) олдсонгүй.';
    return;
  }
  loadSubtitleText(raw, 'Наасан хадмал');
  $('modal-paste-sub').hidden = true;
  $('textarea-paste-sub').value = '';
  $('paste-msg').textContent = '';
};
$('yt-track-select').onchange = e => {
  if (state.ytVideoId) fetchYouTubeCaptions(state.ytVideoId, e.target.value);
};
$('btn-open-url').onclick = () => { $('url-bar').hidden = !$('url-bar').hidden; if (!$('url-bar').hidden) $('input-url').focus(); };
$('btn-empty-yt').onclick = () => { $('url-bar').hidden = false; $('input-url').focus(); };
$('btn-close-url').onclick = () => { $('url-bar').hidden = true; };
$('btn-load-url').onclick = () => loadUrlSource($('input-url').value);
$('input-url').addEventListener('keydown', e => { if (e.key === 'Enter') loadUrlSource($('input-url').value); });
$('input-video').onchange = e => { loadLocalVideo(e.target.files[0]); e.target.value = ''; };
$('input-sub').onchange = e => { loadSubtitleFile(e.target.files[0]); e.target.value = ''; };
$('btn-load-demo').onclick = () => {
  $('input-topic').value = 'Self Improvement Reel';
  loadSubtitleText(DEMO_SRT, 'Жишээ хадмал (Demo)');
};

$('btn-translate').onclick = () => startTranslation(false);
$('btn-stop').onclick = () => { translator.stop(); auth.releaseLease(); $('btn-stop').hidden = true; $('btn-translate').disabled = !state.cues.length; $('status-text').textContent = 'Зогсоосон'; };
$('btn-takeover').onclick = () => startTranslation(true);

$('btn-export-srt').onclick = () => downloadFile(`${($('input-topic').value.trim() || 'mongol-cc')}.srt`, formatSrt(getExportCues()), 'application/x-subrip;charset=utf-8');
$('btn-export-vtt').onclick = () => downloadFile(`${($('input-topic').value.trim() || 'mongol-cc')}.vtt`, formatVtt(getExportCues()), 'text/vtt;charset=utf-8');
$('btn-fullscreen').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else $('stage').requestFullscreen?.().catch(() => {});
};

$('chk-captions').onchange = e => { state.prefs.captions = e.target.checked; savePrefs(); renderOverlay(); };
$('chk-bilingual').onchange = e => { state.prefs.bilingual = e.target.checked; savePrefs(); renderOverlay(); };
$('chk-autoscroll').onchange = e => { state.prefs.autoScroll = e.target.checked; savePrefs(); };
$('num-font').onchange = e => { state.prefs.fontSize = Math.max(16, Math.min(52, Number(e.target.value) || 28)); e.target.value = state.prefs.fontSize; savePrefs(); renderOverlay(); };
$('num-pos').onchange = e => { state.prefs.pos = Math.max(4, Math.min(35, Number(e.target.value) || 9)); e.target.value = state.prefs.pos; savePrefs(); renderOverlay(); };
$('num-offset').onchange = e => { state.prefs.offset = Math.max(-120, Math.min(120, Number(e.target.value) || 0)); e.target.value = state.prefs.offset; savePrefs(); renderOverlay(); };
$('input-search').addEventListener('input', renderCueList);

$('video').addEventListener('pause', () => auth.releaseLease());
globalThis.addEventListener('pagehide', () => auth.releaseLease());

// Drag & drop media or subtitles right onto the stage
const stage = $('stage');
stage.addEventListener('dragover', e => { e.preventDefault(); $('drop-overlay').hidden = false; });
stage.addEventListener('dragleave', e => { if (!stage.contains(e.relatedTarget)) $('drop-overlay').hidden = true; });
stage.addEventListener('drop', e => {
  e.preventDefault();
  $('drop-overlay').hidden = true;
  for (const file of Array.from(e.dataTransfer?.files || [])) {
    if (/\.(srt|vtt|ttml|dfxp|xml|json)$/i.test(file.name)) loadSubtitleFile(file);
    else if (file.type.startsWith('video/') || file.type.startsWith('audio/') || /\.(mp4|mkv|webm|mov|m4v|mp3|m4a)$/i.test(file.name)) loadLocalVideo(file);
  }
});

// Account / OTP / Payment / Referral events
$('btn-account').onclick = openAccountModal;
$('btn-close-account').onclick = closeAccountModal;
$('modal-account').onclick = e => { if (e.target === $('modal-account')) closeAccountModal(); };
$('btn-shortcuts').onclick = () => { $('modal-shortcuts').hidden = false; };
$('btn-close-shortcuts').onclick = () => { $('modal-shortcuts').hidden = true; };
$('modal-shortcuts').onclick = e => { if (e.target === $('modal-shortcuts')) $('modal-shortcuts').hidden = true; };

$('btn-send-otp').onclick = async () => {
  const email = $('auth-email').value.trim();
  if (!email) return;
  $('btn-send-otp').disabled = true;
  $('auth-msg').textContent = 'Код илгээж байна…';
  try {
    const res = await auth.requestOtp(email);
    $('otp-step-email').hidden = true;
    $('otp-step-code').hidden = false;
    $('auth-msg').textContent = `${email} хаяг руу 6 оронтой код илгээлээ.`;
    startResendCooldown(res.resend_after_seconds || 60);
    $('auth-code').focus();
  } catch (e) {
    $('auth-msg').textContent = e.message;
  } finally {
    $('btn-send-otp').disabled = false;
  }
};
$('btn-resend-otp').onclick = () => $('btn-send-otp').click();
$('btn-change-email').onclick = () => {
  clearInterval(resendTimer);
  auth.clearPendingOtp();
  $('otp-step-email').hidden = false;
  $('otp-step-code').hidden = true;
  $('auth-code').value = '';
  $('auth-msg').textContent = '';
};
$('btn-verify-otp').onclick = async () => {
  const email = $('auth-email').value.trim();
  const code = $('auth-code').value.trim();
  if (!email || !code) return;
  $('btn-verify-otp').disabled = true;
  $('auth-msg').textContent = 'Шалгаж байна…';
  try {
    await auth.verifyOtp(email, code);
    $('auth-code').value = '';
    $('auth-msg').textContent = '';
    applyAuthState(await auth.fetchProfile());
  } catch (e) {
    $('auth-msg').textContent = e.message;
  } finally {
    $('btn-verify-otp').disabled = false;
  }
};
$('auth-email').addEventListener('keydown', e => { if (e.key === 'Enter') $('btn-send-otp').click(); });
$('auth-code').addEventListener('keydown', e => { if (e.key === 'Enter') $('btn-verify-otp').click(); });

$('btn-logout').onclick = async () => {
  translator.stop();
  await auth.logout();
  applyAuthState({ loggedIn: false, profile: null, pendingOtp: null, leaseConflict: null });
};
$('btn-copy-code').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('prof-code').textContent);
    $('btn-copy-code').textContent = 'Хууллаа ✓';
    setTimeout(() => { $('btn-copy-code').textContent = 'Хуулах'; }, 1500);
  } catch {}
};
$('btn-check-payment').onclick = async () => {
  $('btn-check-payment').disabled = true;
  $('pay-msg').textContent = 'Төлбөр шалгаж байна…';
  try {
    const s = await auth.fetchProfile();
    applyAuthState(s);
    $('pay-msg').textContent = s?.profile?.mode === 'paid'
      ? 'Баяр хүргэе! Таны Pro эрх идэвхжсэн байна.'
      : 'Хараахан баталгаажаагүй байна. Шилжүүлгээс хойш 1–2 минут хүлээгээд дахин шалгана уу.';
  } finally {
    $('btn-check-payment').disabled = false;
  }
};
$('btn-apply-ref').onclick = async () => {
  const code = $('input-ref').value.trim();
  if (!code) return;
  $('btn-apply-ref').disabled = true;
  try {
    applyAuthState(await auth.applyReferral(code));
    $('input-ref').value = '';
  } catch (e) {
    $('ref-msg').textContent = e.message;
  } finally {
    $('btn-apply-ref').disabled = false;
  }
};

// Keyboard shortcuts
document.addEventListener('keydown', e => {
  if (['INPUT', 'TEXTAREA'].includes(e.target?.tagName) || e.target?.isContentEditable) return;
  if (e.key === ' ') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'ArrowLeft') seekTo(getCurrentTime() - 5);
  else if (e.key === 'ArrowRight') seekTo(getCurrentTime() + 5);
  else if (e.key.toLowerCase() === 'c') { state.prefs.captions = !state.prefs.captions; syncPrefsUI(); savePrefs(); renderOverlay(); }
  else if (e.key.toLowerCase() === 'b') { state.prefs.bilingual = !state.prefs.bilingual; syncPrefsUI(); savePrefs(); renderOverlay(); }
  else if (e.key === '[') { state.prefs.offset = Math.round((state.prefs.offset - 0.5) * 10) / 10; syncPrefsUI(); savePrefs(); renderOverlay(); }
  else if (e.key === ']') { state.prefs.offset = Math.round((state.prefs.offset + 0.5) * 10) / 10; syncPrefsUI(); savePrefs(); renderOverlay(); }
  else if (e.key.toLowerCase() === 'f') { $('btn-fullscreen').click(); }
});

// Init
syncPrefsUI();
applyAuthState(auth.getLocalState());
auth.fetchProfile().then(applyAuthState).catch(() => {});
setInterval(renderOverlay, 120);

if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
