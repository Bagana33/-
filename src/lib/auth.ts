// Mobile Auth, OTP Session, Lease Lock & Referral Client.
// Stores session_token and install_id in expo-secure-store; non-sensitive profile/cache in AsyncStorage.

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { APP_CONFIG } from './config';

const SECURE_KEYS = {
  session: 'mcc_mob_session_token',
  installId: 'mcc_mob_install_id',
};
const STORAGE_KEYS = {
  profile: 'mcc_mob_profile',
  pendingOtp: 'mcc_mob_pending_otp',
  leaseConflict: 'mcc_mob_lease_conflict',
};
const OTP_TTL_MS = 10 * 60 * 1000;

export interface UserProfile {
  ok?: boolean;
  email?: string;
  license_code?: string;
  mode?: 'trial' | 'paid' | string;
  paid_until?: string;
  trial_seconds_limit?: number;
  trial_seconds_used?: number;
  quota_seconds_month?: number;
  seconds_used_month?: number;
  switches_left?: number;
  referred_by?: string;
  referral_rewarded?: boolean;
  referral_count?: number;
  referral_bonus_days?: number;
}

export interface PendingOtp {
  email: string;
  sentAt: number;
  resendUntil: number;
  expiresAt: number;
}

export interface LeaseConflict {
  activeDeviceLabel: string;
  at: number;
}

export interface AuthState {
  loggedIn: boolean;
  profile: UserProfile | null;
  pendingOtp: PendingOtp | null;
  leaseConflict: LeaseConflict | null;
  code?: string;
}

export class ApiError extends Error {
  code: string;
  status: number;
  activeDeviceLabel?: string;

  constructor(message: string, code = 'API_ERROR', status = 0, activeDeviceLabel?: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.activeDeviceLabel = activeDeviceLabel;
  }
}

async function getSecure(key: string): Promise<string> {
  try {
    if (Platform.OS === 'web') return (await AsyncStorage.getItem(key)) || '';
    return (await SecureStore.getItemAsync(key)) || '';
  } catch {
    return '';
  }
}

async function setSecure(key: string, value: string | null): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (!value) await AsyncStorage.removeItem(key);
      else await AsyncStorage.setItem(key, value);
      return;
    }
    if (!value) await SecureStore.deleteItemAsync(key);
    else await SecureStore.setItemAsync(key, value);
  } catch {
    // ignore
  }
}

async function getJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

async function setJson(key: string, value: unknown): Promise<void> {
  try {
    if (value == null) await AsyncStorage.removeItem(key);
    else await AsyncStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore
  }
}

const base = APP_CONFIG.apiBase.replace(/\/+$/, '');

function headers(sessionToken = ''): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: APP_CONFIG.supabaseAnonKey,
  };
  if (sessionToken) h.Authorization = `Bearer ${sessionToken}`;
  return h;
}

export async function getOrCreateInstallId(): Promise<string> {
  const existing = await getSecure(SECURE_KEYS.installId);
  if (existing) return existing;
  const id = Crypto.randomUUID();
  await setSecure(SECURE_KEYS.installId, id);
  return id;
}

export function getDeviceLabel(): string {
  const os = Platform.OS === 'ios' ? 'iPhone' : Platform.OS === 'android' ? 'Android' : 'Web';
  const model = Device.modelName ? ` ${Device.modelName}` : '';
  return `Mongol CC / ${os}${model}`;
}

export async function getSessionToken(): Promise<string> {
  return getSecure(SECURE_KEYS.session);
}

export async function getPendingOtp(): Promise<PendingOtp | null> {
  const p = await getJson<PendingOtp>(STORAGE_KEYS.pendingOtp);
  if (p && p.email && Number(p.expiresAt) > Date.now()) return p;
  if (p) await setJson(STORAGE_KEYS.pendingOtp, null);
  return null;
}

export async function clearPendingOtp(): Promise<void> {
  await setJson(STORAGE_KEYS.pendingOtp, null);
}

export async function getLocalAuthState(): Promise<AuthState> {
  const [token, profile, pendingOtp, leaseConflict] = await Promise.all([
    getSessionToken(),
    getJson<UserProfile>(STORAGE_KEYS.profile),
    getPendingOtp(),
    getJson<LeaseConflict>(STORAGE_KEYS.leaseConflict),
  ]);
  return {
    loggedIn: Boolean(token),
    profile,
    pendingOtp,
    leaseConflict,
  };
}

export async function requestOtp(email: string): Promise<{ ok: boolean; resend_after_seconds?: number }> {
  const clean = email.trim();
  const res = await fetch(`${base}/auth/request-otp`, {
    method: 'POST',
    headers: headers(''),
    body: JSON.stringify({ email: clean }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    throw new ApiError(data?.message || data?.code || `OTP алдаа (${res.status})`, data?.code || 'OTP_SEND_FAILED', res.status);
  }
  const now = Date.now();
  await setJson(STORAGE_KEYS.pendingOtp, {
    email: clean,
    sentAt: now,
    resendUntil: now + (Number(data.resend_after_seconds) || 60) * 1000,
    expiresAt: now + OTP_TTL_MS,
  });
  return data;
}

export async function verifyOtp(email: string, code: string): Promise<AuthState> {
  const install_id = await getOrCreateInstallId();
  const res = await fetch(`${base}/auth/verify-otp`, {
    method: 'POST',
    headers: headers(''),
    body: JSON.stringify({
      email: email.trim(),
      code: code.trim(),
      install_id,
      browser_label: getDeviceLabel(),
    }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    throw new ApiError(data?.message || data?.code || `Код шалгахад алдаа (${res.status})`, data?.code || 'OTP_VERIFY_FAILED', res.status);
  }
  const profile: UserProfile = data.profile || {
    email: data.email,
    license_code: data.license_code,
    switches_left: data.switches_left,
    mode: 'trial',
  };
  await setSecure(SECURE_KEYS.session, data.session_token);
  await setJson(STORAGE_KEYS.profile, profile);
  await setJson(STORAGE_KEYS.pendingOtp, null);
  await setJson(STORAGE_KEYS.leaseConflict, null);
  return fetchProfile();
}

export async function fetchProfile(): Promise<AuthState> {
  const token = await getSessionToken();
  if (!token) {
    return { loggedIn: false, profile: null, pendingOtp: await getPendingOtp(), leaseConflict: null };
  }
  const install_id = await getOrCreateInstallId();
  try {
    const res = await fetch(`${base}/auth/me?install_id=${encodeURIComponent(install_id)}`, {
      method: 'GET',
      headers: { ...headers(token), 'x-install-id': install_id },
    });
    const data = await res.json().catch(() => null);
    if (res.status === 401) {
      await setSecure(SECURE_KEYS.session, null);
      await setJson(STORAGE_KEYS.profile, null);
      await setJson(STORAGE_KEYS.leaseConflict, null);
      return { loggedIn: false, profile: null, pendingOtp: await getPendingOtp(), leaseConflict: null, code: data?.code || 'SESSION_EXPIRED' };
    }
    if (res.ok && data?.ok) {
      await setJson(STORAGE_KEYS.profile, data);
      return { loggedIn: true, profile: data, pendingOtp: null, leaseConflict: await getJson<LeaseConflict>(STORAGE_KEYS.leaseConflict) };
    }
  } catch {
    // offline cache fallback
  }
  return getLocalAuthState();
}

export async function logout(): Promise<AuthState> {
  const token = await getSessionToken();
  const install_id = await getOrCreateInstallId();
  if (token) {
    try {
      await fetch(`${base}/auth/logout`, {
        method: 'POST',
        headers: headers(token),
        body: JSON.stringify({ install_id }),
      });
    } catch {
      // clear locally anyway
    }
  }
  await setSecure(SECURE_KEYS.session, null);
  await setJson(STORAGE_KEYS.profile, null);
  await setJson(STORAGE_KEYS.leaseConflict, null);
  return { loggedIn: false, profile: null, pendingOtp: null, leaseConflict: null };
}

export async function releaseLease(): Promise<void> {
  const token = await getSessionToken();
  if (!token) return;
  const install_id = await getOrCreateInstallId();
  try {
    await fetch(`${base}/lease/release`, {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify({ install_id }),
    });
  } catch {
    // ignore
  }
}

export async function applyReferral(code: string): Promise<AuthState> {
  const token = await getSessionToken();
  if (!token) throw new ApiError('Эхлээд имэйлээр нэвтэрнэ үү.', 'LOGIN_REQUIRED', 401);
  const install_id = await getOrCreateInstallId();
  const res = await fetch(`${base}/auth/referral`, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify({ install_id, code: code.trim() }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    throw new ApiError(data?.message || data?.code || 'Урилгын код идэвхжүүлж чадсангүй.', data?.code || 'REFERRAL_FAILED', res.status);
  }
  return fetchProfile();
}

export interface TranslateChunkCue {
  id: string;
  text: string;
  start: number;
  end: number;
  before?: string;
  after?: string;
}

export async function translateChunk({
  cues,
  topic = '',
  sourceLanguage = 'auto',
  forceTakeover = false,
  signal,
}: {
  cues: TranslateChunkCue[];
  topic?: string;
  sourceLanguage?: string;
  forceTakeover?: boolean;
  signal?: AbortSignal;
}): Promise<{ translations?: Array<{ id?: string; text?: string }> }> {
  const token = await getSessionToken();
  if (!token) {
    throw new ApiError('Эхлээд имэйлээр нэвтэрнэ үү.', 'LOGIN_REQUIRED', 401);
  }
  const install_id = await getOrCreateInstallId();
  const chunkSeconds = cues.reduce((sum, c) => {
    const dur = c.end > c.start ? Math.min(c.end - c.start, 15) : 3;
    return sum + dur;
  }, 0);

  const res = await fetch(`${base}/translate`, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify({
      install_id,
      cues,
      sourceLanguage,
      ...(topic ? { context: topic } : {}),
      chunk_seconds: Math.max(1, Math.min(120, Math.round(chunkSeconds || 15))),
      force_takeover: Boolean(forceTakeover),
    }),
    signal,
  });

  const data = await res.json().catch(() => null);
  if (res.status === 401) {
    await setSecure(SECURE_KEYS.session, null);
    await setJson(STORAGE_KEYS.profile, null);
    await setJson(STORAGE_KEYS.leaseConflict, null);
    throw new ApiError(data?.error?.message || 'Нэвтрэлтийн хугацаа дууссан байна.', data?.code || 'SESSION_EXPIRED', 401);
  }
  if (res.status === 409 && data?.code === 'ACTIVE_ON_OTHER_DEVICE') {
    const label = data.active_device_label || 'Өөр төхөөрөмж';
    await setJson(STORAGE_KEYS.leaseConflict, { activeDeviceLabel: label, at: Date.now() });
    throw new ApiError(`${label} дээр идэвхтэй байна.`, 'ACTIVE_ON_OTHER_DEVICE', 409, label);
  }
  if (!res.ok || !data) {
    throw new ApiError(
      data?.error?.message || data?.error || `Cloud API HTTP ${res.status}`,
      data?.code || data?.error?.code || 'TRANSLATE_ERROR',
      res.status
    );
  }
  await setJson(STORAGE_KEYS.leaseConflict, null);
  return data;
}
