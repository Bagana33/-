import assert from 'node:assert/strict';
import test from 'node:test';

import { activeAt, extractYouTubeId, formatSrt, formatVtt, parseSubtitles } from './captions.ts';

test('parses YouTube timedtext format="3" XML cleanly without DOMParser', () => {
  const xml =
    '<timedtext format="3"><body><p t="0" d="4360"><s>Do</s><s t="200"> you</s><s t="400"> know</s></p><p t="1750" d="2610" a="1">\n</p><p t="1760" d="2600">tonight?</p><p t="4400" d="2000">Next line.</p></body></timedtext>';
  const cues = parseSubtitles(xml);
  assert.equal(cues.length, 3);
  assert.equal(cues[0].text, 'Do you know');
  assert.equal(cues[0].end, 1.76);
  assert.equal(cues[1].start, 1.76);
  assert.equal(cues[1].text, 'tonight?');
  assert.equal(activeAt(cues, 1.0).length, 1);
  assert.equal(activeAt(cues, 1.0)[0].text, 'Do you know');
  assert.equal(activeAt(cues, 2.0).length, 1);
  assert.equal(activeAt(cues, 2.0)[0].text, 'tonight?');
});

test('parses SRT, VTT, JSON3, and copied YouTube transcript', () => {
  const srt = `1\n00:00:01,000 --> 00:00:03,500\nFirst line\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond line`;
  const sc = parseSubtitles(srt);
  assert.equal(sc.length, 2);
  assert.match(formatSrt(sc), /00:00:01,000 --> 00:00:03,500\nFirst line/);
  assert.match(formatVtt(sc), /^WEBVTT\n\n00:00:01\.000 --> 00:00:03\.500\nFirst line/);

  const vtt = `WEBVTT\n\n00:01.000 --> 00:03.250\nLine A`;
  assert.equal(parseSubtitles(vtt)[0].text, 'Line A');

  const json3 = JSON.stringify({
    events: [{ tStartMs: 0, dDurationMs: 2500, segs: [{ utf8: 'Hi ' }, { utf8: 'there' }] }],
  });
  assert.equal(parseSubtitles(json3)[0].text, 'Hi there');

  const tr = `0:00\nLine one\n0:04\nLine two`;
  const tc = parseSubtitles(tr);
  assert.equal(tc.length, 2);
  assert.equal(tc[0].end, 4);
});

test('extractYouTubeId handles mobile m.youtube.com, watch, shorts, youtu.be', () => {
  assert.equal(extractYouTubeId('https://m.youtube.com/watch?v=iKknJnHwQt8'), 'iKknJnHwQt8');
  assert.equal(extractYouTubeId('https://www.youtube.com/shorts/iKknJnHwQt8'), 'iKknJnHwQt8');
  assert.equal(extractYouTubeId('https://youtu.be/iKknJnHwQt8?t=12'), 'iKknJnHwQt8');
  assert.equal(extractYouTubeId('https://vimeo.com/123456'), null);
});
