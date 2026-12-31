// Runs directly on the user's phone (residential/mobile IP) to fetch YouTube caption tracks
// without datacenter IP restrictions.

export interface CaptionTrackInfo {
  languageCode: string;
  kind: string;
  name: string;
}

export interface YouTubeCaptionResult {
  ok: boolean;
  videoId: string;
  title: string;
  languageCode: string;
  kind: string;
  trackName: string;
  tracks: CaptionTrackInfo[];
  raw: string;
  error?: string;
}

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

function isSafeTimedTextUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' && u.hostname === 'www.youtube.com' && u.pathname.startsWith('/api/timedtext');
  } catch {
    return false;
  }
}

interface RawTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  name?: { simpleText?: string; runs?: Array<{ text?: string }> };
}

function trackLabel(track: RawTrack): string {
  return track?.name?.simpleText || track?.name?.runs?.map(r => r.text || '').join('') || track?.languageCode || 'Unknown';
}

function pickTrack(tracks: RawTrack[], preferredLang = ''): RawTrack | null {
  if (!tracks.length) return null;
  if (preferredLang) {
    const prefix = preferredLang.toLowerCase().split('-')[0];
    const match =
      tracks.find(t => t.languageCode === preferredLang && t.kind !== 'asr') ||
      tracks.find(t => t.languageCode === preferredLang) ||
      tracks.find(t => String(t.languageCode || '').toLowerCase().startsWith(prefix));
    if (match) return match;
  }
  return (
    tracks.find(t => t.languageCode === 'en' && t.kind !== 'asr') ||
    tracks.find(t => String(t.languageCode || '').startsWith('en') && t.kind !== 'asr') ||
    tracks.find(t => t.languageCode === 'en') ||
    tracks.find(t => String(t.languageCode || '').startsWith('en')) ||
    tracks[0]
  );
}

export async function fetchYouTubeCaptionsOnDevice(
  videoId: string,
  preferredLang = ''
): Promise<YouTubeCaptionResult> {
  const cleanId = String(videoId || '').trim();
  const baseEmpty: YouTubeCaptionResult = {
    ok: false,
    videoId: cleanId,
    title: '',
    languageCode: '',
    kind: '',
    trackName: '',
    tracks: [],
    raw: '',
  };
  if (!VIDEO_ID_RE.test(cleanId)) {
    return { ...baseEmpty, error: 'YouTube видео ID буруу байна.' };
  }

  try {
    const playerRes = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      body: JSON.stringify({
        videoId: cleanId,
        context: {
          client: {
            clientName: 'ANDROID',
            clientVersion: '20.10.38',
          },
        },
      }),
    });

    if (!playerRes.ok) {
      return { ...baseEmpty, error: `YouTube хариу алдаа (${playerRes.status})` };
    }

    const player = await playerRes.json();
    const title = String(player?.videoDetails?.title || '');
    const tracks: RawTrack[] = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];

    if (!tracks.length) {
      return { ...baseEmpty, title, error: 'Энэ видеонд хадмалын мөр олдсонгүй.' };
    }

    const chosen = pickTrack(tracks, preferredLang);
    if (!chosen?.baseUrl || !isSafeTimedTextUrl(chosen.baseUrl)) {
      return { ...baseEmpty, title, error: 'Хадмалын холбоос олдсонгүй.' };
    }

    const trackRes = await fetch(chosen.baseUrl, {
      headers: { 'Accept-Language': 'en-US,en;q=0.9' },
    });
    const raw = await trackRes.text();
    if (!trackRes.ok || !raw.trim()) {
      return { ...baseEmpty, title, error: 'Хадмалын агуулга хоосон ирлээ.' };
    }

    return {
      ok: true,
      videoId: cleanId,
      title,
      languageCode: chosen.languageCode || '',
      kind: chosen.kind || '',
      trackName: trackLabel(chosen),
      tracks: tracks.map(t => ({
        languageCode: t.languageCode || '',
        kind: t.kind || '',
        name: trackLabel(t),
      })),
      raw,
    };
  } catch (err) {
    return {
      ...baseEmpty,
      error: err instanceof Error ? err.message : 'YouTube хадмал татахад алдаа гарлаа.',
    };
  }
}
