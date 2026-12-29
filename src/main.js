import './styles/main.css';
import {
  findActiveWord,
  buildPageSegmentsTimeline,
  mapPageTimeToSegment,
  mapSegmentTimeToPageTime
} from './sync-engine.js';

const TOTAL_PAGES = 604;
const SPEEDS = [0.75, 1, 1.25];
const THEMES = new Set(['madani', 'light', 'sepia', 'night', 'streaming']);
let speedIndex = 1;

const BISMILLAH_TEXT = 'بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ';

const pageCache = new Map();
const blobUrlCache = new Map();

let meta = null;
let currentPageNum = 1;
let currentPageData = null;
let pageSegments = [];
let totalPageDurationMs = 0;
let activeSegmentIndex = 0;
let autoAdvance = true;

const wordElementsById = new Map();
const verseEndElements = new Map();

const audioEl = document.getElementById('quran-audio');
const mushafPageEl = document.getElementById('mushaf-page');
const contentContainer = document.getElementById('mushaf-content');
const metaJuzEl = document.getElementById('meta-juz');
const metaSurahArEl = document.getElementById('meta-surah-ar');
const pageNumberBadge = document.getElementById('page-number');

const surahSelect = document.getElementById('surah-select');
const juzSelect = document.getElementById('juz-select');
const themeSelect = document.getElementById('theme-select');
const pageInput = document.getElementById('page-input');
const btnPrevPage = document.getElementById('btn-prev-page');
const btnNextPage = document.getElementById('btn-next-page');

const btnPlay = document.getElementById('btn-play');
const btnRestart = document.getElementById('btn-restart');
const btnAutoNext = document.getElementById('btn-auto-next');
const btnSpeed = document.getElementById('btn-speed');
const iconPlay = document.getElementById('icon-play');
const iconPause = document.getElementById('icon-pause');
const scrubber = document.getElementById('audio-scrubber');
const timeCurrentEl = document.getElementById('time-current');
const timeTotalEl = document.getElementById('time-total');

let rafId = null;
let lastActiveWordId = null;
let lastSpokenKey = '';
let isScrubbing = false;
let pendingSeekSec = null;
let currentLoadedSrc = '';
let loadGeneration = 0;
let isAdvancingSegment = false;

function toArabicDigits(num) {
  return String(num).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '٠:٠٠';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return toArabicDigits(`${mins}:${secs.toString().padStart(2, '0')}`);
}

function formatVerseCountAr(count) {
  const digits = toArabicDigits(count);
  return count >= 3 && count <= 10 ? `${digits} آيات` : `${digits} آية`;
}

function applyTheme(themeName) {
  const valid = THEMES.has(themeName) ? themeName : 'madani';
  document.documentElement.dataset.theme = valid;
  if (themeSelect) {
    themeSelect.value = valid;
  }
  localStorage.setItem('hamdtest_theme', valid);
}

function getInitialPage() {
  const hashMatch = window.location.hash.match(/page=(\d+)/);
  if (hashMatch) {
    const p = Number(hashMatch[1]);
    if (p >= 1 && p <= TOTAL_PAGES) return p;
  }
  const saved = Number(localStorage.getItem('hamdtest_page'));
  if (saved >= 1 && saved <= TOTAL_PAGES) return saved;
  return 1;
}

async function fetchPageData(pageNum) {
  if (pageCache.has(pageNum)) {
    return pageCache.get(pageNum);
  }
  const res = await fetch(`./data/pages/${pageNum}.json`);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const data = await res.json();
  pageCache.set(pageNum, data);
  return data;
}

function prefetchPage(pageNum) {
  if (pageNum >= 1 && pageNum <= TOTAL_PAGES && !pageCache.has(pageNum)) {
    fetchPageData(pageNum).catch(() => {});
  }
}

async function ensureBlobForLocalAudio(src) {
  if (!src.startsWith('./audio/')) return src;
  if (blobUrlCache.has(src)) return blobUrlCache.get(src);
  const resp = await fetch(src);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const blob = await resp.blob();
  const objUrl = URL.createObjectURL(blob);
  blobUrlCache.set(src, objUrl);
  return objUrl;
}

function loadSegmentAudio(segIndex, seekAudioSec, autoPlay = false) {
  const seg = pageSegments[segIndex];
  if (!seg) return;

  activeSegmentIndex = segIndex;
  const targetUrl = blobUrlCache.get(seg.audioSrc) || seg.audioSrc;

  if (currentLoadedSrc === targetUrl && audioEl.readyState >= 1) {
    pendingSeekSec = null;
    audioEl.currentTime = seekAudioSec;
    audioEl.playbackRate = SPEEDS[speedIndex];
    syncHighlight();
    if (autoPlay && audioEl.paused) {
      audioEl.play().catch(() => {});
    }
    return;
  }

  currentLoadedSrc = targetUrl;
  pendingSeekSec = seekAudioSec;
  audioEl.src = targetUrl;
  audioEl.playbackRate = SPEEDS[speedIndex];

  if (seg.audioSrc.startsWith('./audio/') && !blobUrlCache.has(seg.audioSrc)) {
    ensureBlobForLocalAudio(seg.audioSrc)
      .then((objUrl) => {
        if (activeSegmentIndex !== segIndex || currentLoadedSrc !== targetUrl) return;
        const wasPlaying = !audioEl.paused && !audioEl.ended;
        const resumeSec = pendingSeekSec !== null ? pendingSeekSec : audioEl.currentTime;
        currentLoadedSrc = objUrl;
        pendingSeekSec = resumeSec;
        audioEl.src = objUrl;
        audioEl.playbackRate = SPEEDS[speedIndex];
        if (wasPlaying || autoPlay) {
          audioEl.play().catch(() => {});
        }
      })
      .catch(() => {});
  }

  if (autoPlay) {
    audioEl.play().catch(() => {});
  }
}

function createSurahBanner(header) {
  const banner = document.createElement('div');
  banner.className = 'surah-banner';
  banner.setAttribute('role', 'heading');
  banner.setAttribute('aria-level', '2');

  const rightSide = document.createElement('span');
  rightSide.className = 'surah-banner-side';
  rightSide.textContent = header.revelationPlace === 'madinah' ? 'مدنية' : 'مكية';

  const titleAr = document.createElement('span');
  titleAr.className = 'surah-title-ar';
  titleAr.textContent = `سُورَةُ ${header.nameArabic}`;

  const leftSide = document.createElement('span');
  leftSide.className = 'surah-banner-side';
  leftSide.textContent = formatVerseCountAr(header.versesCount);

  banner.appendChild(rightSide);
  banner.appendChild(titleAr);
  banner.appendChild(leftSide);
  return banner;
}

function fitOverflowingLines() {
  const lines = contentContainer.querySelectorAll('.mushaf-line');
  for (const lineDiv of lines) {
    lineDiv.style.fontSize = '';
    const available = lineDiv.clientWidth;
    const needed = lineDiv.scrollWidth;
    if (available > 0 && needed > available) {
      const ratio = (available / needed) * 0.985;
      const computed = parseFloat(getComputedStyle(lineDiv).fontSize) || 16;
      lineDiv.style.fontSize = `${Math.max(9.5, computed * ratio).toFixed(2)}px`;
    }
  }
}

function renderMushafPage(pageData) {
  wordElementsById.clear();
  verseEndElements.clear();
  lastActiveWordId = null;
  lastSpokenKey = '';

  const isOpening = pageData.pageNumber <= 2;
  mushafPageEl.classList.toggle('is-opening-page', isOpening);
  mushafPageEl.classList.toggle('is-standard-page', !isOpening);

  metaJuzEl.textContent = `الجزء ${toArabicDigits(pageData.juzNumber)}`;
  metaSurahArEl.textContent = `سُورَةُ ${pageData.surahNameArabic}`;
  pageNumberBadge.textContent = toArabicDigits(pageData.pageNumber);
  document.title = `سورة ${pageData.surahNameArabic} — الصفحة ${toArabicDigits(pageData.pageNumber)} | المصحف الشريف`;

  const linesMap = new Map();
  for (const verse of pageData.verses) {
    for (const word of verse.words) {
      const ln = word.lineNumber;
      if (!linesMap.has(ln)) linesMap.set(ln, []);
      linesMap.get(ln).push(word);
    }
  }

  const headersByLine = new Map();
  for (const hdr of pageData.surahHeaders || []) {
    if (!headersByLine.has(hdr.firstVerseLine)) {
      headersByLine.set(hdr.firstVerseLine, []);
    }
    headersByLine.get(hdr.firstVerseLine).push(hdr);
  }

  const sortedLines = [...linesMap.entries()].sort((a, b) => a[0] - b[0]);
  contentContainer.innerHTML = '';

  for (const [lineNum, words] of sortedLines) {
    const headersHere = headersByLine.get(lineNum);
    if (headersHere) {
      for (const hdr of headersHere) {
        contentContainer.appendChild(createSurahBanner(hdr));
        if (hdr.bismillahPre) {
          const bismillahEl = document.createElement('div');
          bismillahEl.className = 'bismillah-line';
          bismillahEl.textContent = BISMILLAH_TEXT;
          contentContainer.appendChild(bismillahEl);
        }
      }
    }

    const lineDiv = document.createElement('div');
    lineDiv.className = 'mushaf-line';
    if (words.length <= 4) {
      lineDiv.classList.add('is-centered');
    }
    lineDiv.dataset.line = String(lineNum);

    for (const word of words) {
      if (word.charType === 'end') {
        const endSpan = document.createElement('span');
        endSpan.className = 'verse-end';
        endSpan.textContent = `\uFD3F${toArabicDigits(word.verseNumber)}\uFD3E`;
        endSpan.setAttribute('aria-label', `الآية ${toArabicDigits(word.verseNumber)}`);
        verseEndElements.set(word.verseKey, endSpan);
        lineDiv.appendChild(endSpan);
        continue;
      }

      const wordSpan = document.createElement('span');
      wordSpan.className = 'word';
      wordSpan.textContent = word.textUthmani;
      wordSpan.dataset.wordId = String(word.id);
      wordSpan.dataset.verseKey = word.verseKey;

      wordSpan.addEventListener('click', () => {
        if (word.startMs !== null) {
          const segIdx = pageSegments.findIndex((s) => s.surahNumber === word.surahNumber);
          if (segIdx !== -1) {
            loadSegmentAudio(segIdx, word.startMs / 1000, true);
          }
        }
      });

      wordElementsById.set(word.id, wordSpan);
      lineDiv.appendChild(wordSpan);
    }

    contentContainer.appendChild(lineDiv);
  }

  requestAnimationFrame(fitOverflowingLines);
}

function updatePlayButton(isPlaying) {
  iconPlay.classList.toggle('hidden', isPlaying);
  iconPause.classList.toggle('hidden', !isPlaying);
  btnPlay.setAttribute('aria-label', isPlaying ? 'إيقاف مؤقت' : 'تشغيل التلاوة');
}

function clearHighlights() {
  for (const el of wordElementsById.values()) {
    el.classList.remove('is-active', 'is-spoken');
  }
  for (const endEl of verseEndElements.values()) {
    endEl.classList.remove('is-active-verse');
  }
}

function syncHighlight() {
  if (!pageSegments.length) return;
  const seg = pageSegments[activeSegmentIndex];
  if (!seg) return;

  const audioTimeMs = audioEl.currentTime * 1000;

  if (!audioEl.paused && !isAdvancingSegment && audioTimeMs >= seg.endMs - 40) {
    isAdvancingSegment = true;
    if (activeSegmentIndex + 1 < pageSegments.length) {
      const nextIdx = activeSegmentIndex + 1;
      loadSegmentAudio(nextIdx, pageSegments[nextIdx].startMs / 1000, true);
      setTimeout(() => {
        isAdvancingSegment = false;
      }, 150);
      return;
    } else if (autoAdvance && currentPageNum < TOTAL_PAGES) {
      goToPage(currentPageNum + 1, { autoPlay: true }).finally(() => {
        isAdvancingSegment = false;
      });
      return;
    } else {
      audioEl.pause();
      isAdvancingSegment = false;
    }
  }

  const pageTimeMs = mapSegmentTimeToPageTime(pageSegments, activeSegmentIndex, audioTimeMs);
  if (!isScrubbing && totalPageDurationMs > 0) {
    scrubber.value = String((pageTimeMs / totalPageDurationMs) * 100);
    timeCurrentEl.textContent = formatTime(pageTimeMs / 1000);
  }

  const { activeIndex, activeWord, spokenThroughIndex } = findActiveWord(seg.timeline, audioTimeMs);
  const currentActiveId = activeWord ? activeWord.id : null;
  const spokenKey = `${activeSegmentIndex}:${spokenThroughIndex}`;

  if (currentActiveId === lastActiveWordId && spokenKey === lastSpokenKey) {
    return;
  }

  lastActiveWordId = currentActiveId;
  lastSpokenKey = spokenKey;

  for (let s = 0; s < pageSegments.length; s++) {
    const tl = pageSegments[s].timeline;
    for (let i = 0; i < tl.length; i++) {
      const el = wordElementsById.get(tl[i].id);
      if (!el) continue;
      const isAct = s === activeSegmentIndex && i === activeIndex;
      const isSpk =
        s < activeSegmentIndex ||
        (s === activeSegmentIndex && i <= spokenThroughIndex && i !== activeIndex);
      el.classList.toggle('is-active', isAct);
      el.classList.toggle('is-spoken', isSpk);
    }
  }

  for (const [vk, endEl] of verseEndElements.entries()) {
    endEl.classList.toggle('is-active-verse', activeWord?.verseKey === vk);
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

function updateNavControls(pageData) {
  pageInput.value = String(pageData.pageNumber);
  btnPrevPage.disabled = pageData.pageNumber <= 1;
  btnNextPage.disabled = pageData.pageNumber >= TOTAL_PAGES;
  surahSelect.value = String(pageData.surahNumber);
  juzSelect.value = String(pageData.juzNumber);
}

async function goToPage(pageNum, { autoPlay = false } = {}) {
  const clamped = Math.max(1, Math.min(TOTAL_PAGES, Math.round(pageNum)));
  const myGen = ++loadGeneration;

  stopSyncLoop();
  if (!autoPlay) {
    audioEl.pause();
    updatePlayButton(false);
  }

  currentPageNum = clamped;
  localStorage.setItem('hamdtest_page', String(clamped));
  window.history.replaceState(null, '', `#page=${clamped}`);

  contentContainer.innerHTML = '<div class="loading-state">جارٍ تحميل الصفحة...</div>';

  try {
    const pageData = await fetchPageData(clamped);
    if (myGen !== loadGeneration) return;

    currentPageData = pageData;
    const built = buildPageSegmentsTimeline(pageData);
    pageSegments = built.segments;
    totalPageDurationMs = built.totalDurationMs;
    activeSegmentIndex = 0;

    renderMushafPage(pageData);
    updateNavControls(pageData);
    clearHighlights();

    scrubber.value = '0';
    timeCurrentEl.textContent = '٠:٠٠';
    timeTotalEl.textContent = formatTime(totalPageDurationMs / 1000);

    if (pageSegments.length > 0) {
      loadSegmentAudio(0, pageSegments[0].startMs / 1000, autoPlay);
    }

    prefetchPage(clamped + 1);
  } catch (err) {
    if (myGen !== loadGeneration) return;
    contentContainer.innerHTML = `<div class="loading-state">تعذّر تحميل الصفحة ${toArabicDigits(clamped)}.</div>`;
    console.error(err);
  }
}

function initAudioListeners() {
  audioEl.addEventListener('error', () => {
    const seg = pageSegments[activeSegmentIndex];
    if (seg && seg.fallbackAudioSrc && currentLoadedSrc !== seg.fallbackAudioSrc) {
      currentLoadedSrc = seg.fallbackAudioSrc;
      audioEl.src = seg.fallbackAudioSrc;
    }
  });

  audioEl.addEventListener('loadedmetadata', () => {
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
    if (activeSegmentIndex + 1 < pageSegments.length) {
      const nextIdx = activeSegmentIndex + 1;
      loadSegmentAudio(nextIdx, pageSegments[nextIdx].startMs / 1000, true);
    } else if (autoAdvance && currentPageNum < TOTAL_PAGES) {
      goToPage(currentPageNum + 1, { autoPlay: true });
    } else {
      updatePlayButton(false);
      stopSyncLoop();
      syncHighlight();
    }
  });

  audioEl.addEventListener('seeked', syncHighlight);
}

function populateSelectors(metaData) {
  surahSelect.innerHTML = '';
  for (const s of metaData.surahs) {
    const opt = document.createElement('option');
    opt.value = String(s.id);
    opt.textContent = `${toArabicDigits(s.id)}. ${s.nameArabic}`;
    surahSelect.appendChild(opt);
  }

  juzSelect.innerHTML = '';
  for (const j of metaData.juzs) {
    const opt = document.createElement('option');
    opt.value = String(j.juzNumber);
    opt.textContent = `الجزء ${toArabicDigits(j.juzNumber)}`;
    juzSelect.appendChild(opt);
  }
}

function bindEvents() {
  surahSelect.addEventListener('change', () => {
    const sid = Number(surahSelect.value);
    const surah = meta?.surahs.find((s) => s.id === sid);
    if (surah?.pages?.[0]) {
      goToPage(surah.pages[0]);
    }
  });

  juzSelect.addEventListener('change', () => {
    const jnum = Number(juzSelect.value);
    const juz = meta?.juzs.find((j) => j.juzNumber === jnum);
    if (juz?.startPage) {
      goToPage(juz.startPage);
    }
  });

  themeSelect.addEventListener('change', () => {
    applyTheme(themeSelect.value);
  });

  btnPrevPage.addEventListener('click', () => {
    if (currentPageNum > 1) goToPage(currentPageNum - 1);
  });

  btnNextPage.addEventListener('click', () => {
    if (currentPageNum < TOTAL_PAGES) goToPage(currentPageNum + 1);
  });

  pageInput.addEventListener('change', () => {
    const val = Number(pageInput.value);
    if (Number.isFinite(val)) {
      goToPage(val);
    }
  });

  btnPlay.addEventListener('click', () => {
    if (audioEl.paused) {
      audioEl.play().catch(() => {});
    } else {
      audioEl.pause();
    }
  });

  btnRestart.addEventListener('click', () => {
    if (pageSegments.length > 0) {
      loadSegmentAudio(0, pageSegments[0].startMs / 1000, true);
    }
  });

  btnAutoNext.addEventListener('click', () => {
    autoAdvance = !autoAdvance;
    btnAutoNext.classList.toggle('is-active', autoAdvance);
    btnAutoNext.setAttribute('aria-pressed', String(autoAdvance));
  });

  btnSpeed.addEventListener('click', () => {
    speedIndex = (speedIndex + 1) % SPEEDS.length;
    const rate = SPEEDS[speedIndex];
    audioEl.playbackRate = rate;
    btnSpeed.textContent = `${toArabicDigits(rate)}x`;
  });

  scrubber.addEventListener('input', () => {
    isScrubbing = true;
    if (totalPageDurationMs > 0 && pageSegments.length > 0) {
      const targetPageMs = (Number(scrubber.value) / 100) * totalPageDurationMs;
      timeCurrentEl.textContent = formatTime(targetPageMs / 1000);
      const mapped = mapPageTimeToSegment(pageSegments, targetPageMs);
      if (mapped.segmentIndex !== -1) {
        loadSegmentAudio(mapped.segmentIndex, mapped.audioTimeMs / 1000, !audioEl.paused);
      }
    }
  });

  scrubber.addEventListener('change', () => {
    isScrubbing = false;
  });

  document.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT') return;
    if (e.code === 'Space' && tag !== 'BUTTON') {
      e.preventDefault();
      btnPlay.click();
    } else if (e.code === 'KeyR') {
      btnRestart.click();
    } else if (e.code === 'ArrowLeft' && currentPageNum < TOTAL_PAGES) {
      goToPage(currentPageNum + 1);
    } else if (e.code === 'ArrowRight' && currentPageNum > 1) {
      goToPage(currentPageNum - 1);
    }
  });

  window.addEventListener('resize', () => {
    requestAnimationFrame(fitOverflowingLines);
  });
}

async function bootstrap() {
  applyTheme(localStorage.getItem('hamdtest_theme') || 'madani');
  initAudioListeners();
  bindEvents();

  const res = await fetch('./data/meta.json');
  meta = await res.json();
  populateSelectors(meta);

  const initialPage = getInitialPage();
  await goToPage(initialPage);
}

bootstrap().catch((err) => {
  console.error(err);
  contentContainer.innerHTML = '<div class="loading-state">تعذّر تهيئة بيانات المصحف الشريف.</div>';
});
