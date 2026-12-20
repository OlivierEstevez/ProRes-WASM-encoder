/**
 * After Effects markers as an XMP packet.
 *
 * After Effects reads timed markers from a movie's XMP metadata
 * (xmpDM:Tracks → xmpDM:markers) and shows them as layer markers when the
 * file is imported. In a QuickTime .mov the packet lives in the
 * moov/udta/XMP_ atom, which MediaBunny writes from a raw metadata tag:
 *
 *   output.setMetadataTags({ raw: { XMP_: buildMarkerXmp(markers) } });
 *
 * The layout matches what After Effects itself writes for composition
 * markers (track "comp_markers", times in 1/24576 s), with the track placed
 * directly on the root description. Verified by importing into After
 * Effects 2026. Marker colors are not part of the XMP, so they can't be set.
 */

/** Time unit After Effects uses for marker times: frameRate="f24576". */
const TICKS_PER_SECOND = 24576;

/** Blank lines after the XMP, so tools can edit the packet in place. */
const PADDING = (' '.repeat(99) + '\n').repeat(20);

/** XML attribute value: escape markup, keep line breaks the way After
 * Effects writes them (&#xD;), drop control characters XML 1.0 forbids. */
function escapeAttr(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\r\n|\r|\n/g, '&#xD;')
    .replace(/\t/g, '&#x9;')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

/** Random UUID v4. crypto.randomUUID needs a secure context, getRandomValues
 * doesn't; the ids only need to be unique, so Math.random covers runtimes
 * without Web Crypto. */
function uuid() {
  const b = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Seconds → marker ticks. Rounds up (minus float noise) so the tick time
 * never lands before the intended frame start, whether the reader floors
 * or rounds to frames. */
function toTicks(seconds) {
  return Math.ceil(seconds * TICKS_PER_SECOND - 1e-6);
}

function validateMarker(marker, i) {
  if (!marker || typeof marker !== 'object') {
    throw new TypeError(`buildMarkerXmp: marker ${i} must be an object with a time`);
  }
  const { time, duration, comment } = marker;
  if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) {
    throw new RangeError(`buildMarkerXmp: marker ${i} time must be a number of seconds >= 0 (got ${time})`);
  }
  if (duration !== undefined &&
      (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0)) {
    throw new RangeError(`buildMarkerXmp: marker ${i} duration must be a number of seconds >= 0 (got ${duration})`);
  }
  if (comment !== undefined && typeof comment !== 'string') {
    throw new TypeError(`buildMarkerXmp: marker ${i} comment must be a string`);
  }
}

function markerXml(marker) {
  const guid = `xmp:id:${uuid()}`;
  const attrs = [`xmpDM:startTime="${toTicks(marker.time)}"`];
  const durationTicks = marker.duration ? toTicks(marker.duration) : 0;
  if (durationTicks > 0) attrs.push(`xmpDM:duration="${durationTicks}"`);
  if (marker.comment) attrs.push(`xmpDM:comment="${escapeAttr(marker.comment)}"`);
  attrs.push(`xmpDM:guid="${guid}"`);
  return `       <rdf:li>
        <rdf:Description ${attrs.join(' ')}>
         <xmpDM:cuePointParams>
          <rdf:Seq>
           <rdf:li xmpDM:key="marker_guid" xmpDM:value="${guid}"/>
          </rdf:Seq>
         </xmpDM:cuePointParams>
        </rdf:Description>
       </rdf:li>`;
}

/**
 * Build an XMP packet carrying markers that After Effects imports as layer
 * markers. Pass it to MediaBunny as the raw `XMP_` metadata tag of a
 * MovOutputFormat output.
 *
 * @param {Array<{time: number, duration?: number, comment?: string}>} markers
 *   Times and durations in seconds from the start of the movie.
 * @returns {Uint8Array} UTF-8 XMP packet
 */
export function buildMarkerXmp(markers) {
  if (!Array.isArray(markers)) {
    throw new TypeError('buildMarkerXmp: markers must be an array');
  }
  markers.forEach(validateMarker);
  const sorted = [...markers].sort((a, b) => a.time - b.time);

  const xml = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:xmpDM="http://ns.adobe.com/xmp/1.0/DynamicMedia/"
    xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/"
    xmlns:dc="http://purl.org/dc/elements/1.1/"
   xmp:CreatorTool="prores-wasm-encoder"
   dc:format="QuickTime"
   xmpMM:InstanceID="xmp.iid:${uuid()}"
   xmpMM:DocumentID="xmp.did:${uuid()}">
   <xmpDM:Tracks>
    <rdf:Bag>
     <rdf:li>
      <rdf:Description xmpDM:trackName="comp_markers" xmpDM:frameRate="f${TICKS_PER_SECOND}">
      <xmpDM:markers>
       <rdf:Seq>
${sorted.map(markerXml).join('\n')}
       </rdf:Seq>
      </xmpDM:markers>
      </rdf:Description>
     </rdf:li>
    </rdf:Bag>
   </xmpDM:Tracks>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
${PADDING}<?xpacket end="w"?>`;
  return new TextEncoder().encode(xml);
}
