// 구글 캘린더(iCal 주소) 일정을 1시간마다 받아서 달력방의 external 컬렉션에 넣어요.
// 앱은 읽기만 해요. 로그는 공개되므로 일정 제목·주소는 절대 출력하지 않아요 (개수만).
import { Firestore } from "@google-cloud/firestore";
import ical from "node-ical";
import { createHash } from "node:crypto";

const db = new Firestore({ projectId: "woodybori" });
const KST = 9 * 3600e3, DAY = 86400e3, now = Date.now();
const pad = n => String(n).padStart(2, "0");
const kDate = ms => { const d = new Date(ms + KST); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
const kTime = ms => { const d = new Date(ms + KST); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const LO = now - 31 * DAY, HI = now + 186 * DAY, MAX = 800;

function pushEv(out, ev, startMs, endMs) {
  const allDay = ev.datetype === "date" || ev.start?.dateOnly;
  let d, e, tm = "", te = "";
  if (allDay) {   // 종일 일정은 날짜 그대로 (끝 날짜는 다음 날 0시라 하루 빼요)
    const s = new Date(startMs), en = new Date(endMs || startMs + DAY);
    d = `${s.getFullYear()}-${pad(s.getMonth() + 1)}-${pad(s.getDate())}`;
    const last = new Date(en.getTime() - DAY);
    e = `${last.getFullYear()}-${pad(last.getMonth() + 1)}-${pad(last.getDate())}`;
  } else { d = kDate(startMs); e = kDate(Math.max(startMs, (endMs || startMs) - 1)); tm = kTime(startMs); te = endMs ? kTime(endMs) : ""; }
  out.push({ t: String(ev.summary?.val ?? ev.summary ?? "일정").slice(0, 80), d, e: e > d ? e : "", tm, te });
}
async function load(url) {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { "User-Agent": "bubudaegong-calendar" } });
    if (!res.ok) throw new Error(`주소에서 ${res.status} 응답`);
    const text = await res.text();
    if (!/BEGIN:VCALENDAR/.test(text)) throw new Error("iCal 형식이 아니에요");
    const data = ical.sync.parseICS(text), out = [];
    for (const ev of Object.values(data)) {
      if (ev.type !== "VEVENT" || !ev.start) continue;
      const dur = ev.end ? ev.end - ev.start : 0;
      if (ev.rrule) {
        const ex = new Set(Object.values(ev.exdate || {}).map(x => +new Date(x)));
        // 실행 환경에 따라 rrule 이 현지 시각을 UTC 처럼 돌려줄 때가 있어, 첫 회차와 실제 시작 시각의 차이만큼 맞춰요
        const first = ev.rrule.after(new Date(+ev.start - 14 * 3600e3), true);
        const shift = first ? +first - +ev.start : 0;
        for (const raw of ev.rrule.between(new Date(LO + shift), new Date(HI + shift), true)) {
          const occ = new Date(+raw - shift);
          if (ex.has(+occ)) continue;
          const over = ev.recurrences && Object.values(ev.recurrences).find(r => +new Date(r.recurrenceid) === +occ);
          if (over) { if (over.status !== "CANCELLED") pushEv(out, over, +over.start, over.end ? +over.end : 0); continue; }
          pushEv(out, ev, +occ, dur ? +occ + dur : 0);
        }
      } else if (+ev.start <= HI && +(ev.end || ev.start) >= LO && ev.status !== "CANCELLED") pushEv(out, ev, +ev.start, ev.end ? +ev.end : 0);
      if (out.length > MAX * 2) break;
    }
    out.sort((a, b) => (a.d + a.tm).localeCompare(b.d + b.tm));
    return out.slice(0, MAX);
  } finally { clearTimeout(timer); }
}

let feeds = 0, total = 0, fails = 0;
for (const room of (await db.collection("rooms").get()).docs) {
  const map = (room.get("settings") || {}).icsFeeds || {};
  const col = room.ref.collection("external"), keep = new Set();
  for (const [email, url] of Object.entries(map)) {
    if (!/^https:\/\//.test(url || "")) continue;
    const id = createHash("sha1").update(String(email).toLowerCase()).digest("hex").slice(0, 16); keep.add(id); feeds++;
    try { const events = await load(url); total += events.length; await col.doc(id).set({ email: String(email).toLowerCase(), ok: true, err: "", at: now, events }); }
    catch (e) { fails++; await col.doc(id).set({ email: String(email).toLowerCase(), ok: false, err: String(e?.name === "AbortError" ? "응답이 너무 느려요" : e?.message || e).slice(0, 80), at: now }, { merge: true }); }
  }
  for (const d of (await col.get()).docs) if (!keep.has(d.id)) await d.ref.delete();   // 연결 끊은 캘린더 정리
}
console.log(`feeds ${feeds}, events ${total}, failed ${fails}`);
