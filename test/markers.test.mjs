/**
 * After Effects markers (`buildMarkerXmp` from prores-wasm-encoder/mediabunny).
 *
 * After Effects reads markers from the XMP packet in moov/udta/XMP_. These
 * tests check that MediaBunny writes our packet there unchanged, that marker
 * times land on the intended frame at common frame rates, and that text is
 * escaped into valid attribute values. Whether After Effects accepts the
 * layout was checked by importing generated files into After Effects 2026;
 * that part can't run here.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert';
import {
  Output, BufferTarget, MovOutputFormat, VideoSampleSource, VideoSample,
} from 'mediabunny';
import { requireDist, makeFrame } from './support/helpers.mjs';

requireDist('prores-encoder-mediabunny.mjs', 'markers.test');
const { registerProResEncoder, buildMarkerXmp } =
  await import('../dist/prores-encoder-mediabunny.mjs');

const TICKS = 24576;
const decoder = new TextDecoder();

/** Payload of the first box at `path` (e.g. ['moov', 'udta', 'XMP_']), or null. */
function findBox(bytes, path, start = 0, end = bytes.length) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = start;
  while (p + 8 <= end) {
    let size = view.getUint32(p);
    let header = 8;
    if (size === 1) { size = Number(view.getBigUint64(p + 8)); header = 16; }
    else if (size === 0) size = end - p;
    const type = String.fromCharCode(...bytes.subarray(p + 4, p + 8));
    if (type === path[0]) {
      return path.length === 1
        ? bytes.subarray(p + header, p + size)
        : findBox(bytes, path.slice(1), p + header, p + size);
    }
    p += size;
  }
  return null;
}

/** [{startTime, duration, comment}] parsed back out of the packet. */
function parseMarkers(xmp) {
  const text = decoder.decode(xmp);
  return [...text.matchAll(/<rdf:Description (xmpDM:startTime[^>]*)>/g)].map(([, attrs]) => {
    const get = (name) => attrs.match(new RegExp(`xmpDM:${name}="([^"]*)"`))?.[1];
    return {
      startTime: Number(get('startTime')),
      duration: get('duration') === undefined ? undefined : Number(get('duration')),
      comment: get('comment'),
    };
  });
}

async function encodeWithMarkers(xmp) {
  const W = 64, H = 48, FPS = 24;
  const output = new Output({ format: new MovOutputFormat(), target: new BufferTarget() });
  const source = new VideoSampleSource({ codec: 'prores', fullCodecString: 'apcn', bitrate: 100_000_000 });
  output.addVideoTrack(source, { frameRate: FPS });
  output.setMetadataTags({ raw: { XMP_: xmp } });
  await output.start();
  for (let i = 0; i < 3; i++) {
    const vs = new VideoSample(makeFrame(W, H, i), {
      format: 'RGBA', codedWidth: W, codedHeight: H, timestamp: i / FPS, duration: 1 / FPS,
    });
    await source.add(vs);
    vs.close();
  }
  await output.finalize();
  return new Uint8Array(output.target.buffer);
}

describe('buildMarkerXmp — After Effects markers', () => {
  before(() => registerProResEncoder({ workers: 0 }));

  it('MediaBunny writes the packet unchanged into moov/udta/XMP_', async () => {
    const xmp = buildMarkerXmp([{ time: 0.5, comment: 'hit' }]);
    const mov = await encodeWithMarkers(xmp);
    const written = findBox(mov, ['moov', 'udta', 'XMP_']);
    assert.ok(written, 'no moov/udta/XMP_ box in the output');
    assert.deepStrictEqual(written, xmp);
  });

  it('writes the track After Effects reads (comp_markers, f24576)', () => {
    const text = decoder.decode(buildMarkerXmp([{ time: 0 }]));
    assert.match(text, /^<\?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"\?>/);
    assert.match(text, /xmpDM:trackName="comp_markers" xmpDM:frameRate="f24576"/);
    assert.match(text, /<\?xpacket end="w"\?>$/);
  });

  it('places each marker on its frame at common frame rates', () => {
    for (const fps of [23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 120]) {
      const frames = [0, 1, 2, 7, 29, 100, 1799, 86399];
      const markers = parseMarkers(buildMarkerXmp(frames.map((f) => ({ time: f / fps }))));
      markers.forEach(({ startTime }, i) => {
        const exact = (frames[i] / fps) * TICKS;
        assert.ok(startTime >= exact - 1e-6, `${fps} fps frame ${frames[i]}: before frame start`);
        assert.strictEqual(Math.floor((startTime / TICKS) * fps + 1e-9), frames[i], `${fps} fps frame ${frames[i]}: floor`);
        assert.strictEqual(Math.round((startTime / TICKS) * fps), frames[i], `${fps} fps frame ${frames[i]}: round`);
      });
    }
  });

  it('matches the times After Effects writes at 24 fps', () => {
    // From an After Effects 2026 export: frames 4 and 13, 1 s duration.
    const [a, b, c] = parseMarkers(buildMarkerXmp([
      { time: 4 / 24 }, { time: 13 / 24 }, { time: 29 / 24, duration: 1 },
    ]));
    assert.deepStrictEqual([a.startTime, b.startTime, c.startTime, c.duration], [4096, 13312, 29696, 24576]);
  });

  it('sorts markers by time and leaves out empty fields', () => {
    const markers = parseMarkers(buildMarkerXmp([
      { time: 2, comment: 'second' }, { time: 1, duration: 0 }, { time: 3, comment: '' },
    ]));
    assert.deepStrictEqual(markers, [
      { startTime: TICKS, duration: undefined, comment: undefined },
      { startTime: 2 * TICKS, duration: undefined, comment: 'second' },
      { startTime: 3 * TICKS, duration: undefined, comment: undefined },
    ]);
  });

  it('escapes comments into valid attribute values', () => {
    const [m] = parseMarkers(buildMarkerXmp([{
      time: 0, comment: 'a & b <c> "d"\nline 2\r\nline 3\ttab\u0001∞',
    }]));
    assert.strictEqual(m.comment, 'a &amp; b &lt;c&gt; &quot;d&quot;&#xD;line 2&#xD;line 3&#x9;tab∞');
  });

  it('gives every marker its own guid', () => {
    const text = decoder.decode(buildMarkerXmp([{ time: 0 }, { time: 1 }]));
    const guids = [...text.matchAll(/xmpDM:guid="(xmp:id:[0-9a-f-]{36})"/g)].map((x) => x[1]);
    assert.strictEqual(guids.length, 2);
    assert.notStrictEqual(guids[0], guids[1]);
  });

  it('rejects invalid input with a clear error', () => {
    assert.throws(() => buildMarkerXmp('nope'), TypeError);
    assert.throws(() => buildMarkerXmp([null]), /marker 0 must be an object/);
    assert.throws(() => buildMarkerXmp([{}]), /marker 0 time/);
    assert.throws(() => buildMarkerXmp([{ time: -1 }]), RangeError);
    assert.throws(() => buildMarkerXmp([{ time: NaN }]), RangeError);
    assert.throws(() => buildMarkerXmp([{ time: 0 }, { time: 1, duration: -2 }]), /marker 1 duration/);
    assert.throws(() => buildMarkerXmp([{ time: 0, comment: 5 }]), /comment must be a string/);
  });
});
