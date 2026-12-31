// Vercel Serverless Function: fetch public YouTube caption tracks for Mongol CC Player.
// Zero external dependencies; strictly validates videoId and timedtext origin to prevent SSRF.

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const LANG_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,4})?$/;

function isSafeTimedTextUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' && u.hostname === 'www.youtube.com' && u.pathname.startsWith('/api/timedtext');
  } catch {
    return false;
  }
}

function trackLabel(track) {
  return track?.name?.simpleText || track?.name?.runs?.map(r => r.text).join('') || track?.languageCode || 'Unknown';
}

function pickTrack(tracks, preferredLang) {
  if (!Array.isArray(tracks) || !tracks.length) return null;
  if (preferredLang) {
    const exact = tracks.find(t => t.languageCode === preferredLang && t.kind !== 'asr')
      || tracks.find(t => t.languageCode === preferredLang)
      || tracks.find(t => String(t.languageCode || '').toLowerCase().startsWith(preferredLang.toLowerCase().split('-')[0]));
    if (exact) return exact;
  }
  return tracks.find(t => t.languageCode === 'en' && t.kind !== 'asr')
    || tracks.find(t => String(t.languageCode || '').startsWith('en') && t.kind !== 'asr')
    || tracks.find(t => t.languageCode === 'en')
    || tracks.find(t => String(t.languageCode || '').startsWith('en'))
    || tracks[0];
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Зөвхөн GET хүсэлт дэмжинэ.' });
  }

  const videoId = String(req.query?.v || '').trim();
  const rawLang = String(req.query?.lang || '').trim();
  const lang = LANG_RE.test(rawLang) ? rawLang : '';

  if (!VIDEO_ID_RE.test(videoId)) {
    return res.status(400).json({ ok: false, code: 'INVALID_VIDEO_ID', message: 'YouTube видео ID буруу байна.' });
  }

  try {
    const playerRes = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: 'ANDROID',
            clientVersion: '20.10.38'
          }
        }
      }),
      signal: AbortSignal.timeout(10000)
    });

    if (!playerRes.ok) {
      return res.status(502).json({
        ok: false,
        code: 'YOUTUBE_UPSTREAM_ERROR',
        message: 'YouTube хадмалын мэдээлэл авч чадсангүй. SRT/VTT файлаа оруулна уу.'
      });
    }

    const player = await playerRes.json();
    const playStatus = player?.playabilityStatus?.status || '';
    const tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    if (!tracks.length) {
      if (playStatus && playStatus !== 'OK') {
        return res.status(422).json({
          ok: false,
          code: 'YOUTUBE_SERVER_RESTRICTED',
          title: player?.videoDetails?.title || '',
          message: 'YouTube нь вэб серверээс хадмал шууд татахыг хязгаарлаж байна. «Хадмал оруулах» (SRT/VTT), «Хадмал наах» (YouTube transcript), эсвэл Mongol CC Chrome extension ашиглана уу.'
        });
      }
      return res.status(404).json({
        ok: false,
        code: 'NO_CAPTIONS',
        title: player?.videoDetails?.title || '',
        message: 'Энэ YouTube видеонд хадмал байхгүй байна. SRT/VTT файлаа оруулах эсвэл наана уу.'
      });
    }

    const chosen = pickTrack(tracks, lang);
    if (!chosen?.baseUrl || !isSafeTimedTextUrl(chosen.baseUrl)) {
      return res.status(404).json({
        ok: false,
        code: 'CAPTION_URL_UNAVAILABLE',
        message: 'Хадмалын холбоос олдсонгүй. SRT/VTT файлаа оруулна уу.'
      });
    }

    const trackRes = await fetch(chosen.baseUrl, {
      headers: { 'Accept-Language': 'en-US,en;q=0.9' },
      signal: AbortSignal.timeout(10000)
    });
    const raw = await trackRes.text();
    if (!trackRes.ok || !raw.trim()) {
      return res.status(404).json({
        ok: false,
        code: 'CAPTION_EMPTY',
        message: 'YouTube хадмалын агуулга хоосон ирлээ. SRT/VTT файлаа оруулах эсвэл наана уу.'
      });
    }

    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).json({
      ok: true,
      videoId,
      title: player?.videoDetails?.title || '',
      languageCode: chosen.languageCode || '',
      kind: chosen.kind || '',
      trackName: trackLabel(chosen),
      tracks: tracks.map(t => ({
        languageCode: t.languageCode || '',
        kind: t.kind || '',
        name: trackLabel(t)
      })),
      raw
    });
  } catch (err) {
    return res.status(502).json({
      ok: false,
      code: 'CAPTION_FETCH_FAILED',
      message: 'YouTube хадмал татах үед алдаа гарлаа. SRT/VTT файлаа оруулах эсвэл наана уу.'
    });
  }
}
