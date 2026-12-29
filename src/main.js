import './styles/main.css';
import page1 from './data/page1.json';
import { buildWordTimeline, findActiveWord } from './sync-engine.js';

const SPEEDS = [0.75, 1, 1.25];
let speedIndex = 1;

const timeline = buildWordTimeline(page1.verses);
const wordElementsById = new Map();
const verseEndElements = new Map();

const audioEl = document.getElementById('quran-audio');
const linesContainer = document.getElementById('mushaf-lines');
const btnPlay = document.getElementById('btn-play');
const btnRestart = document.getElementById('btn-restart');
const btnSpeed = document.getElementById('btn-speed');
const iconPlay = document.getElementById('icon-play');
const iconPause = document.getElementById('icon-pause');
const scrubber = document.getElementById('audio-scrubber');
const timeCurrentEl = document.getElementById('time-current');
const timeTotalEl = document.getElementById('time-total');
const liveWordArEl = document.getElementById('live-word-ar');
const liveWordTranslitEl = document.getElementById('live-word-translit');
const liveWordMeaningEl = document.getElementById('live-word-meaning');

let rafId = null;
let lastActiveIndex = -2;
let lastSpokenIndex = -2;
let isScrubbing = false;
let pendingSeekSec = null;
let blobObjectUrl = null;

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function toArabicDigits(num) {
  return String(num).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
}

function seekToSeconds(targetSec) {
  if (!Number.isFinite(targetSec) || targetSec < 0) return;
  if (audioEl.readyState >= 1) {
    pendingSeekSec = null;
    audioEl.currentTime = targetSec;
    syncHighlight();
  } else {
    pendingSeekSec = targetSec;
  }
}

function renderMushafLines() {
  const linesMap = new Map();
  for (const verse of page1.verses) {
    for (const word of verse.words) {
      const lineNum = word.lineNumber;
      if (!linesMap.has(lineNum)) {
        linesMap.set(lineNum, []);
      }
      linesMap.get(lineNum).push(word);
    }
  }

  const sortedLines = [...linesMap.entries()].sort((a, b) => a[0] - b[0]);
  linesContainer.innerHTML = '';

  for (const [lineNum, words] of sortedLines) {
    const lineDiv = document.createElement('div');
    lineDiv.className = 'mushaf-line';
    lineDiv.dataset.line = String(lineNum);

    for (const word of words) {
      if (word.charType === 'end') {
        const endSpan = document.createElement('span');
        endSpan.className = 'verse-end';
        endSpan.textContent = `\uFD3F${toArabicDigits(word.verseNumber)}\uFD3E`;
        endSpan.setAttribute('aria-label', `Verse ${word.verseNumber}`);
        verseEndElements.set(word.verseKey, endSpan);
        lineDiv.appendChild(endSpan);
        continue;
      }

      const wordSpan = document.createElement('span');
      wordSpan.className = 'word';
      wordSpan.textContent = word.textUthmani;
      wordSpan.dataset.wordId = String(word.id);
      wordSpan.dataset.verseKey = word.verseKey;
      wordSpan.title = word.translation
        ? `${word.transliteration} — ${word.translation}`
        : word.transliteration || '';

      wordSpan.addEventListener('click', () => {
        if (word.startMs !== null) {
          const targetSec = word.startMs / 1000;
          seekToSeconds(targetSec);
          if (audioEl.paused) {
            audioEl.play().catch(() => {});
          }
        }
      });

      wordElementsById.set(word.id, wordSpan);
      lineDiv.appendChild(wordSpan);
    }

    linesContainer.appendChild(lineDiv);
  }
}

function updatePlayButton(isPlaying) {
  iconPlay.classList.toggle('hidden', isPlaying);
  iconPause.classList.toggle('hidden', !isPlaying);
  btnPlay.setAttribute('aria-label', isPlaying ? 'Pause recitation' : 'Play recitation');
}

function updateLiveWordBar(activeWord) {
  if (!activeWord) {
    return;
  }
  liveWordArEl.textContent = activeWord.textUthmani;
  liveWordTranslitEl.textContent = activeWord.transliteration;
  liveWordMeaningEl.textContent = activeWord.translation ? `· ${activeWord.translation}` : '';
}

function syncHighlight() {
  const timeMs = audioEl.currentTime * 1000;
  const { activeIndex, activeWord, spokenThroughIndex } = findActiveWord(timeline, timeMs);

  if (!isScrubbing && Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
    scrubber.value = String((audioEl.currentTime / audioEl.duration) * 100);
    timeCurrentEl.textContent = formatTime(audioEl.currentTime);
  }

  if (activeIndex === lastActiveIndex && spokenThroughIndex === lastSpokenIndex) {
    return;
  }

  lastActiveIndex = activeIndex;
  lastSpokenIndex = spokenThroughIndex;

  for (let i = 0; i < timeline.length; i++) {
    const el = wordElementsById.get(timeline[i].id);
    if (!el) continue;
    el.classList.toggle('is-active', i === activeIndex);
    el.classList.toggle('is-spoken', i <= spokenThroughIndex && i !== activeIndex);
  }

  for (const [vk, endEl] of verseEndElements.entries()) {
    endEl.classList.toggle('is-active-verse', activeWord?.verseKey === vk);
  }

  if (activeWord) {
    updateLiveWordBar(activeWord);
  }
}

function startSyncLoop() {
  if (rafId !== null) return;
  const tick = () => {
    syncHighlight();
    if (!audioEl.paused && !audioEl.ended) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
    }
  };
  rafId = requestAnimationFrame(tick);
}

function stopSyncLoop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

async function loadBufferedAudio(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const blob = await response.blob();
  if (blobObjectUrl) {
    URL.revokeObjectURL(blobObjectUrl);
  }
  blobObjectUrl = URL.createObjectURL(blob);
  return blobObjectUrl;
}

function initAudio() {
  // Set immediate src first, then upgrade to an in-memory Blob URL so seeking
  // never resets to 0 on static servers without HTTP Range (206) support.
  audioEl.src = page1.reciter.audioSrc;

  loadBufferedAudio(page1.reciter.audioSrc)
    .catch(() => loadBufferedAudio(page1.reciter.fallbackAudioSrc))
    .then((objectUrl) => {
      const wasPlaying = !audioEl.paused && !audioEl.ended;
      const resumeTime =
        pendingSeekSec !== null ? pendingSeekSec : audioEl.currentTime;
      const rate = audioEl.playbackRate;

      audioEl.src = objectUrl;
      audioEl.playbackRate = rate;
      if (resumeTime > 0) {
        pendingSeekSec = resumeTime;
      }
      if (wasPlaying) {
        audioEl.play().catch(() => {});
      }
    })
    .catch(() => {
      // Keep direct URL src if fetch fails
    });

  audioEl.addEventListener('error', () => {
    if (!blobObjectUrl && audioEl.src !== page1.reciter.fallbackAudioSrc) {
      audioEl.src = page1.reciter.fallbackAudioSrc;
    }
  });

  audioEl.addEventListener('loadedmetadata', () => {
    timeTotalEl.textContent = formatTime(audioEl.duration);
    if (pendingSeekSec !== null) {
      const target = pendingSeekSec;
      pendingSeekSec = null;
      audioEl.currentTime = target;
      syncHighlight();
    }
  });

  audioEl.addEventListener('play', () => {
    updatePlayButton(true);
    startSyncLoop();
  });

  audioEl.addEventListener('pause', () => {
    updatePlayButton(false);
    stopSyncLoop();
    syncHighlight();
  });

  audioEl.addEventListener('ended', () => {
    updatePlayButton(false);
    stopSyncLoop();
    syncHighlight();
  });

  audioEl.addEventListener('seeked', syncHighlight);
}

btnPlay.addEventListener('click', () => {
  if (audioEl.paused) {
    audioEl.play().catch(() => {});
  } else {
    audioEl.pause();
  }
});

btnRestart.addEventListener('click', () => {
  audioEl.currentTime = 0;
  syncHighlight();
  if (audioEl.paused) {
    audioEl.play().catch(() => {});
  }
});

btnSpeed.addEventListener('click', () => {
  speedIndex = (speedIndex + 1) % SPEEDS.length;
  const rate = SPEEDS[speedIndex];
  audioEl.playbackRate = rate;
  btnSpeed.textContent = `${rate}x`;
});

scrubber.addEventListener('input', () => {
  isScrubbing = true;
  if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
    const targetSec = (Number(scrubber.value) / 100) * audioEl.duration;
    timeCurrentEl.textContent = formatTime(targetSec);
    audioEl.currentTime = targetSec;
    syncHighlight();
  }
});

scrubber.addEventListener('change', () => {
  isScrubbing = false;
});

document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && e.target.tagName !== 'INPUT' && e.target.tagName !== 'BUTTON') {
    e.preventDefault();
    btnPlay.click();
  } else if (e.code === 'KeyR' && e.target.tagName !== 'INPUT') {
    btnRestart.click();
  }
});

renderMushafLines();
initAudio();
