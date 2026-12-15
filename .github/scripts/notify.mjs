// 부부대공 일정 알림 보내기
// cron-job.org가 1분마다 GitHub Actions를 실행해요. 지난 실행 이후 알림 시각이 된 일정을 찾아 등록된 폰에 보내요.
// 다른 멤버가 새로 등록한 일정도 같은 달력방의 나머지 멤버 폰에 "일정 추가" 알림으로 보내요.
// 로그는 공개 저장소에서 누구나 볼 수 있으니 일정 내용은 절대 출력하지 않아요 (개수만 출력).
// 키 없는 연결(Workload Identity)을 지원하는 구글 공식 라이브러리를 써요
import { Firestore } from "@google-cloud/firestore";
import { GoogleAuth } from "google-auth-library";
import { readFileSync } from "node:fs";
import { ruleHolidays } from "../../holidays-rules.js";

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

/* ---------- 읽기 횟수 줄이기 ----------
   1분마다 실행되므로 매번 모든 일정을 읽으면 Firebase 무료 한도(하루 5만 번)를 넘어요.
   그래서 일정 요약본을 문서 하나(notifier/cache — 앱에서는 읽을 수 없는 곳)에 저장해 두고,
   매번은 '지난번 이후 바뀐 일정'만 읽어서 요약본을 고쳐요. 1시간마다 한 번은 전부 다시 읽어요. */
const { Timestamp } = await import("@google-cloud/firestore");
const cacheRef = db.doc("notifier/cache");
const cache = (await cacheRef.get()).data() || {};
const HOUR = 60 * MIN;
const fullSync = !cache.syncedAt || now - cache.syncedAt > HOUR || cache.v !== 2;
const ms = v => (v?.toMillis ? v.toMillis() : 0);
const slim = (id, d) => ({ id, title: d.title || "", date: d.date || "", endDate: d.endDate || "", time: d.time || "", timeEnd: d.timeEnd || "",
  repeat: d.repeat || "none", reminders: Array.isArray(d.reminders) ? d.reminders : [], byUid: d.byUid || "", byEmail: d.byEmail || "", byName: d.byName || "",
  createdAt: ms(d.createdAt) });
let reads = 0, changedDocs = 0;
const roomsSnap = await db.collection("rooms").get(); reads += Math.max(1, roomsSnap.size);
const migrated = (await db.doc("meta/migrated").get()).exists; reads++;
const roomsCache = fullSync ? {} : (cache.rooms || {});
const syncFrom = Timestamp.fromMillis(Math.max(0, (cache.syncedAt || 0) - 2 * MIN));   // 2분 겹치게 읽어 놓치는 일 방지
const groups = [];   // { roomId, events, members: Set|null, names }
const cyDue = [];    // 주기 알림 (달력방 문서에 저장된 예측 요약만 보고 정해요 — 추가로 읽는 문서 없음)
const WD = ["일", "월", "화", "수", "목", "금", "토"];
const addD = (day, n) => kstDate(startMs(day, "12:00") + n * DAY);
const dDiff = (a, b) => Math.round((parse(b) - parse(a)) / DAY);
const mdw = day => { const d = parse(day); return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${WD[d.getUTCDay()]})`; };
// 기념일·D-day 알림 (달력방 설정 annivs + 처음 만난 날·아기 생일 — 추가로 읽는 문서 없음)
const isLeapY = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const sameMD = (a, b) => { const A = a.slice(5), B = b.slice(5); return A === B || (A === "02-29" && B === "02-28" && !isLeapY(Number(b.slice(0, 4)))); };
const anMile = n => (n % 100 === 0 && n <= 1000) || n % 1000 === 0;
function annivOn(a, day) {
  if (day < a.date) return "";
  if (a.type === "once") return day === a.date ? a.name : "";
  const k = Number(day.slice(0, 4)) - Number(a.date.slice(0, 4));
  if (a.type === "count") {
    if (k > 0 && sameMD(a.date, day)) return a.baby ? (k === 1 ? `${a.name} 돌` : `${a.name} ${k}번째 생일`) : `${a.name} ${k}주년`;
    const n = dDiff(a.date, day) + 1;
    return anMile(n) || (a.baby && n === 50) ? `${a.name} ${n}일` : "";
  }
  if (a.lunar ? !(day === a.date || lunarMatch({ date: a.date }, day, false)) : !sameMD(a.date, day)) return "";
  return a.years && k > 0 ? `${a.name} ${k}주년` : a.name;
}
function annivAlerts(roomId, st, members) {
  if (!st) return;
  const today = kstDate(now), ba = Number(st.builtinAlert ?? 1);
  const items = (Array.isArray(st.annivs) ? st.annivs : []).filter(a => a && a.name && /^\d{4}-\d{2}-\d{2}$/.test(a.date || ""));
  if (st.metDate) items.push({ id: "met", name: "우리", date: st.metDate, type: "count", years: true, alert: ba });
  if (st.babyBirth) { const bn = st.babyName || "아기"; items.push(st.babyBirth > today ? { id: "baby", name: `${bn} 출산 예정일`, date: st.babyBirth, type: "once", alert: ba } : { id: "baby", name: bn, date: st.babyBirth, type: "count", baby: true, alert: ba }); }
  const t = startMs(today, "09:00");
  if (!(t > from && t <= now)) return;   // 하루 한 번, 오전 9시 실행에서만
  for (const a of items) {
    const b = Number(a.alert); if (!Number.isInteger(b) || b < 0 || b > 30) continue;
    const day = addD(today, b), label = annivOn(a, day); if (!label) continue;
    cyDue.push({ title: "🎉 기념일 알림", body: b === 0 ? `오늘은 ${label}이에요` : `${label}까지 ${b}일 남았어요 (${mdw(day)})`, tag: `an-${roomId}-${a.id}-${day}`, members });
  }
}
function cycleAlerts(roomId, settings, members) {
  const cy = settings?.cyNoti;
  if (!cy || !cy.on || !/^\d{4}-\d{2}-\d{2}$/.test(cy.next || "") || !(cy.len >= 15 && cy.len <= 60)) return;
  const today = kstDate(now);
  let n = cy.next; for (let i = 0; i < 60 && dDiff(n, today) > 7; i++) n = addD(n, cy.len);   // 기록이 끊겨도 다음 주기로 이어서 알려요
  const to = cy.to === "owner" && cy.owner ? new Set([String(cy.owner).toLowerCase()]) : members;
  for (const s of [n, addD(n, cy.len)]) {
    const list = [];
    if (Number.isInteger(cy.before) && cy.before >= 0 && cy.before <= 14)
      list.push({ day: addD(s, -cy.before), k: "p", body: cy.before === 0 ? `🌸 오늘은 생리 예정일이에요 (${mdw(s)})` : `🌸 생리 예정일이 ${cy.before}일 남았어요 (${mdw(s)})` });
    if (cy.ovul) {
      const ov = addD(s, -14);
      list.push({ day: addD(ov, -5), k: "f", body: `🌱 오늘부터 가임기예요 (배란 예정 ${mdw(ov)})` });
      list.push({ day: ov, k: "o", body: "🌱 오늘은 배란 예정일이에요" });
    }
    for (const a of list) { const t = startMs(a.day, "09:00"); if (t > from && t <= now) cyDue.push({ title: "주기 알림", body: a.body, tag: `cy-${roomId}-${a.day}-${a.k}`, members: to }); }
  }
}

/* ===== 생활 기능 알림 (모두 달력방 설정만 보고 정해요. 피임약만 그 시각에 오늘 기록 1건을 확인) ===== */
let HOLJSON = {};
try { HOLJSON = JSON.parse(readFileSync("holidays.json", "utf8")).days || {}; } catch {}
const holCache = new Map();
function holidayOf(day) {
  const y = Number(day.slice(0, 4));
  if (!holCache.has(y)) { const m = { ...ruleHolidays(y, lunarOf) }; for (const [d, n] of Object.entries(HOLJSON)) if (d.startsWith(y + "-")) m[d] = n; holCache.set(y, m); }
  return holCache.get(y)[day] || "";
}
const VAXM = [["BCG(결핵)", 0], ["B형간염 1차", 0], ["B형간염 2차", 1], ["B형간염 3차", 6], ["DTaP·폴리오·Hib·폐렴구균·로타 1차", 2, ["dtap1", "ipv1", "hib1", "pcv1", "rota1"]],
  ["DTaP·폴리오·Hib·폐렴구균·로타 2차", 4, ["dtap2", "ipv2", "hib2", "pcv2", "rota2"]], ["DTaP·폴리오·Hib·폐렴구균·로타 3차", 6, ["dtap3", "ipv3", "hib3", "pcv3", "rota3"]],
  ["Hib·폐렴구균 4차, MMR·수두·A형간염·일본뇌염 1차", 12, ["hib4", "pcv4", "mmr1", "var", "hepa1", "je1"]], ["일본뇌염 2차", 13, ["je2"]], ["DTaP 4차", 15, ["dtap4"]],
  ["A형간염 2차", 18, ["hepa2"]], ["일본뇌염 3차", 24, ["je3"]], ["DTaP 5차·폴리오 4차·MMR 2차", 48, ["dtap5", "ipv4", "mmr2"]], ["일본뇌염 4차", 72, ["je4"]], ["Tdap", 132, ["tdap"]], ["일본뇌염 5차·HPV", 144, ["je5", "hpv"]]];
const VAXID = { "BCG(결핵)": ["bcg"], "B형간염 1차": ["hepb1"], "B형간염 2차": ["hepb2"], "B형간염 3차": ["hepb3"] };
function addMonthsK(day, n) { const [y, m, d] = day.split("-").map(Number); const t = new Date(Date.UTC(y, m - 1 + n, 1)); const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`; }
function vaxDueOn(st, day) {
  if (!st.vaxOn || !st.babyBirth) return [];
  const done = new Set(Array.isArray(st.vaxDone) ? st.vaxDone : []);
  return VAXM.filter(([name, m, ids]) => addMonthsK(st.babyBirth, m) === day && (ids || VAXID[name]).some(id => !done.has(id))).map(v => v[0]);
}
function billDayK(b, ym) { const [y, m] = ym.split("-").map(Number), last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return `${ym}-${pad(Math.min(Number(b.day) || 1, last))}`; }
const inWin = t => t > from && t <= now;
async function lifeAlerts(room, members, events) {
  const st = room.get("settings") || {}, today = kstDate(now), tomorrow = addD(today, 1);
  const nicks = room.get("nicks") || {}, names = room.get("names") || {};
  const who = e => nicks[e] || names[e] || "";
  const chores = (Array.isArray(st.chores) ? st.chores : []).filter(c => (c.days || []).includes(parse(today).getUTCDay()));
  const bills = Array.isArray(st.bills) ? st.bills : [];
  // 아침 요약 (사람마다: 내 당번은 "내 당번"으로)
  if (st.morningOn && /^\d\d:\d\d$/.test(st.morningTime || "") && inWin(startMs(today, st.morningTime))) {
    const evs = events.filter(e => occursOn(e, today)).sort((a, b) => (a.time || "").localeCompare(b.time || ""));
    const parts = [];
    const hol = holidayOf(today); if (hol) parts.push(`🇰🇷 ${hol}`);
    for (const a of [...(Array.isArray(st.annivs) ? st.annivs : []), ...(st.metDate ? [{ name: "우리", date: st.metDate, type: "count", years: true }] : []), ...(st.babyBirth && st.babyBirth <= today ? [{ name: st.babyName || "아기", date: st.babyBirth, type: "count", baby: true }] : [])]) {
      const l = a && a.name && /^\d{4}-\d{2}-\d{2}$/.test(a.date || "") ? annivOn(a, today) : ""; if (l) parts.push(`🎉 ${l}`);
    }
    parts.push(evs.length ? `📅 일정 ${evs.length}개: ${evs.slice(0, 3).map(e => (e.time ? e.time + " " : "") + e.title).join(", ")}${evs.length > 3 ? " 외" : ""}` : "📅 오늘 일정 없음");
    for (const b of bills) { if (billDayK(b, today.slice(0, 7)) === today) parts.push(`💳 오늘 ${b.name}`); else if (billDayK(b, tomorrow.slice(0, 7)) === tomorrow) parts.push(`💳 내일 ${b.name}`); }
    const vx = vaxDueOn(st, today); if (vx.length) parts.push(`💉 오늘 예방접종: ${vx.join(", ")}`);
    for (const m of members) {
      const mine = chores.filter(c => !c.who || c.who === m).map(c => c.name), others = chores.filter(c => c.who && c.who !== m).map(c => `${c.name}(${who(c.who) || "상대"})`);
      const ch = [mine.length && `🧹 내 당번: ${mine.join(", ")}`, others.length && `🧹 ${others.join(", ")}`].filter(Boolean);
      cyDue.push({ title: "☀️ 오늘의 부부대공", body: [...parts, ...ch].join(" · ").slice(0, 240), tag: `am-${room.id}-${today}`, members: new Set([m]) });
    }
  } else if (!st.morningOn && chores.length && inWin(startMs(today, "09:00"))) {
    for (const c of chores) cyDue.push({ title: "🧹 오늘의 집안일", body: `오늘은 ${c.name} 하는 날이에요${c.who ? ` (${who(c.who) || "담당"} 당번)` : ""}`, tag: `ch-${room.id}-${c.id}-${today}`, members: c.who ? new Set([String(c.who).toLowerCase()]) : members });
  }
  // 고정비: 하루 전 오전 9시
  if (inWin(startMs(today, "09:00"))) for (const b of bills) if (billDayK(b, tomorrow.slice(0, 7)) === tomorrow)
    cyDue.push({ title: "💳 고정비 알림", body: `내일은 ${b.name} 내는 날이에요${b.amount ? ` (${Number(b.amount).toLocaleString("ko-KR")}원)` : ""}`, tag: `bill-${room.id}-${b.id}-${tomorrow}`, members });
  // 예방접종: 하루 전 오전 9시
  if (inWin(startMs(today, "09:00"))) { const vx = vaxDueOn(st, tomorrow); if (vx.length) cyDue.push({ title: "💉 예방접종 알림", body: `내일(${mdw(tomorrow)})은 ${st.babyName || "아기"} ${vx.join(", ")} 권장일이에요. 소아과 예약을 확인해 보세요.`, tag: `vax-${room.id}-${tomorrow}`, members }); }
  // 다음 수유: 마지막 수유 + N시간 (타이머로 수유 중이면 보내지 않아요)
  const every = Number(st.feedEvery) || 0, lf = String(st.lastFeedAt || "");
  if (every > 0 && /^\d{4}-\d{2}-\d{2}T\d\d:\d\d$/.test(lf) && !(st.timer && st.timer.type === "feed")) {
    const t = startMs(lf.slice(0, 10), lf.slice(11)) + every * 3600e3;
    if (inWin(t)) cyDue.push({ title: "🍼 수유 시간이에요", body: `마지막 수유(${lf.slice(11)}) 뒤 ${every % 1 ? `${Math.floor(every)}시간 30분` : `${every}시간`}이 지났어요`, tag: `feed-${room.id}-${lf}`, members });
  }
  // 피임약: 정한 시각, 그리고 2시간 뒤에도 기록이 없으면 한 번 더 (주기 주인에게만)
  if (st.pillOn && /^\d\d:\d\d$/.test(st.pillTime || "")) {
    const t1 = startMs(today, st.pillTime), t2 = t1 + 120 * MIN;
    if (inWin(t1) || inWin(t2)) {
      const taken = (await room.ref.collection("pills").doc(today).get()).exists; reads++;
      if (!taken) {
        const to = st.cycleOwner ? new Set([String(st.cycleOwner).toLowerCase()]) : members;
        cyDue.push({ title: "💊 피임약 알림", body: inWin(t1) ? "오늘 피임약 드셨나요? 드셨으면 주기 탭에서 체크해 주세요." : "아직 오늘 피임약 기록이 없어요. 잊지 마세요!", tag: `pill-${room.id}-${today}-${inWin(t1) ? 1 : 2}`, members: to });
      }
    }
  }
}

const newIds = new Set();   // 이번에 새로 들어오거나 바뀐 일정
for (const room of roomsSnap.docs) {
  const members = new Set((room.get("members") || []).map(m => String(m).toLowerCase()));
  const map = { ...(roomsCache[room.id] || {}) };
  const q = fullSync ? room.ref.collection("events") : room.ref.collection("events").where("updatedAt", ">", syncFrom);
  const snap = await q.get(); reads += Math.max(1, snap.size);
  if (fullSync) for (const k of Object.keys(map)) delete map[k];
  for (const d of snap.docs) { map[d.id] = slim(d.id, d.data()); newIds.add(d.id); changedDocs++; }
  roomsCache[room.id] = map;
  groups.push({ roomId: room.id, events: Object.values(map), members, names: room.get("names") || {}, nicks: room.get("nicks") || {} });
  cycleAlerts(room.id, room.get("settings"), members);
  annivAlerts(room.id, room.get("settings"), members);
  await lifeAlerts(room, members, Object.values(map));
  // 관계 기록 피드백: 파트너를 정한 달력방만, 지난 실행 이후 새로 온 피드백만 읽어요 (내용은 알림에 넣지 않아요)
  const rs = room.get("settings") || {};
  if (rs.cycleOn && rs.cyPartner) {
    const fq = await room.ref.collection("intimacy").where("fbAt", ">", Timestamp.fromMillis(from)).get(); reads += Math.max(1, fq.size);
    for (const d of fq.docs) {
      const by = String(d.get("fbBy") || "").toLowerCase(), at = ms(d.get("fbAt"));
      if (!by || at > now) continue;
      const to = new Set((d.get("who") || []).map(x => String(x).toLowerCase()).filter(x => x !== by));
      const nick = (room.get("nicks") || {})[by] || (room.get("names") || {})[by] || "상대방";
      cyDue.push({ title: "💌 피드백이 도착했어요", body: `${nick}님이 마음을 남겼어요. 부부대공 주기 탭에서 확인해 보세요.`, tag: `fb-${d.id}-${at}`, members: to });
    }
  }
}
for (const k of Object.keys(roomsCache)) if (!roomsSnap.docs.some(r => r.id === k)) delete roomsCache[k];   // 없어진 달력방
// 예전 구조를 아직 옮기기 전이면 예전 일정도 (예전처럼 모든 폰에) 보내요
if (!migrated) { const ls = await db.collection("events").get(); reads += Math.max(1, ls.size); groups.push({ events: ls.docs.map(d => slim(d.id, d.data())), members: null, legacy: true }); }
if (fullSync || changedDocs) await cacheRef.set({ v: 2, syncedAt: now, rooms: roomsCache });
else await cacheRef.set({ syncedAt: now }, { merge: true });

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
  const created = typeof e.createdAt === "number" ? e.createdAt : ms(e.createdAt);
  if (g.members && created > from && created <= now && e.date) {
    const by = String(e.byEmail || "").toLowerCase();
    const who = (g.nicks || {})[by] || e.byName || g.names[by] || "상대방";   // 달력방에서 정한 닉네임을 먼저 써요
    due.push({ title: `${who}님이 일정을 추가했어요`, body: `${dateText(e)} · ${e.title || "일정"}`, tag: `add-${e.id}`, members: g.members, skipUid: e.byUid || "", skipEmail: by });
    added++;
  }
  const rems = Array.isArray(e.reminders) ? e.reminders.filter(n => Number.isFinite(n) && n >= 0) : [];
  for (const r of rems) {
    for (const s of occurrencesBetween(e, from + r * MIN, now + r * MIN)) {
      due.push({ title: e.title || "일정", body: whenText(s, !e.time), tag: `${e.id}-${s}-${r}`, members: g.members, check: g.roomId && !newIds.has(e.id) ? `rooms/${g.roomId}/events/${e.id}` : "" });
    }
  }
}

due.push(...cyDue);
// 설정 탭의 "알림 시험 보내기": 그 폰에만 진짜 서버 알림을 보내요 (요청이 없으면 읽기 1번)
const testSnap = await db.collection("devices").where("testAt", ">", Timestamp.fromMillis(from)).get(); reads += Math.max(1, testSnap.size);
const testIds = new Set(testSnap.docs.filter(d => ms(d.get("testAt")) <= now).map(d => d.id));
if (testIds.size) due.push({ title: "부부대공 알림 시험", body: "✅ 알림이 잘 도착했어요. 일정 알림도 이렇게 와요.", tag: `test-${now}`, devIds: testIds });
// 요약본에 남아 있지만 그사이 지워진 일정이면 알림을 보내지 않아요 (보내기 직전에 한 번 확인)
for (const n of due) if (n.check) { reads++; if (!(await db.doc(n.check).get()).exists) n.skip = true; }
let sent = 0, removed = 0;
if (due.some(n => !n.skip)) {
  const devices = (await db.collection("devices").get()).docs;
  reads += Math.max(1, devices.length);
  const gone = new Set();
  for (const n of due) {
    if (n.skip) continue;
    for (const dev of devices) {
      const token = dev.get("token");
      if (!token || gone.has(dev.id)) continue;
      const email = String(dev.get("email") || "").toLowerCase();
      if (n.devIds && !n.devIds.has(dev.id)) continue;
      if (n.members && !n.members.has(email)) continue;      // 그 달력방 멤버가 아닌 폰에는 보내지 않아요
      if ((n.skipUid && dev.get("uid") === n.skipUid) || (n.skipEmail && email === n.skipEmail)) continue;   // 등록한 본인 폰에는 보내지 않아요
      try {
        await sendPush({
          token,
          webpush: {
            // Urgency high: 안드로이드 절전(Doze) 중에도 바로 깨워서 보여 줘요. TTL: 폰이 꺼져 있어도 하루 동안은 기다렸다 전달해요
            headers: { Urgency: "high", TTL: "86400" },
            notification: { title: n.title, body: n.body, icon: `${APP}icons/icon-192.png`, badge: `${APP}icons/icon-192.png`, tag: n.tag, requireInteraction: false, renotify: true },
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
if (process.env.DIAG) {
  const devs = (await db.collection("devices").get()).docs;
  const mask = e => e ? e.replace(/^(.{2}).*(@.*)$/, "$1***$2") : "(없음)";
  console.log(`DIAG devices ${devs.length}`);
  for (const d of devs) { const ua = String(d.get("ua") || ""); console.log(`DIAG dev ${mask(d.get("email"))} updated ${new Date(ms(d.get("updatedAt"))).toISOString()} ${/iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : "PC"} ${/wv\)|; wv/.test(ua) ? "webview" : ""} ${ua.match(/(Chrome|CriOS|Version)\/[\d.]+/)?.[0] || ""}`); }
  for (const g of groups) { const up = g.events.filter(e => (e.reminders || []).length).length; console.log(`DIAG room ${g.roomId} members ${g.members ? [...g.members].map(mask).join(",") : "-"} events ${g.events.length} withReminders ${up}`); }
}
await metaRef.set({ lastRun: now }, { merge: true });
console.log(`checked ${checked} events in ${groups.length} groups (${fullSync ? "full" : "changes " + changedDocs}), reads ~${reads + 3}, due ${due.length} (new ${added}, cycle ${cyDue.length}), sent ${sent}, removed devices ${removed}`);
