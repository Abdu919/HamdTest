/**
 * Word-by-word audio synchronization engine.
 * Converts Page 1 verse/word timing data into a flat, sorted timeline
 * and performs fast lookup for any playback position in milliseconds.
 */

/**
 * Build a sorted array of timed word entries from page verses.
 * @param {Array} verses
 * @param {number} [surahNumber] - Optional surah filter for multi-surah pages
 * @returns {Array<{id: number, verseKey: string, verseNumber: number, surahNumber: number, position: number, startMs: number, endMs: number, textUthmani: string, translation: string, transliteration: string}>}
 */
export function buildWordTimeline(verses, surahNumber = null) {
  const timeline = [];
  for (const verse of verses) {
    const vSurah = verse.surahNumber ?? Number(String(verse.verseKey).split(':')[0]);
    if (surahNumber !== null && vSurah !== surahNumber) continue;
    for (const word of verse.words) {
      if (word.charType === 'word' && word.startMs !== null && word.endMs !== null) {
        timeline.push({
          id: word.id,
          verseKey: word.verseKey,
          verseNumber: word.verseNumber,
          surahNumber: word.surahNumber ?? vSurah,
          position: word.position,
          startMs: word.startMs,
          endMs: word.endMs,
          textUthmani: word.textUthmani,
          translation: word.translation || '',
          transliteration: word.transliteration || ''
        });
      }
    }
  }
  timeline.sort((a, b) => a.startMs - b.startMs);
  return timeline;
}

/**
 * Find the active word index in the timeline for a given timestamp in milliseconds.
 * Uses binary search for O(log n) lookup.
 * Returns { activeIndex, activeWord, spokenThroughIndex }.
 *
 * @param {Array} timeline
 * @param {number} timeMs
 * @returns {{ activeIndex: number, activeWord: object | null, spokenThroughIndex: number }}
 */
export function findActiveWord(timeline, timeMs) {
  if (!timeline || timeline.length === 0 || timeMs < 0) {
    return { activeIndex: -1, activeWord: null, spokenThroughIndex: -1 };
  }

  let lo = 0;
  let hi = timeline.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid].startMs <= timeMs) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate === -1) {
    return { activeIndex: -1, activeWord: null, spokenThroughIndex: -1 };
  }

  const word = timeline[candidate];
  if (timeMs < word.endMs) {
    return {
      activeIndex: candidate,
      activeWord: word,
      spokenThroughIndex: candidate - 1
    };
  }

  // Between words or after the last word
  return {
    activeIndex: -1,
    activeWord: null,
    spokenThroughIndex: candidate
  };
}

/**
 * Build page-level audio segments with per-surah timelines and cumulative page offsets.
 * Supports pages containing 1, 2, or 3 surahs (e.g., Page 604).
 *
 * @param {object} pageData
 * @returns {{ segments: Array, totalDurationMs: number }}
 */
export function buildPageSegmentsTimeline(pageData) {
  const rawSegments = pageData.audioSegments && pageData.audioSegments.length > 0
    ? pageData.audioSegments
    : [
        {
          surahNumber: pageData.surahNumber,
          startMs: 0,
          endMs: pageData.verses?.[pageData.verses.length - 1]?.timestampTo ?? 0,
          audioSrc: pageData.reciter?.audioSrc ?? '',
          fallbackAudioSrc: pageData.reciter?.fallbackAudioSrc ?? ''
        }
      ];

  let offsetMs = 0;
  const segments = rawSegments.map((seg) => {
    const startMs = Math.max(0, Number(seg.startMs) || 0);
    const endMs = Math.max(startMs, Number(seg.endMs) || startMs);
    const durationMs = endMs - startMs;
    const timeline = buildWordTimeline(pageData.verses || [], seg.surahNumber);
    const entry = {
      surahNumber: seg.surahNumber,
      startMs,
      endMs,
      durationMs,
      pageOffsetMs: offsetMs,
      audioSrc: seg.audioSrc,
      fallbackAudioSrc: seg.fallbackAudioSrc || seg.audioSrc,
      timeline
    };
    offsetMs += durationMs;
    return entry;
  });

  return { segments, totalDurationMs: offsetMs };
}

/**
 * Map a page-relative time (0..totalDurationMs) to the target segment and audio timestamp.
 *
 * @param {Array} segments
 * @param {number} pageTimeMs
 * @returns {{ segmentIndex: number, segment: object | null, audioTimeMs: number }}
 */
export function mapPageTimeToSegment(segments, pageTimeMs) {
  if (!segments || segments.length === 0) {
    return { segmentIndex: -1, segment: null, audioTimeMs: 0 };
  }
  const clamped = Math.max(0, pageTimeMs);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const segEndOnPage = seg.pageOffsetMs + seg.durationMs;
    if (clamped < segEndOnPage || i === segments.length - 1) {
      const localMs = Math.min(seg.durationMs, Math.max(0, clamped - seg.pageOffsetMs));
      return {
        segmentIndex: i,
        segment: seg,
        audioTimeMs: seg.startMs + localMs
      };
    }
  }
  const last = segments[segments.length - 1];
  return {
    segmentIndex: segments.length - 1,
    segment: last,
    audioTimeMs: last.endMs
  };
}

/**
 * Map an active segment's audio timestamp (ms) back to page-relative time (ms).
 *
 * @param {Array} segments
 * @param {number} segmentIndex
 * @param {number} audioTimeMs
 * @returns {number}
 */
export function mapSegmentTimeToPageTime(segments, segmentIndex, audioTimeMs) {
  if (!segments || segmentIndex < 0 || segmentIndex >= segments.length) {
    return 0;
  }
  const seg = segments[segmentIndex];
  const localMs = Math.min(seg.durationMs, Math.max(0, audioTimeMs - seg.startMs));
  return seg.pageOffsetMs + localMs;
}

