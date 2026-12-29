import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildWordTimeline,
  findActiveWord,
  buildPageSegmentsTimeline,
  mapPageTimeToSegment,
  mapSegmentTimeToPageTime
} from './sync-engine.js';

const page1 = JSON.parse(
  readFileSync(new URL('./data/page1.json', import.meta.url), 'utf-8')
);

test('buildWordTimeline extracts all 29 timed words in chronological order', () => {
  const timeline = buildWordTimeline(page1.verses);
  assert.equal(timeline.length, 29);
  for (let i = 1; i < timeline.length; i++) {
    assert.ok(
      timeline[i].startMs >= timeline[i - 1].startMs,
      `Word ${i} startMs should be >= previous word`
    );
  }
});

test('findActiveWord highlights the first word at 0ms', () => {
  const timeline = buildWordTimeline(page1.verses);
  const res = findActiveWord(timeline, 0);
  assert.equal(res.activeIndex, 0);
  assert.equal(res.activeWord?.verseKey, '1:1');
  assert.equal(res.activeWord?.position, 1);
  assert.equal(res.spokenThroughIndex, -1);
});

test('findActiveWord tracks mid-word and verse transitions accurately', () => {
  const timeline = buildWordTimeline(page1.verses);
  const fifthWord = timeline[4]; // First word of 1:2 (الحمد)
  const midMs = Math.floor((fifthWord.startMs + fifthWord.endMs) / 2);
  const res = findActiveWord(timeline, midMs);
  assert.equal(res.activeIndex, 4);
  assert.equal(res.activeWord?.verseKey, '1:2');
  assert.equal(res.spokenThroughIndex, 3);
});

test('findActiveWord handles gaps and end of recitation', () => {
  const timeline = buildWordTimeline(page1.verses);
  const lastWord = timeline[timeline.length - 1];
  const afterEnd = findActiveWord(timeline, lastWord.endMs + 500);
  assert.equal(afterEnd.activeIndex, -1);
  assert.equal(afterEnd.activeWord, null);
  assert.equal(afterEnd.spokenThroughIndex, timeline.length - 1);
});

test('buildPageSegmentsTimeline and page-time mapping handle multi-surah pages', () => {
  const mockMultiSurahPage = {
    pageNumber: 604,
    surahNumber: 112,
    audioSegments: [
      { surahNumber: 112, startMs: 0, endMs: 10000, audioSrc: '112.mp3' },
      { surahNumber: 113, startMs: 0, endMs: 12000, audioSrc: '113.mp3' }
    ],
    verses: [
      {
        verseKey: '112:1',
        surahNumber: 112,
        verseNumber: 1,
        words: [{ id: 1, verseKey: '112:1', verseNumber: 1, position: 1, charType: 'word', startMs: 0, endMs: 2000, textUthmani: 'قُلْ' }]
      },
      {
        verseKey: '113:1',
        surahNumber: 113,
        verseNumber: 1,
        words: [{ id: 2, verseKey: '113:1', verseNumber: 1, position: 1, charType: 'word', startMs: 500, endMs: 2500, textUthmani: 'قُلْ' }]
      }
    ]
  };

  const { segments, totalDurationMs } = buildPageSegmentsTimeline(mockMultiSurahPage);
  assert.equal(segments.length, 2);
  assert.equal(totalDurationMs, 22000);
  assert.equal(segments[0].timeline.length, 1);
  assert.equal(segments[1].timeline.length, 1);
  assert.equal(segments[1].pageOffsetMs, 10000);

  const mapped = mapPageTimeToSegment(segments, 11500);
  assert.equal(mapped.segmentIndex, 1);
  assert.equal(mapped.audioTimeMs, 1500);

  const backToPage = mapSegmentTimeToPageTime(segments, 1, 1500);
  assert.equal(backToPage, 11500);
});
