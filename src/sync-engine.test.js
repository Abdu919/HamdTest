import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildWordTimeline, findActiveWord } from './sync-engine.js';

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
