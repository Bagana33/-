// Standalone Web App Auth, OTP Session, Lease Lock & Referral Client.
// Talks directly to Mongol CC's Supabase Edge Function (API keys stay 100% server-side).
import { APP_CONFIG } from './config.js';

const KEYS = {
  session: 'mcc_web_session_token',
  installId: 'mcc_web_install_id',
  profile: 'mcc_web_profile',
  pendingOtp: 'mcc_web_pending_otp',
  leaseConflict: 'mcc_web_lease_conflict'
};
const OTP_TTL_MS = 10 * 60 * 1000;

function readStorage(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeStorage(key, value) {
  try {
    if (value == null || value === '') localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* ignore quota errors */ }
}
function readJson(key) {
  const raw = readStorage(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
function writeJson(key, value) {
  writeStorage(key, value == null ? null : JSON.stringify(value));
}

export function createAuthClient({ apiBase = APP_CONFIG.apiBase, anonKey = APP_CONFIG.supabaseAnonKey, fetchImpl = globalThis.fetch } = {}) {
  const base = String(apiBase || '').replace(/\/+$/, '');

  function headers(sessionToken = '') {
    const h = { 'Content-Type': 'application/json' };
    if (anonKey) h.apikey = anonKey;
    if (sessionToken) h.Authorization = `Bearer ${sessionToken}`;
    return h;
  }

  function getOrCreateInstallId() {
    const existing = readStorage(KEYS.installId);
    if (existing) return existing;
    const id = globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
          const r = (Math.random() * 16) | 0;
          return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
        });
    writeStorage(KEYS.installId, id);
    return id;
  }

  function getBrowserLabel() {
    const nav = globalThis.navigator;
    const ua = String(nav?.userAgent || '');
    const browser = ua.includes('Edg/') ? 'Edge' : ua.includes('Firefox/') ? 'Firefox' : ua.includes('Chrome/') ? 'Chrome' : ua.includes('Safari/') ? 'Safari' : 'Web';
    const os = ua.includes('Win') ? 'Windows' : ua.includes('Mac') ? 'macOS' : ua.includes('Android') ? 'Android' : ua.includes('iPhone') || ua.includes('iPad') ? 'iOS' : 'Linux';
    return `${browser} / ${os} (Web)`;
  }

  function getSessionToken() {
    return readStorage(KEYS.session) || '';
  }

  function getPendingOtp() {
    const p = readJson(KEYS.pendingOtp);
    if (p && p.email && Number(p.expiresAt) > Date.now()) return p;
    if (p) writeJson(KEYS.pendingOtp, null);
    return null;
  }

  function clearPendingOtp() {
    writeJson(KEYS.pendingOtp, null);
  }

  function getLocalState() {
    return {
      loggedIn: Boolean(getSessionToken()),
      profile: readJson(KEYS.profile),
      pendingOtp: getPendingOtp(),
      leaseConflict: readJson(KEYS.leaseConflict)
    };
  }

  async function requestOtp(email) {
    const clean = String(email || '').trim();
    const res = await fetchImpl(`${base}/auth/request-otp`, {
      method: 'POST',
      headers: headers(''),
      body: JSON.stringify({ email: clean }),
      signal: AbortSignal.timeout(15000)
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      throw Object.assign(new Error(data?.message || data?.code || `OTP алдаа (${res.status})`), { code: data?.code || 'OTP_SEND_FAILED', status: res.status });
    }
    const now = Date.now();
    writeJson(KEYS.pendingOtp, {
      email: clean,
      sentAt: now,
      resendUntil: now + (Number(data.resend_after_seconds) || 60) * 1000,
      expiresAt: now + OTP_TTL_MS
    });
    return data;
  }

  async function verifyOtp(email, code) {
    const install_id = getOrCreateInstallId();
    const res = await fetchImpl(`${base}/auth/verify-otp`, {
      method: 'POST',
      headers: headers(''),
      body: JSON.stringify({
        email: String(email || '').trim(),
        code: String(code || '').trim(),
        install_id,
        browser_label: getBrowserLabel()
      }),
      signal: AbortSignal.timeout(15000)
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      throw Object.assign(new Error(data?.message || data?.code || `Код шалгахад алдаа (${res.status})`), { code: data?.code || 'OTP_VERIFY_FAILED', status: res.status });
    }
    const profile = data.profile || {
      email: data.email,
      license_code: data.license_code,
      switches_left: data.switches_left,
      mode: 'trial'
    };
    writeStorage(KEYS.session, data.session_token);
    writeJson(KEYS.profile, profile);
    writeJson(KEYS.pendingOtp, null);
    writeJson(KEYS.leaseConflict, null);
    return { ok: true, profile, replacedDevice: Boolean(data.replaced_device) };
  }

  async function fetchProfile() {
    const token = getSessionToken();
    if (!token) return { loggedIn: false, profile: null, pendingOtp: getPendingOtp(), leaseConflict: null };
    const install_id = getOrCreateInstallId();
    try {
      const res = await fetchImpl(`${base}/auth/me?install_id=${encodeURIComponent(install_id)}`, {
        method: 'GET',
        headers: { ...headers(token), 'x-install-id': install_id },
        signal: AbortSignal.timeout(12000)
      });
      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        writeStorage(KEYS.session, null);
        writeJson(KEYS.profile, null);
        writeJson(KEYS.leaseConflict, null);
        return { loggedIn: false, profile: null, pendingOtp: getPendingOtp(), leaseConflict: null, code: data?.code || 'SESSION_EXPIRED' };
      }
      if (res.ok && data?.ok) {
        writeJson(KEYS.profile, data);
        return { loggedIn: true, profile: data, pendingOtp: null, leaseConflict: readJson(KEYS.leaseConflict) };
      }
    } catch { /* keep cached profile offline */ }
    return getLocalState();
  }

  async function logout() {
    const token = getSessionToken();
    const install_id = getOrCreateInstallId();
    if (token) {
      try {
        await fetchImpl(`${base}/auth/logout`, {
          method: 'POST',
          headers: headers(token),
          body: JSON.stringify({ install_id }),
          signal: AbortSignal.timeout(8000)
        });
      } catch { /* clear locally anyway */ }
    }
    writeStorage(KEYS.session, null);
    writeJson(KEYS.profile, null);
    writeJson(KEYS.leaseConflict, null);
    return { ok: true };
  }

  async function releaseLease() {
    const token = getSessionToken();
    if (!token) return;
    const install_id = getOrCreateInstallId();
    try {
      await fetchImpl(`${base}/lease/release`, {
        method: 'POST',
        headers: headers(token),
        body: JSON.stringify({ install_id }),
        keepalive: true
      });
    } catch { /* ignore */ }
  }

  async function applyReferral(code) {
    const token = getSessionToken();
    if (!token) throw Object.assign(new Error('Эхлээд имэйлээр нэвтэрнэ үү.'), { code: 'LOGIN_REQUIRED' });
    const install_id = getOrCreateInstallId();
    const res = await fetchImpl(`${base}/auth/referral`, {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify({ install_id, code: String(code || '').trim() }),
      signal: AbortSignal.timeout(12000)
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      throw Object.assign(new Error(data?.message || data?.code || 'Урилгын код идэвхжүүлж чадсангүй.'), { code: data?.code || 'REFERRAL_FAILED' });
    }
    return fetchProfile();
  }

  async function translateChunk({ cues, topic = '', sourceLanguage = 'auto', forceTakeover = false, signal } = {}) {
    const token = getSessionToken();
    if (!token) {
      throw Object.assign(new Error('Эхлээд имэйлээр нэвтэрнэ үү.'), { code: 'LOGIN_REQUIRED', status: 401 });
    }
    const install_id = getOrCreateInstallId();
    const chunkSeconds = cues.reduce((sum, c) => {
      const s = Number(c?.start), e = Number(c?.end);
      return Number.isFinite(s) && Number.isFinite(e) && e > s ? sum + Math.min(e - s, 15) : sum + 3;
    }, 0);

    const timeout = AbortSignal.timeout(25000);
    const mergedSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;
    const res = await fetchImpl(`${base}/translate`, {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify({
        install_id,
        cues,
        sourceLanguage,
        ...(topic ? { context: topic } : {}),
        chunk_seconds: Math.max(1, Math.min(120, Math.round(chunkSeconds || 15))),
        force_takeover: Boolean(forceTakeover)
      }),
      signal: mergedSignal
    });
    const data = await res.json().catch(() => null);

    if (res.status === 401) {
      writeStorage(KEYS.session, null);
      writeJson(KEYS.profile, null);
      writeJson(KEYS.leaseConflict, null);
      throw Object.assign(new Error(data?.error?.message || 'Нэвтрэлтийн хугацаа дууссан байна.'), { code: data?.code || 'SESSION_EXPIRED', status: 401 });
    }
    if (res.status === 409 && data?.code === 'ACTIVE_ON_OTHER_DEVICE') {
      const label = data.active_device_label || 'Өөр төхөөрөмж';
      writeJson(KEYS.leaseConflict, { activeDeviceLabel: label, at: Date.now() });
      throw Object.assign(new Error(`${label} дээр идэвхтэй байна.`), { code: 'ACTIVE_ON_OTHER_DEVICE', status: 409, activeDeviceLabel: label });
    }
    if (!res.ok || !data) {
      throw Object.assign(new Error(data?.error?.message || data?.error || `Cloud API HTTP ${res.status}`), { code: data?.code || data?.error?.code, status: res.status });
    }
    writeJson(KEYS.leaseConflict, null);
    return data;
  }

  return {
    getOrCreateInstallId,
    getBrowserLabel,
    getSessionToken,
    getPendingOtp,
    clearPendingOtp,
    getLocalState,
    requestOtp,
    verifyOtp,
    fetchProfile,
    logout,
    releaseLease,
    applyReferral,
    translateChunk
  };
}
