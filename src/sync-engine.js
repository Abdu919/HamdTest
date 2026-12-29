/**
 * Word-by-word audio synchronization engine.
 * Converts Page 1 verse/word timing data into a flat, sorted timeline
 * and performs fast lookup for any playback position in milliseconds.
 */

/**
 * Build a sorted array of timed word entries from Page 1 verses.
 * @param {Array} verses
 * @returns {Array<{id: number, verseKey: string, verseNumber: number, position: number, startMs: number, endMs: number, textUthmani: string, translation: string, transliteration: string}>}
 */
export function buildWordTimeline(verses) {
  const timeline = [];
  for (const verse of verses) {
    for (const word of verse.words) {
      if (word.charType === 'word' && word.startMs !== null && word.endMs !== null) {
        timeline.push({
          id: word.id,
          verseKey: word.verseKey,
          verseNumber: word.verseNumber,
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
