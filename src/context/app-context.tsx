import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

import {
  applyReferral as apiApplyReferral,
  AuthState,
  clearPendingOtp as apiClearPendingOtp,
  fetchProfile,
  getLocalAuthState,
  logout as apiLogout,
  requestOtp as apiRequestOtp,
  verifyOtp as apiVerifyOtp,
} from '@/lib/auth';
import { DEFAULT_PREFS, SubtitlePrefs } from '@/lib/config';

const PREFS_KEY = 'mcc_mob_prefs_v1';

interface AppContextValue {
  authState: AuthState;
  prefs: SubtitlePrefs;
  loadingAuth: boolean;
  refreshAuth: () => Promise<AuthState>;
  requestOtp: (email: string) => Promise<{ ok: boolean; resend_after_seconds?: number }>;
  verifyOtp: (email: string, code: string) => Promise<AuthState>;
  clearPendingOtp: () => Promise<void>;
  logout: () => Promise<void>;
  applyReferral: (code: string) => Promise<AuthState>;
  setLeaseConflict: (label: string | null) => void;
  updatePrefs: (patch: Partial<SubtitlePrefs>) => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [authState, setAuthState] = useState<AuthState>({
    loggedIn: false,
    profile: null,
    pendingOtp: null,
    leaseConflict: null,
  });
  const [prefs, setPrefs] = useState<SubtitlePrefs>(DEFAULT_PREFS);
  const [loadingAuth, setLoadingAuth] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const [localAuth, rawPrefs] = await Promise.all([
          getLocalAuthState(),
          AsyncStorage.getItem(PREFS_KEY),
        ]);
        setAuthState(localAuth);
        if (rawPrefs) {
          setPrefs({ ...DEFAULT_PREFS, ...JSON.parse(rawPrefs) });
        }
        const fresh = await fetchProfile();
        setAuthState(fresh);
      } finally {
        setLoadingAuth(false);
      }
    })();
  }, []);

  const refreshAuth = useCallback(async () => {
    const fresh = await fetchProfile();
    setAuthState(fresh);
    return fresh;
  }, []);

  const requestOtp = useCallback(async (email: string) => {
    const res = await apiRequestOtp(email);
    const local = await getLocalAuthState();
    setAuthState(local);
    return res;
  }, []);

  const verifyOtp = useCallback(async (email: string, code: string) => {
    const next = await apiVerifyOtp(email, code);
    setAuthState(next);
    return next;
  }, []);

  const clearPendingOtp = useCallback(async () => {
    await apiClearPendingOtp();
    setAuthState(prev => ({ ...prev, pendingOtp: null }));
  }, []);

  const logout = useCallback(async () => {
    const next = await apiLogout();
    setAuthState(next);
  }, []);

  const applyReferral = useCallback(async (code: string) => {
    const next = await apiApplyReferral(code);
    setAuthState(next);
    return next;
  }, []);

  const setLeaseConflict = useCallback((label: string | null) => {
    setAuthState(prev => ({
      ...prev,
      leaseConflict: label ? { activeDeviceLabel: label, at: Date.now() } : null,
    }));
  }, []);

  const updatePrefs = useCallback(async (patch: Partial<SubtitlePrefs>) => {
    setPrefs(prev => {
      const next = { ...prev, ...patch };
      AsyncStorage.setItem(PREFS_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  return (
    <AppContext.Provider
      value={{
        authState,
        prefs,
        loadingAuth,
        refreshAuth,
        requestOtp,
        verifyOtp,
        clearPendingOtp,
        logout,
        applyReferral,
        setLeaseConflict,
        updatePrefs,
      }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
