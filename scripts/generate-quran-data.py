#!/usr/bin/env python3
"""
Generate Mushaf page data (pages 1..604) and metadata (114 surahs, 30 juz)
for HamdTest using Quran.com API v4 with word-level timestamps for
Mishary Rashid Alafasy (reciter ID 7).
"""

import concurrent.futures
import json
import os
import time
import urllib.error
import urllib.request

BASE_API = "https://api.quran.com/api/v4"
RECITER_ID = 7
RECITER_INFO = {
    "id": 7,
    "name": "Mishary Rashid Alafasy",
    "nameArabic": "مشاري راشد العفاسي",
    "style": "Murattal",
}
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "data")
PAGES_DIR = os.path.join(OUT_DIR, "pages")
USER_AGENT = "HamdTest/2.0"


def fetch_json(url: str, retries: int = 4):
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as err:
            last_err = err
            time.sleep(0.6 * (attempt + 1))
    raise RuntimeError(f"Failed to fetch {url}: {last_err}")


def fetch_surah_recitation(surah_num: int):
    data = fetch_json(f"{BASE_API}/chapter_recitations/{RECITER_ID}/{surah_num}?segments=true")
    audio_file = data["audio_file"]
    verse_timings = {}
    for ts in audio_file.get("timestamps", []):
        vk = ts["verse_key"]
        segments = {}
        for seg in ts.get("segments", []):
            if len(seg) >= 3:
                pos, start_ms, end_ms = seg[0], seg[1], seg[2]
                segments[int(pos)] = (int(start_ms), int(end_ms))
        verse_timings[vk] = {
            "timestampFrom": int(ts["timestamp_from"]),
            "timestampTo": int(ts["timestamp_to"]),
            "segments": segments,
        }
    return surah_num, {
        "audioUrl": audio_file["audio_url"],
        "verseTimings": verse_timings,
    }


def fetch_page_verses(page_num: int):
    verses = []
    page = 1
    while True:
        url = (
            f"{BASE_API}/verses/by_page/{page_num}"
            f"?words=true&word_fields=text_uthmani,line_number,page_number"
            f"&per_page=50&page={page}"
        )
        data = fetch_json(url)
        verses.extend(data.get("verses", []))
        pagination = data.get("pagination", {})
        total_pages = pagination.get("total_pages", 1)
        if page >= total_pages:
            break
        page += 1
    return page_num, verses


def get_audio_sources(surah_num: int, remote_url: str):
    if surah_num == 1:
        return {
            "audioSrc": "./audio/001-alafasy.mp3",
            "fallbackAudioSrc": remote_url,
        }
    return {
        "audioSrc": remote_url,
        "fallbackAudioSrc": remote_url,
    }


def main():
    os.makedirs(PAGES_DIR, exist_ok=True)
    t0 = time.time()

    print("1/4 Fetching chapters & juz metadata...")
    chapters_raw = fetch_json(f"{BASE_API}/chapters?language=en")["chapters"]
    juzs_raw = fetch_json(f"{BASE_API}/juzs")["juzs"]

    surahs_meta = {}
    for ch in chapters_raw:
        sid = ch["id"]
        surahs_meta[sid] = {
            "id": sid,
            "nameSimple": ch["name_simple"],
            "nameArabic": ch["name_arabic"],
            "translatedName": ch.get("translated_name", {}).get("name", ""),
            "revelationPlace": ch["revelation_place"],
            "versesCount": ch["verses_count"],
            "bismillahPre": ch["bismillah_pre"],
            "pages": ch["pages"],
        }

    # Deduplicate juzs (API returns 30 juzs)
    juz_map = {}
    for j in juzs_raw:
        jnum = j["juz_number"]
        if jnum not in juz_map:
            juz_map[jnum] = {
                "juzNumber": jnum,
                "verseMapping": j.get("verse_mapping", {}),
                "versesCount": j.get("verses_count", 0),
            }

    print("2/4 Fetching reciter #7 word segments for all 114 surahs...")
    recitations = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        futures = [pool.submit(fetch_surah_recitation, s) for s in range(1, 115)]
        for fut in concurrent.futures.as_completed(futures):
            s_num, rec_data = fut.result()
            recitations[s_num] = rec_data
    print(f"    Fetched 114 surah recitations in {time.time() - t0:.1f}s")

    print("3/4 Fetching all 604 Mushaf pages...")
    t1 = time.time()
    pages_raw = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
        futures = [pool.submit(fetch_page_verses, p) for p in range(1, 605)]
        done_count = 0
        for fut in concurrent.futures.as_completed(futures):
            p_num, p_verses = fut.result()
            pages_raw[p_num] = p_verses
            done_count += 1
            if done_count % 100 == 0:
                print(f"    {done_count}/604 pages fetched...")
    print(f"    Fetched 604 pages in {time.time() - t1:.1f}s")

    print("4/4 Building compact page JSON files & meta.json...")
    pages_index = []
    missing_segments = 0
    total_words = 0

    for p_num in range(1, 605):
        raw_verses = pages_raw[p_num]
        if not raw_verses:
            raise RuntimeError(f"Page {p_num} has no verses!")

        juz_number = raw_verses[0]["juz_number"]
        hizb_number = raw_verses[0].get("hizb_number", 1)

        out_verses = []
        surah_segments_map = {}
        surah_order = []

        for v in raw_verses:
            vk = v["verse_key"]
            surah_num = int(vk.split(":")[0])
            verse_num = int(v["verse_number"])
            rec = recitations[surah_num]
            v_timing = rec["verseTimings"].get(vk)
            ts_from = v_timing["timestampFrom"] if v_timing else 0
            ts_to = v_timing["timestampTo"] if v_timing else 0
            seg_map = v_timing["segments"] if v_timing else {}

            if surah_num not in surah_segments_map:
                surah_segments_map[surah_num] = {
                    "surahNumber": surah_num,
                    "startMs": ts_from,
                    "endMs": ts_to,
                    **get_audio_sources(surah_num, rec["audioUrl"]),
                }
                surah_order.append(surah_num)
            else:
                surah_segments_map[surah_num]["startMs"] = min(
                    surah_segments_map[surah_num]["startMs"], ts_from
                )
                surah_segments_map[surah_num]["endMs"] = max(
                    surah_segments_map[surah_num]["endMs"], ts_to
                )

            out_words = []
            for w in v.get("words", []):
                pos = int(w["position"])
                char_type = w["char_type_name"]
                start_ms = None
                end_ms = None
                if char_type == "word":
                    total_words += 1
                    if pos in seg_map:
                        start_ms, end_ms = seg_map[pos]
                    else:
                        missing_segments += 1
                tr = (w.get("translation") or {}).get("text") or ""
                tl = (w.get("transliteration") or {}).get("text") or ""
                out_words.append({
                    "id": w["id"],
                    "verseKey": vk,
                    "verseNumber": verse_num,
                    "surahNumber": surah_num,
                    "position": pos,
                    "charType": char_type,
                    "lineNumber": w["line_number"],
                    "textUthmani": w["text_uthmani"],
                    "translation": tr,
                    "transliteration": tl,
                    "startMs": start_ms,
                    "endMs": end_ms,
                })

            out_verses.append({
                "verseKey": vk,
                "surahNumber": surah_num,
                "verseNumber": verse_num,
                "timestampFrom": ts_from,
                "timestampTo": ts_to,
                "words": out_words,
            })

        # Compute surah headers that start on this page
        surah_headers = []
        for v in out_verses:
            if v["verseNumber"] == 1:
                s_id = v["surahNumber"]
                s_meta = surahs_meta[s_id]
                first_word_line = min(w["lineNumber"] for w in v["words"])
                surah_headers.append({
                    "surahNumber": s_id,
                    "nameSimple": s_meta["nameSimple"],
                    "nameArabic": s_meta["nameArabic"],
                    "revelationPlace": s_meta["revelationPlace"],
                    "versesCount": s_meta["versesCount"],
                    "bismillahPre": s_meta["bismillahPre"],
                    "firstVerseLine": first_word_line,
                })

        primary_surah = surah_order[0]
        primary_meta = surahs_meta[primary_surah]
        segments_list = [surah_segments_map[s] for s in surah_order]

        page_obj = {
            "pageNumber": p_num,
            "juzNumber": juz_number,
            "hizbNumber": hizb_number,
            "surahNumber": primary_surah,
            "surahNameArabic": primary_meta["nameArabic"],
            "surahNameEnglish": primary_meta["nameSimple"],
            "surahsOnPage": surah_order,
            "surahHeaders": surah_headers,
            "reciter": RECITER_INFO,
            "audioSegments": segments_list,
            "verses": out_verses,
        }

        with open(os.path.join(PAGES_DIR, f"{p_num}.json"), "w", encoding="utf-8") as f:
            json.dump(page_obj, f, ensure_ascii=False, separators=(",", ":"))

        pages_index.append({
            "page": p_num,
            "juz": juz_number,
            "surah": primary_surah,
            "surahs": surah_order,
            "firstVerse": out_verses[0]["verseKey"],
            "lastVerse": out_verses[-1]["verseKey"],
        })

    # Add startPage to each juz
    juz_start_pages = {}
    for pi in pages_index:
        j = pi["juz"]
        if j not in juz_start_pages:
            juz_start_pages[j] = pi["page"]

    juzs_list = []
    for jnum in sorted(juz_map.keys()):
        item = juz_map[jnum]
        item["startPage"] = juz_start_pages.get(jnum, 1)
        juzs_list.append(item)

    meta_obj = {
        "totalPages": 604,
        "reciter": RECITER_INFO,
        "surahs": [surahs_meta[i] for i in range(1, 115)],
        "juzs": juzs_list,
        "pagesIndex": pages_index,
    }
    with open(os.path.join(OUT_DIR, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta_obj, f, ensure_ascii=False, separators=(",", ":"))

    print(
        f"Done in {time.time() - t0:.1f}s! "
        f"Generated 604 pages + meta.json. Total words: {total_words}, missing segments: {missing_segments}."
    )


if __name__ == "__main__":
    main()
