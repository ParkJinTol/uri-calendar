// 우리 달력 일정 알림 보내기
// GitHub Actions가 5분마다 실행해요. 지난 실행 이후 알림 시각이 된 일정을 찾아 등록된 폰에 보내요.
// 다른 멤버가 새로 등록한 일정도 같은 달력방의 나머지 멤버 폰에 "일정 추가" 알림으로 보내요.
// 로그는 공개 저장소에서 누구나 볼 수 있으니 일정 내용은 절대 출력하지 않아요 (개수만 출력).
// 키 없는 연결(Workload Identity)을 지원하는 구글 공식 라이브러리를 써요
import { Firestore } from "@google-cloud/firestore";
import { GoogleAuth } from "google-auth-library";

const PROJECT = "woodybori";
const db = new Firestore({ projectId: PROJECT });
const gauth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/firebase.messaging"] });
async function sendPush(message) {
  const client = await gauth.getClient();
  const { token } = await client.getAccessToken();
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${PROJECT}/messages:send`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ message })
  });
  if (res.ok) return;
  const body = await res.json().catch(() => ({}));
  const err = new Error("fcm");
  err.status = res.status;
  err.code = body?.error?.details?.find(d => d.errorCode)?.errorCode || body?.error?.status || String(res.status);
  throw err;
}

const KST = 9 * 60 * 60e3;              // 한국은 서머타임이 없어 항상 UTC+9
const MIN = 60e3, DAY = 1440 * MIN;
const APP = "https://parkjintol.github.io/uri-calendar/";
const now = Date.now();

const pad = n => String(n).padStart(2, "0");
const kstDate = ms => { const d = new Date(ms + KST); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
const startMs = (date, time) => {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = (time || "09:00").split(":").map(Number);   // 종일 일정은 오전 9시 기준
  return Date.UTC(y, m - 1, d, hh, mm) - KST;
};
const parse = s => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
// 음력 (앱과 같은 규칙: 윤달은 평달로, 30일이 없는 해는 29일로)
const LUNAR = new Intl.DateTimeFormat("ko-KR-u-ca-dangi", { month: "numeric", day: "numeric", timeZone: "UTC" });
const lunarOf = day => { const [y, m, d] = day.split("-").map(Number); const p = LUNAR.formatToParts(new Date(Date.UTC(y, m - 1, d, 12))); const mt = p.find(x => x.type === "month").value; return { m: parseInt(mt.replace(/\D/g, ""), 10), d: parseInt(p.find(x => x.type === "day").value, 10), leap: /윤/.test(mt) }; };
const nextDay = day => kstDate(Date.UTC(...day.split("-").map((v, i) => i === 1 ? v - 1 : +v)) - KST + DAY + 12 * 3600e3);
function lunarMatch(e, day, monthly) {
  const a = lunarOf(e.date), b = lunarOf(day);
  if (!monthly && (b.leap || b.m !== a.m)) return false;
  if (b.d === a.d) return true;
  return a.d === 30 && b.d === 29 && lunarOf(nextDay(day)).d === 1;
}
// 앱과 같은 반복 규칙 (그 달에 없는 날짜는 마지막 날로)
function occursOn(e, day) {
  if (!e.date || day < e.date) return false;
  if (e.date === day) return true;
  const a = parse(e.date), b = parse(day);
  if (e.repeat === "weekly") return a.getUTCDay() === b.getUTCDay();
  if (e.repeat === "lunar") return lunarMatch(e, day, false);
  if (e.repeat === "lunarMonthly") return lunarMatch(e, day, true);
  const last = new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth() + 1, 0)).getUTCDate();
  const t = Math.min(a.getUTCDate(), last);
  if (e.repeat === "monthly") return t === b.getUTCDate();
  if (e.repeat === "yearly") return a.getUTCMonth() === b.getUTCMonth() && t === b.getUTCDate();
  return false;
}
function occurrencesBetween(e, lo, hi) {      // 시작 시각이 (lo, hi] 안에 드는 회차
  const out = [];
  for (let t = lo - DAY; t <= hi + DAY; t += DAY) {
    const day = kstDate(t);
    if (!occursOn(e, day)) continue;
    const s = startMs(day, e.time);
    if (s > lo && s <= hi && !out.includes(s)) out.push(s);
  }
  return out;
}
function whenText(start, allDay) {
  const diff = Math.round((start - now) / MIN);
  const d = new Date(start + KST);
  const hm = allDay ? "종일" : `${d.getUTCHours()}:${pad(d.getUTCMinutes())}`;
  const day = kstDate(start), today = kstDate(now), tomorrow = kstDate(now + DAY);
  const dayWord = day === today ? "오늘" : day === tomorrow ? "내일" : `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일`;
  if (allDay) return diff >= 1440 || day !== today ? `${dayWord} 일정이에요 (${Math.max(1, Math.round(diff / 1440))}일 남음)` : "오늘 일정이에요";
  if (diff <= 0) return diff > -60 ? `지금 시작해요 (${hm})` : `${dayWord} ${hm} 일정이에요`;
  if (diff < 60) return `${diff}분 후 시작해요 (${dayWord} ${hm})`;
  if (diff < 1440) return `${Math.floor(diff / 60)}시간${diff % 60 ? ` ${diff % 60}분` : ""} 후 시작해요 (${dayWord} ${hm})`;
  return `${dayWord} ${hm} 일정이에요`;
}

const metaRef = db.doc("meta/notifier");
const meta = (await metaRef.get()).data() || {};
// 지난 실행 이후만 확인. 서버가 오래 멈췄다가 돌아와도 3시간 이전 알림은 보내지 않아요.
const from = Math.max(meta.lastRun || now - 10 * MIN, now - 180 * MIN);

// 달력방마다 일정을 확인하고, 그 방 멤버(이메일)의 폰에만 보내요
const migrated = (await db.doc("meta/migrated").get()).exists;
const groups = [];   // { events, members: Set|null }
for (const room of (await db.collection("rooms").get()).docs) {
  const members = new Set((room.get("members") || []).map(m => String(m).toLowerCase()));
  const evs = (await room.ref.collection("events").get()).docs.map(d => ({ id: d.id, ...d.data() }));
  groups.push({ events: evs, members, names: room.get("names") || {} });
}
// 예전 구조를 아직 옮기기 전이면 예전 일정도 (예전처럼 모든 폰에) 보내요
if (!migrated) groups.push({ events: (await db.collection("events").get()).docs.map(d => ({ id: d.id, ...d.data() })), members: null });

const due = [];
let checked = 0, added = 0;
const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
function dateText(e) {
  const [y, m, d] = e.date.split("-").map(Number);
  const w = WEEK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const rep = { weekly: " · 매주", monthly: " · 매월", yearly: " · 매년", lunar: " · 매년 음력", lunarMonthly: " · 매달 음력" }[e.repeat] || "";
  let range = "";
  if (e.endDate && e.endDate > e.date) {   // 여러 날 일정
    const [, m2, d2] = e.endDate.split("-").map(Number);
    const w2 = WEEK[new Date(Date.UTC(...e.endDate.split("-").map((v, i) => i === 1 ? v - 1 : +v))).getUTCDay()];
    range = ` ~ ${m2}월 ${d2}일(${w2})`;
  }
  const tt = e.time ? (e.timeEnd ? `${e.time}~${e.timeEnd}` : e.time) : (range ? "" : "종일");
  return `${m}월 ${d}일(${w})${range} ${tt}`.trim() + rep;
}
for (const g of groups) for (const e of g.events) {
  checked++;
  // 다른 사람이 새로 등록한 일정 → 같은 달력방의 나머지 멤버에게 "일정 추가" 알림
  const created = e.createdAt?.toMillis ? e.createdAt.toMillis() : 0;
  if (g.members && created > from && created <= now && e.date) {
    const by = String(e.byEmail || "").toLowerCase();
    const who = e.byName || g.names[by] || "상대방";
    due.push({ title: `${who}님이 일정을 추가했어요`, body: `${dateText(e)} · ${e.title || "일정"}`, tag: `add-${e.id}`, members: g.members, skipUid: e.byUid || "", skipEmail: by });
    added++;
  }
  const rems = Array.isArray(e.reminders) ? e.reminders.filter(n => Number.isFinite(n) && n >= 0) : [];
  for (const r of rems) {
    for (const s of occurrencesBetween(e, from + r * MIN, now + r * MIN)) {
      due.push({ title: e.title || "일정", body: whenText(s, !e.time), tag: `${e.id}-${s}-${r}`, members: g.members });
    }
  }
}

let sent = 0, removed = 0;
if (due.length) {
  const devices = (await db.collection("devices").get()).docs;
  const gone = new Set();
  for (const n of due) {
    for (const dev of devices) {
      const token = dev.get("token");
      if (!token || gone.has(dev.id)) continue;
      const email = String(dev.get("email") || "").toLowerCase();
      if (n.members && !n.members.has(email)) continue;      // 그 달력방 멤버가 아닌 폰에는 보내지 않아요
      if ((n.skipUid && dev.get("uid") === n.skipUid) || (n.skipEmail && email === n.skipEmail)) continue;   // 등록한 본인 폰에는 보내지 않아요
      try {
        await sendPush({
          token,
          webpush: {
            notification: { title: n.title, body: n.body, icon: `${APP}icons/icon-192.png`, badge: `${APP}icons/icon-192.png`, tag: n.tag },
            fcm_options: { link: APP }
          }
        });
        sent++;
      } catch (err) {
        const code = String(err?.code || "");
        if (code === "UNREGISTERED" || code === "INVALID_ARGUMENT" || err?.status === 404) {
          await dev.ref.delete(); removed++; gone.add(dev.id);   // 앱을 지웠거나 알림을 끈 기기
        } else console.log("send failed:", code);
      }
    }
  }
}
await metaRef.set({ lastRun: now }, { merge: true });
console.log(`checked ${checked} events in ${groups.length} groups, due ${due.length} (new ${added}), sent ${sent}, removed devices ${removed}`);
