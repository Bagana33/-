// Tab 1: Realtime Web Video Browser (YouTube, TED, Coursera, Vimeo, any HTML5 video site).
// Preserves the Chrome extension's signature feature: automatic realtime Mongolian subtitles
// on ALL videos directly on Android & iPhone (using the phone's own IP!).

import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import WebView, { type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview';

import { AppIcon } from '@/components/app-icon';
import { LeaseBanner } from '@/components/lease-banner';
import { MCC_THEME } from '@/constants/mcc-theme';
import { useApp } from '@/context/app-context';
import { releaseLease } from '@/lib/auth';
import { activeAt, Cue, extractYouTubeId, normalizeCues, parseSubtitles } from '@/lib/captions';
import { APP_CONFIG } from '@/lib/config';
import { RealtimeTranslator } from '@/lib/translator';
import { buildRenderSubScript, WEBVIEW_BRIDGE_JS } from '@/lib/webview-bridge';
import { fetchYouTubeCaptionsOnDevice } from '@/lib/youtube-captions';

interface AvailableTrack {
  id: string;
  name: string;
  language: string;
  auto?: boolean;
  sourceKind: 'youtube' | 'network' | 'xhr' | 'hls' | 'track' | 'html5' | 'paste';
  cues?: Cue[];
  ytVideoId?: string;
}

const SOURCE_LABELS: Record<AvailableTrack['sourceKind'], string> = {
  youtube: 'YouTube',
  hls: 'HLS',
  track: 'Track',
  html5: 'HTML5',
  network: 'Web',
  xhr: 'XHR',
  paste: 'Наасан',
};

function rankTrack(t: { language: string; auto?: boolean }): number {
  const isMn = /^mn(?:[-_]|$)/i.test(t.language || '');
  const isEn = /^en(?:[-_]|$)/i.test(t.language || '');
  if (!t.auto) {
    if (isMn) return 0;
    if (isEn) return 1;
    return 2;
  }
  return isEn ? 3 : 4;
}

function normalizeUrlInput(raw: string): string {
  const s = raw.trim();
  if (!s) return 'https://m.youtube.com';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.includes('.') && !s.includes(' ')) return `https://${s}`;
  return `https://m.youtube.com/results?search_query=${encodeURIComponent(s)}`;
}

export default function BrowserScreen() {
  const { authState, prefs, loadingAuth, updatePrefs, refreshAuth, setLeaseConflict } = useApp();
  const webRef = useRef<WebView<{}>>(null);

  const [urlInput, setUrlInput] = useState('https://m.youtube.com');
  const [currentUrl, setCurrentUrl] = useState('https://m.youtube.com');
  const [pageTitle, setPageTitle] = useState('');
  const [canGoBack, setCanGoBack] = useState(false);

  const [statusText, setStatusText] = useState('Видео нээхэд автоматаар орчуулна');
  const [loadingTrack, setLoadingTrack] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [translatedCount, setTranslatedCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);

  const [availableTracks, setAvailableTracks] = useState<AvailableTrack[]>([]);
  const [activeTrackId, setActiveTrackId] = useState('');
  const [showTracksModal, setShowTracksModal] = useState(false);
  const [showMenuModal, setShowMenuModal] = useState(false);
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteMsg, setPasteMsg] = useState('');

  // High-frequency refs so WebView time ticks never re-render the whole screen unnecessarily
  const cuesRef = useRef<Cue[]>([]);
  const translationsRef = useRef<Map<string, string>>(new Map());
  const tracksMapRef = useRef<Map<string, AvailableTrack>>(new Map());
  const activeTrackIdRef = useRef('');
  const userSelectedTrackRef = useRef(false);
  const currentTimeRef = useRef(0);
  const activeYtIdRef = useRef('');
  const activePageUrlRef = useRef('');
  const activeSourceLabelRef = useRef('');
  const topicRef = useRef('');
  const liveModeRef = useRef(false);
  const lastLiveKeyRef = useRef('');
  const liveReqSeqRef = useRef(0);
  const liveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSeekTimeRef = useRef(0);
  const activeVideoDurationRef = useRef(0);
  const lastRenderedKeyRef = useRef('');
  const translatorRef = useRef<RealtimeTranslator | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const authLoggedInRef = useRef(authState.loggedIn);
  authLoggedInRef.current = authState.loggedIn;

  const pushOverlay = useCallback((mn: string, orig: string) => {
    const p = prefsRef.current;
    const key = `${mn}|${orig}|${p.enabled}|${p.bilingual}|${p.fontSize}|${p.bottomOffset}`;
    if (key === lastRenderedKeyRef.current) return;
    lastRenderedKeyRef.current = key;
    const script = buildRenderSubScript(mn, orig, {
      enabled: p.enabled,
      bilingual: p.bilingual,
      fontSize: p.fontSize,
      bottomOffset: p.bottomOffset,
    });
    webRef.current?.injectJavaScript(script);
  }, []);

  const renderForTime = useCallback(
    (time: number) => {
      const cues = cuesRef.current;
      if (!cues.length) return;
      const adjusted = time - (Number(prefsRef.current.syncOffset) || 0);
      const active = activeAt(cues, adjusted);
      if (!active.length) {
        pushOverlay('', '');
        return;
      }
      // Show only the latest active cue if two rolling cues still briefly touch
      const current = active[active.length - 1];
      const mn = translationsRef.current.get(current.id) || '';
      pushOverlay(mn, current.text);
    },
    [pushOverlay]
  );

  // Refresh overlay immediately when user changes subtitle settings
  useEffect(() => {
    lastRenderedKeyRef.current = '';
    if (cuesRef.current.length) renderForTime(currentTimeRef.current);
  }, [prefs.enabled, prefs.bilingual, prefs.fontSize, prefs.bottomOffset, prefs.syncOffset, renderForTime]);

  const handleFatalError = useCallback(
    (err: { code?: string; message?: string; activeDeviceLabel?: string }) => {
      setTranslating(false);
      const code = err?.code;
      if (code === 'LOGIN_REQUIRED' || code === 'SESSION_EXPIRED' || code === 'SESSION_REVOKED') {
        refreshAuth().catch(() => {});
        setStatusText('Имэйлээр нэвтэрч орчуулна уу');
        return;
      }
      if (code === 'ACTIVE_ON_OTHER_DEVICE') {
        setLeaseConflict(err.activeDeviceLabel || 'Өөр төхөөрөмж');
        setStatusText('Өөр төхөөрөмж дээр идэвхтэй');
        return;
      }
      if (
        code === 'TRIAL_EXPIRED' ||
        code === 'PLAN_EXPIRED' ||
        code === 'TRIAL_QUOTA_REACHED' ||
        code === 'MONTHLY_QUOTA_REACHED'
      ) {
        setStatusText(err.message || 'Багцаа сунгана уу');
        return;
      }
      setStatusText(err.message || 'Орчуулгын алдаа гарлаа');
    },
    [refreshAuth, setLeaseConflict]
  );

  useEffect(() => {
    translatorRef.current = new RealtimeTranslator({
      batchSize: 4,
      onUpdate: ({ done, translated, total }) => {
        setTranslatedCount(translated);
        setTotalCount(total);
        renderForTime(currentTimeRef.current);
        if (done) {
          setTranslating(false);
          setStatusText(`Бэлэн · ${translated}/${total} мөр`);
          refreshAuth().catch(() => {});
        } else {
          setStatusText(`Шууд орчуулж байна… ${translated}/${total}`);
        }
      },
      onFatalError: handleFatalError,
    });
    return () => {
      if (liveDebounceRef.current) clearTimeout(liveDebounceRef.current);
      translatorRef.current?.stop();
    };
  }, [handleFatalError, refreshAuth, renderForTime]);

  const startTranslation = useCallback(
    (forceTakeover = false) => {
      if (!cuesRef.current.length) return;
      if (!authLoggedInRef.current) {
        setStatusText('Орчуулахын тулд Бүртгэл хэсэгт нэвтэрнэ үү');
        return;
      }
      setLeaseConflict(null);
      setTranslating(true);
      setStatusText('Шууд орчуулж байна…');
      translatorRef.current?.translateAll({
        cues: cuesRef.current,
        translations: translationsRef.current,
        topic: topicRef.current,
        startTime: currentTimeRef.current,
        forceTakeover,
      });
    },
    [setLeaseConflict]
  );

  // Auto-start translation once auth finishes restoring if cues loaded first
  useEffect(() => {
    if (
      !loadingAuth &&
      authState.loggedIn &&
      prefs.autoTranslate &&
      cuesRef.current.length > 0 &&
      !translatorRef.current?.isRunning() &&
      cuesRef.current.some(c => !translationsRef.current.has(c.id))
    ) {
      startTranslation(false);
    }
  }, [authState.loggedIn, loadingAuth, prefs.autoTranslate, startTranslation]);

  const applyCueList = useCallback(
    (parsed: Cue[], label: string, title?: string) => {
      if (!parsed.length) return false;
      if (liveDebounceRef.current) {
        clearTimeout(liveDebounceRef.current);
        liveDebounceRef.current = null;
      }
      liveReqSeqRef.current++;
      translatorRef.current?.stop();
      cuesRef.current = parsed;
      translationsRef.current.clear();
      liveModeRef.current = false;
      activeSourceLabelRef.current = label;
      if (title) topicRef.current = title.slice(0, 80);
      setTotalCount(parsed.length);
      setTranslatedCount(0);
      setStatusText(`${label} · ${parsed.length} мөр`);
      renderForTime(currentTimeRef.current);

      if (prefsRef.current.autoTranslate && authLoggedInRef.current) {
        startTranslation(false);
      } else if (!loadingAuth && !authLoggedInRef.current) {
        setStatusText(`${label} (${parsed.length} мөр) — нэвтэрч орчуулна уу`);
      }
      return true;
    },
    [loadingAuth, renderForTime, startTranslation]
  );

  const loadParsedCues = useCallback(
    (raw: string, label: string, title?: string) => {
      return applyCueList(parseSubtitles(raw), label, title);
    },
    [applyCueList]
  );

  const syncTrackListState = useCallback(() => {
    const sorted = Array.from(tracksMapRef.current.values()).sort(
      (a, b) => rankTrack(a) - rankTrack(b) || (b.cues?.length || 0) - (a.cues?.length || 0)
    );
    setAvailableTracks(sorted);
  }, []);

  const clearAllTracks = useCallback(() => {
    tracksMapRef.current.clear();
    activeTrackIdRef.current = '';
    userSelectedTrackRef.current = false;
    setActiveTrackId('');
    setAvailableTracks([]);
  }, []);

  const loadYouTubeTrack = useCallback(
    async (videoId: string, preferredLang = '', isManualChoice = false) => {
      setLoadingTrack(true);
      setStatusText('YouTube хадмал татаж байна…');
      const result = await fetchYouTubeCaptionsOnDevice(videoId, preferredLang);
      setLoadingTrack(false);
      if (activeYtIdRef.current !== videoId) return;

      if (!result.ok || !result.raw) {
        liveModeRef.current = true;
        setStatusText('Шууд DOM хадмал сонсож байна (CC асаана уу)');
        return;
      }

      if (result.title) setPageTitle(result.title);
      const parsed = parseSubtitles(result.raw);
      if (!parsed.length) {
        liveModeRef.current = true;
        setStatusText('Шууд DOM хадмал сонсож байна');
        return;
      }

      const chosenId = `yt:${videoId}:${result.languageCode}:${result.kind || 'std'}`;
      for (const t of result.tracks) {
        const tid = `yt:${videoId}:${t.languageCode}:${t.kind || 'std'}`;
        tracksMapRef.current.set(tid, {
          id: tid,
          name: t.name || t.languageCode,
          language: t.languageCode,
          auto: t.kind === 'asr',
          sourceKind: 'youtube',
          ytVideoId: videoId,
          ...(tid === chosenId ? { cues: parsed } : { cues: tracksMapRef.current.get(tid)?.cues }),
        });
      }
      if (isManualChoice) userSelectedTrackRef.current = true;
      activeTrackIdRef.current = chosenId;
      setActiveTrackId(chosenId);
      syncTrackListState();
      applyCueList(parsed, result.trackName || result.languageCode || 'YouTube', result.title);
    },
    [applyCueList, syncTrackListState]
  );

  const registerExternalTrack = useCallback(
    (track: AvailableTrack, title?: string) => {
      const existing = tracksMapRef.current.get(track.id);
      if (existing && (existing.cues?.length || 0) >= (track.cues?.length || 0)) return;
      tracksMapRef.current.set(track.id, track);
      syncTrackListState();

      if (!track.cues?.length) return;
      const curId = activeTrackIdRef.current;
      const curTrack = curId ? tracksMapRef.current.get(curId) : undefined;
      const shouldAutoSelect =
        !curTrack ||
        !curTrack.cues?.length ||
        (!userSelectedTrackRef.current && rankTrack(track) < rankTrack(curTrack));

      if (shouldAutoSelect) {
        activeTrackIdRef.current = track.id;
        setActiveTrackId(track.id);
        applyCueList(track.cues, track.name, title);
      }
    },
    [applyCueList, syncTrackListState]
  );

  const selectTrack = useCallback(
    (track: AvailableTrack) => {
      userSelectedTrackRef.current = true;
      setShowTracksModal(false);
      if (track.sourceKind === 'youtube' && track.ytVideoId && !track.cues?.length) {
        loadYouTubeTrack(track.ytVideoId, track.language, true);
        return;
      }
      if (!track.cues?.length) return;
      activeTrackIdRef.current = track.id;
      setActiveTrackId(track.id);
      applyCueList(track.cues, track.name, pageTitle);
    },
    [applyCueList, loadYouTubeTrack, pageTitle]
  );

  const handleWebMessage = useCallback(
    async (event: WebViewMessageEvent) => {
      let msg: {
        type?: string;
        url?: string;
        title?: string;
        currentTime?: number;
        paused?: boolean;
        src?: string;
        trackId?: string;
        lang?: string;
        auto?: boolean;
        label?: string;
        raw?: string;
        cues?: Array<{ start: number; end: number; text: string }>;
        sourceKind?: string;
        text?: string;
      };
      try {
        msg = JSON.parse(event.nativeEvent.data);
      } catch {
        return;
      }

      if (msg.type === 'URL' && msg.url) {
        const prevUrl = activePageUrlRef.current;
        activePageUrlRef.current = msg.url;
        setUrlInput(msg.url);
        if (msg.title) setPageTitle(msg.title);

        const ytId = extractYouTubeId(msg.url);
        if (ytId && ytId !== activeYtIdRef.current) {
          activeYtIdRef.current = ytId;
          activeVideoDurationRef.current = 0;
          clearAllTracks();
          cuesRef.current = [];
          translationsRef.current.clear();
          pushOverlay('', '');
          setTotalCount(0);
          setTranslatedCount(0);
          loadYouTubeTrack(ytId);
        } else if (!ytId && prevUrl !== msg.url) {
          // Reset cleanly when navigating to a new non-YouTube video page
          activeYtIdRef.current = '';
          activeVideoDurationRef.current = 0;
          activeSourceLabelRef.current = '';
          lastLiveKeyRef.current = '';
          topicRef.current = (msg.title || '').slice(0, 80);
          clearAllTracks();
          cuesRef.current = [];
          translationsRef.current.clear();
          pushOverlay('', '');
          setTotalCount(0);
          setTranslatedCount(0);
          translatorRef.current?.stop();
          setTranslating(false);
          setStatusText('Хадмал автоматаар хайж байна (CC/HLS/DOM)');
        }
        return;
      }

      if (msg.type === 'TIME') {
        const nextTime = Number(msg.currentTime) || 0;
        const nextDur = Number((msg as { duration?: number }).duration) || 0;
        // Ignore tiny background/ad videos when a full movie/video is playing
        if (activeVideoDurationRef.current > 60 && nextDur > 0 && nextDur < 20) {
          return;
        }
        if (nextDur > activeVideoDurationRef.current) activeVideoDurationRef.current = nextDur;
        const prevTime = lastSeekTimeRef.current;
        currentTimeRef.current = nextTime;
        lastSeekTimeRef.current = nextTime;
        if (msg.title && !topicRef.current) topicRef.current = msg.title.slice(0, 80);
        if (cuesRef.current.length) {
          renderForTime(nextTime);
          // Re-prioritize translation immediately when user seeks far forward/backward
          if (Math.abs(nextTime - prevTime) > 6 && authLoggedInRef.current && prefsRef.current.autoTranslate) {
            const atNow = activeAt(cuesRef.current, nextTime - (Number(prefsRef.current.syncOffset) || 0));
            const needsNow = atNow.some(c => !translationsRef.current.has(c.id))
              || cuesRef.current.some(c => c.start >= nextTime && c.start < nextTime + 12 && !translationsRef.current.has(c.id));
            if (needsNow) {
              startTranslation(false);
            }
          }
        }
        return;
      }

      if (msg.type === 'PLAYSTATE') {
        if (msg.paused) releaseLease().catch(() => {});
        return;
      }

      if (msg.type === 'TRACK_DATA' && msg.raw) {
        const parsed = parseSubtitles(msg.raw);
        if (parsed.length) {
          const kind = (['hls', 'track', 'xhr', 'network'].includes(msg.sourceKind || '')
            ? msg.sourceKind
            : 'network') as AvailableTrack['sourceKind'];
          const tid = `${kind}:${msg.src || msg.label || parsed.length}`;
          registerExternalTrack(
            {
              id: tid,
              name: msg.label || 'Web CC',
              language: msg.lang || 'auto',
              auto: Boolean(msg.auto),
              sourceKind: kind,
              cues: parsed,
            },
            msg.title
          );
        }
        return;
      }

      if (msg.type === 'TRACK_CUES' && Array.isArray(msg.cues) && msg.cues.length) {
        const normalized = normalizeCues(msg.cues);
        if (normalized.length) {
          const tid = `html5:${msg.trackId || msg.label || msg.lang || normalized.length}`;
          registerExternalTrack(
            {
              id: tid,
              name: msg.label || 'HTML5 CC',
              language: msg.lang || 'auto',
              sourceKind: 'html5',
              cues: normalized,
            },
            msg.title
          );
        }
        return;
      }

      // Realtime fallback: debounced + sequence-guarded DOM caption translation
      if (msg.type === 'DOM_CAPTION' && msg.text && !cuesRef.current.length && prefsRef.current.enabled) {
        const clean = msg.text.replace(/\s+/g, ' ').trim();
        if (!clean || clean === lastLiveKeyRef.current) return;
        lastLiveKeyRef.current = clean;
        if (!authLoggedInRef.current) {
          pushOverlay('', clean);
          return;
        }
        if (liveDebounceRef.current) clearTimeout(liveDebounceRef.current);
        const seq = ++liveReqSeqRef.current;
        liveDebounceRef.current = setTimeout(async () => {
          if (seq !== liveReqSeqRef.current || cuesRef.current.length) return;
          try {
            const mn = await translatorRef.current?.translateLiveText(clean, msg.title || topicRef.current);
            if (seq === liveReqSeqRef.current && !cuesRef.current.length && mn) {
              pushOverlay(mn, clean);
              setStatusText('Шууд (realtime) орчуулж байна');
            }
          } catch (err) {
            if (seq === liveReqSeqRef.current) {
              handleFatalError(err as { code?: string; message?: string; activeDeviceLabel?: string });
            }
          }
        }, 320);
      }
    },
    [clearAllTracks, handleFatalError, loadYouTubeTrack, pushOverlay, registerExternalTrack, renderForTime, startTranslation]
  );

  const navigateTo = useCallback((raw: string) => {
    const next = normalizeUrlInput(raw);
    setUrlInput(next);
    setCurrentUrl(next);
  }, []);

  const handleApplyPaste = () => {
    const parsed = parseSubtitles(pasteText);
    if (!parsed.length) {
      setPasteMsg('SRT, VTT, JSON3 эсвэл YouTube transcript (0:00 + текст) оруулна уу.');
      return;
    }
    const tid = `paste:${Date.now()}`;
    const pastedTrack: AvailableTrack = {
      id: tid,
      name: `Наасан хадмал (${parsed.length})`,
      language: 'auto',
      sourceKind: 'paste',
      cues: parsed,
    };
    tracksMapRef.current.set(tid, pastedTrack);
    userSelectedTrackRef.current = true;
    activeTrackIdRef.current = tid;
    setActiveTrackId(tid);
    syncTrackListState();
    applyCueList(parsed, pastedTrack.name, pageTitle);
    setPasteText('');
    setPasteMsg('');
    setShowPasteModal(false);
  };

  const activeTrack = availableTracks.find(t => t.id === activeTrackId) || null;

  if (Platform.OS === 'web') {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.webNotice}>
          <Text style={styles.webNoticeTitle}>Mongol CC Mobile</Text>
          <Text style={styles.webNoticeText}>
            Энэ realtime хөтөч нь Android болон iPhone дээрх Expo Go / апп дээр ажиллана.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['top']} style={styles.container}>
      {/* Minimalist browser address bar with Account button right beside search */}
      <View style={styles.topBar}>
        <Pressable
          disabled={!canGoBack}
          onPress={() => webRef.current?.goBack()}
          style={[styles.iconBtn, !canGoBack && styles.iconBtnDisabled]}>
          <AppIcon sf="chevron.left" md="chevron-left" size={20} color="#e6edf3" />
        </Pressable>

        <TextInput
          value={urlInput}
          onChangeText={setUrlInput}
          onSubmitEditing={() => navigateTo(urlInput)}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="go"
          placeholder="Хайх эсвэл холбоос…"
          placeholderTextColor="#768390"
          style={styles.urlInput}
          selectTextOnFocus
        />

        <Pressable onPress={() => webRef.current?.reload()} style={styles.iconBtn}>
          <AppIcon sf="arrow.clockwise" md="refresh" size={18} color="#c9d1d9" />
        </Pressable>

        <Pressable onPress={() => router.push('/account')} style={styles.iconBtn}>
          <AppIcon
            sf="person.crop.circle"
            md="account-circle"
            size={21}
            color={authState.loggedIn ? '#e6edf3' : '#9aa6b2'}
          />
        </Pressable>
      </View>

      {authState.leaseConflict ? (
        <LeaseBanner
          deviceLabel={authState.leaseConflict.activeDeviceLabel}
          onTakeover={() => startTranslation(true)}
        />
      ) : null}

      {/* Full-screen WebView */}
      <View style={styles.webWrap}>
        <WebView<{}>
          ref={webRef}
          source={{ uri: currentUrl }}
          style={styles.web}
          allowsFullscreenVideo
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          javaScriptEnabled
          domStorageEnabled
          sharedCookiesEnabled
          injectedJavaScript={WEBVIEW_BRIDGE_JS}
          injectedJavaScriptForMainFrameOnly={false}
          injectedJavaScriptBeforeContentLoaded={WEBVIEW_BRIDGE_JS}
          injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false}
          onMessage={handleWebMessage}
          onNavigationStateChange={(nav: WebViewNavigation) => {
            setCanGoBack(nav.canGoBack);
          }}
        />

        {/* Single floating CC button */}
        <Pressable
          onPress={() => {
            Haptics.selectionAsync().catch(() => {});
            setShowMenuModal(true);
          }}
          style={styles.fabBtn}>
          {loadingTrack || translating ? (
            <ActivityIndicator size="small" color="#ffffff" />
          ) : (
            <Text style={[styles.fabText, !prefs.enabled && { opacity: 0.45 }]}>CC</Text>
          )}
        </Pressable>
      </View>

      {/* Compact CC Control Sheet (opened by the single CC button) */}
      <Modal visible={showMenuModal} transparent animationType="fade" onRequestClose={() => setShowMenuModal(false)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setShowMenuModal(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.menuHead}>
              <Text style={styles.menuStatus} numberOfLines={1}>
                {statusText}
              </Text>
              {totalCount > 0 ? (
                <Text style={styles.menuCount}>
                  {translatedCount}/{totalCount}
                </Text>
              ) : null}
            </View>

            <Pressable
              onPress={() => {
                setShowMenuModal(false);
                if (availableTracks.length > 0) setShowTracksModal(true);
                else setShowPasteModal(true);
              }}
              style={styles.activeTrackBox}>
              <View style={{ flex: 1 }}>
                <Text style={styles.activeTrackLabel}>Ашиглаж буй CC</Text>
                <Text style={styles.activeTrackName} numberOfLines={1}>
                  {activeTrack
                    ? `${activeTrack.name}${activeTrack.auto ? ' · auto' : ''}`
                    : 'CC сонгоогүй'}
                </Text>
              </View>
              <Text style={styles.activeTrackBadge}>
                {activeTrack ? SOURCE_LABELS[activeTrack.sourceKind] : 'Хайж байна'}
                {availableTracks.length > 1 ? ` · ${availableTracks.length} ▾` : ''}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setShowMenuModal(false);
                if (!authState.loggedIn) {
                  router.push('/account');
                  return;
                }
                if (translating) {
                  translatorRef.current?.stop();
                  releaseLease().catch(() => {});
                  setTranslating(false);
                  setStatusText('Зогсоосон');
                } else if (cuesRef.current.length) {
                  startTranslation(false);
                } else if (activeYtIdRef.current) {
                  loadYouTubeTrack(activeYtIdRef.current, activeTrack?.language || '');
                } else {
                  setShowPasteModal(true);
                }
              }}
              style={[styles.menuPrimaryBtn, translating && styles.dockStopBtn]}>
              <Text style={styles.dockPrimaryText}>
                {!authState.loggedIn
                  ? 'Нэвтрэх'
                  : translating
                    ? 'Орчуулга зогсоох'
                    : cuesRef.current.length
                      ? 'Орчуулах'
                      : 'Хадмал оруулах'}
              </Text>
            </Pressable>

            <View style={styles.menuRow}>
              <Pressable
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  updatePrefs({ enabled: !prefs.enabled });
                }}
                style={[styles.menuChip, prefs.enabled && styles.menuChipActive]}>
                <Text style={[styles.dockMiniText, prefs.enabled && styles.dockMiniTextActive]}>
                  {prefs.enabled ? 'CC асаалттай' : 'CC унтарсан'}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  updatePrefs({ bilingual: !prefs.bilingual });
                }}
                style={[styles.menuChip, prefs.bilingual && styles.menuChipActive]}>
                <Text style={[styles.dockMiniText, prefs.bilingual && styles.dockMiniTextActive]}>
                  EN+MN
                </Text>
              </Pressable>
            </View>

            <View style={styles.menuRow}>
              <Pressable
                onPress={() => {
                  setShowMenuModal(false);
                  setShowTracksModal(true);
                }}
                style={styles.menuChip}>
                <Text style={styles.dockMiniText}>CC сонгох ({availableTracks.length})</Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  setShowMenuModal(false);
                  setShowPasteModal(true);
                }}
                style={styles.menuChip}>
                <Text style={styles.dockMiniText}>Хадмал наах</Text>
              </Pressable>
            </View>

            <View style={styles.quickRow}>
              {APP_CONFIG.quickSites.map(site => (
                <Pressable
                  key={site.url}
                  onPress={() => {
                    setShowMenuModal(false);
                    navigateTo(site.url);
                  }}
                  style={styles.quickLink}>
                  <Text style={styles.quickLinkText}>{site.label}</Text>
                </Pressable>
              ))}
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Unified CC Track Picker Modal (all sources: YouTube, HLS, Web, HTML5, Paste) */}
      <Modal visible={showTracksModal} transparent animationType="fade" onRequestClose={() => setShowTracksModal(false)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setShowTracksModal(false)}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Хадмалын эх (CC) сонгох</Text>
            <ScrollView style={{ maxHeight: 340 }}>
              {availableTracks.length === 0 ? (
                <Text style={styles.modalSub}>Одоогоор хадмал олдоогүй байна. «Хадмал наах»-аар оруулж болно.</Text>
              ) : (
                availableTracks.map(t => {
                  const isActive = t.id === activeTrackId;
                  return (
                    <Pressable
                      key={t.id}
                      onPress={() => selectTrack(t)}
                      style={[styles.trackRow, isActive && styles.trackRowActive]}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={[styles.trackText, isActive && { color: '#ffffff' }]} numberOfLines={1}>
                          {isActive ? '✓ ' : ''}
                          {t.name}
                          {t.auto ? ' · auto' : ''}
                        </Text>
                        <Text style={styles.trackSub}>
                          {SOURCE_LABELS[t.sourceKind]}
                          {t.cues?.length ? ` · ${t.cues.length} мөр` : ''}
                        </Text>
                      </View>
                      <Text style={styles.trackMeta}>{t.language.toUpperCase()}</Text>
                    </Pressable>
                  );
                })
              )}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>

      {/* Paste Subtitle Modal */}
      <Modal visible={showPasteModal} transparent animationType="fade" onRequestClose={() => setShowPasteModal(false)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setShowPasteModal(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <Text style={styles.modalTitle}>Хадмал наах</Text>
            <Text style={styles.modalSub}>SRT, VTT, JSON3 эсвэл YouTube transcript (0:00 + текст).</Text>
            <TextInput
              multiline
              value={pasteText}
              onChangeText={setPasteText}
              placeholder="0:00&#10;Hello everyone..."
              placeholderTextColor={MCC_THEME.muted}
              style={styles.pasteInput}
            />
            {pasteMsg ? <Text style={styles.errorText}>{pasteMsg}</Text> : null}
            <View style={styles.modalActions}>
              <Pressable onPress={() => setShowPasteModal(false)} style={styles.dockMiniBtn}>
                <Text style={styles.dockMiniText}>Болих</Text>
              </Pressable>
              <Pressable onPress={handleApplyPaste} style={styles.dockPrimaryBtn}>
                <Text style={styles.dockPrimaryText}>Оруулах</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0e1116' },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 6,
    backgroundColor: '#12161c',
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnDisabled: { opacity: 0.3 },
  urlInput: {
    flex: 1,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#1c2128',
    color: '#e6edf3',
    paddingHorizontal: 14,
    fontSize: 13.5,
  },
  chipBarWrap: {
    backgroundColor: '#12161c',
  },
  chipBar: { paddingHorizontal: 10, paddingBottom: 7, gap: 14 },
  chip: {
    paddingVertical: 3,
  },
  chipText: { color: '#9aa6b2', fontSize: 12.5, fontWeight: '500' },
  webWrap: { flex: 1, backgroundColor: '#000', position: 'relative' },
  web: { flex: 1, backgroundColor: '#000' },
  fabBtn: {
    position: 'absolute',
    right: 16,
    bottom: 24,
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: 'rgba(18, 22, 28, 0.78)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fabText: { color: '#ffffff', fontSize: 13.5, fontWeight: '700', letterSpacing: 0.4 },
  menuHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  menuStatus: { flex: 1, color: '#9aa6b2', fontSize: 12.5, fontWeight: '500' },
  menuCount: { color: '#e6edf3', fontSize: 12.5, fontWeight: '600', fontVariant: ['tabular-nums'] },
  menuPrimaryBtn: {
    alignItems: 'center',
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: '#2b323b',
  },
  menuRow: { flexDirection: 'row', gap: 8 },
  menuChip: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 9,
    backgroundColor: '#0e1116',
    alignItems: 'center',
  },
  menuChipActive: { backgroundColor: '#222830' },
  quickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, paddingTop: 4 },
  quickLink: { paddingVertical: 2 },
  quickLinkText: { color: '#8b949e', fontSize: 12.5, fontWeight: '500' },
  dockPrimaryBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#2b323b',
  },
  dockStopBtn: { backgroundColor: '#5c2d2d' },
  dockPrimaryText: { color: '#ffffff', fontSize: 13, fontWeight: '600' },
  dockMiniBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dockMiniText: { color: '#8b949e', fontSize: 12.5, fontWeight: '600' },
  dockMiniTextActive: { color: '#e6edf3' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    justifyContent: 'center',
    padding: 18,
  },
  modalCard: {
    backgroundColor: '#161b22',
    borderRadius: 14,
    padding: 16,
    gap: 10,
  },
  modalTitle: { color: '#e6edf3', fontSize: 16, fontWeight: '700' },
  modalSub: { color: '#8b949e', fontSize: 12 },
  trackRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    marginBottom: 4,
    backgroundColor: '#0e1116',
  },
  trackRowActive: { backgroundColor: '#222830' },
  trackText: { color: '#e6edf3', fontSize: 13, fontWeight: '500' },
  trackSub: { color: '#768390', fontSize: 11 },
  trackMeta: { color: '#8b949e', fontSize: 12, fontWeight: '600' },
  activeTrackBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: '#0e1116',
  },
  activeTrackLabel: { color: '#768390', fontSize: 11, fontWeight: '500' },
  activeTrackName: { color: '#e6edf3', fontSize: 13, fontWeight: '600', marginTop: 1 },
  activeTrackBadge: { color: '#9aa6b2', fontSize: 11.5, fontWeight: '600' },
  pasteInput: {
    minHeight: 150,
    borderRadius: 10,
    backgroundColor: '#0e1116',
    color: '#e6edf3',
    padding: 10,
    textAlignVertical: 'top',
    fontSize: 13,
  },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  errorText: { color: '#ff9c8f', fontSize: 12 },
  webNotice: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 8 },
  webNoticeTitle: { color: '#e6edf3', fontSize: 20, fontWeight: '700' },
  webNoticeText: { color: '#8b949e', textAlign: 'center', fontSize: 14 },
});
