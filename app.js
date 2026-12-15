import { firebaseConfig } from "./firebase-config.js";
import { ruleHolidays } from "./holidays-rules.js";

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = n => String(n).padStart(2, "0");
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = s => { const [y, m, d] = String(s || "").split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
const dayDiff = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);
const DOW = ["일", "월", "화", "수", "목", "금", "토"];
const nice = s => { const d = parse(s); return `${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`; };
const nowLocal = () => { const d = new Date(); return `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

const S = { store: null, events: [], settings: {}, logs: [], sel: ymd(new Date()), vy: 0, vm: 0, logDay: ymd(new Date()), started: false, unsubs: [], rooms: [], room: null, roomUnsub: null, setupMode: "create" };
{ const t = new Date(); S.vy = t.getFullYear(); S.vm = t.getMonth(); }

const TAGS = () => [
  { k: "together", c: "var(--t-together)", l: "함께" },
  { k: "a", c: "var(--t-a)", l: S.settings.labA || "남편" },
  { k: "b", c: "var(--t-b)", l: S.settings.labB || "아내" },
  { k: "baby", c: "var(--t-baby)", l: S.settings.babyName || "아기" }
];
const tagOf = k => TAGS().find(t => t.k === k) || TAGS()[0];
const REPEAT = { none: "", weekly: "매주", monthly: "매달", yearly: "매년", lunar: "매년 음력", lunarMonthly: "매달 음력" };

/* ---------- 음력 (브라우저에 들어 있는 한국 음력 달력 사용) ---------- */
let LUNAR_FMT = null;
try { LUNAR_FMT = new Intl.DateTimeFormat("ko-KR-u-ca-dangi", { year: "numeric", month: "numeric", day: "numeric", timeZone: "UTC" }); } catch {}
const lunarCache = new Map();
// "2026-12-02" → { m: 10, d: 24, leap: false } (지원하지 않는 브라우저면 null)
function lunarOf(day) {
  if (!LUNAR_FMT) return null;
  if (lunarCache.has(day)) return lunarCache.get(day);
  const [y, mo, d] = day.split("-").map(Number);
  const parts = LUNAR_FMT.formatToParts(new Date(Date.UTC(y, mo - 1, d, 12)));
  const mt = parts.find(p => p.type === "month")?.value || "";
  const r = { m: parseInt(mt.replace(/\D/g, ""), 10), d: parseInt(parts.find(p => p.type === "day")?.value, 10), leap: /윤/.test(mt) };
  lunarCache.set(day, r); return r;
}
const lunarText = l => l ? `${l.leap ? "윤" : ""}${l.m}.${l.d}` : "";
// 음력 매년 반복: 처음 날짜의 음력 월·일과 같은 날 (윤달은 평달로, 그해에 30일이 없으면 29일로)
function lunarMatch(e, day, monthly) {
  const a = lunarOf(e.date), b = lunarOf(day);
  if (!a || !b) return false;
  if (!monthly && (b.leap || b.m !== a.m)) return false;   // 매년: 같은 음력 달 (윤달 제외)
  if (b.d === a.d) return true;
  if (a.d === 30 && b.d === 29) { const n = lunarOf(addDays(day, 1)); return !!n && n.d === 1; }
  return false;
}

// 그 날에 시작하는 회차가 있는지 (반복 규칙)
function startsOn(e, day) {
  if (!e.date || day < e.date) return false;
  if (e.date === day) return true;
  const a = parse(e.date), b = parse(day);
  if (e.repeat === "weekly") return a.getDay() === b.getDay();
  if (e.repeat === "lunar") return lunarMatch(e, day, false);          // 매년 음력
  if (e.repeat === "lunarMonthly") return lunarMatch(e, day, true);    // 매달 음력
  // 31일·29일처럼 그 달에 없는 날짜는 그 달의 마지막 날로 맞춰요
  const lastDay = new Date(b.getFullYear(), b.getMonth() + 1, 0).getDate();
  const target = Math.min(a.getDate(), lastDay);
  if (e.repeat === "monthly") return target === b.getDate();
  if (e.repeat === "yearly") return a.getMonth() === b.getMonth() && target === b.getDate();
  return false;
}
// 여러 날 일정: 시작일~끝나는 날 사이의 날 수 (하루짜리는 0)
const spanDays = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
const spanOf = e => (e.endDate && e.endDate > e.date) ? Math.min(spanDays(e.date, e.endDate), 366) : 0;
// 그 날이 어떤 회차에 들어가는지: null 또는 { first: 회차 첫날인지, last: 마지막 날인지 }
function spanInfo(e, day) {
  const n = spanOf(e);
  for (let k = 0; k <= n; k++) if (startsOn(e, addDays(day, -k))) return { first: k === 0, last: k === n };
  return null;
}
const occursOn = (e, day) => !!spanInfo(e, day);
const eventsOn = day => S.events.filter(e => occursOn(e, day)).sort((x, y) => (x.time || "").localeCompare(y.time || "") || (x.timeEnd || "").localeCompare(y.timeEnd || ""));

function notice(msg) { const n = $("#notice"); n.textContent = msg || ""; n.hidden = !msg; }

/* ---------- 달력 ---------- */
function renderCal() {
  $("#monthLabel").textContent = `${S.vy}년 ${S.vm + 1}월`;
  const first = new Date(S.vy, S.vm, 1);
  const start = new Date(first); start.setDate(1 - first.getDay());
  const today = ymd(new Date());
  let h = DOW.map((d, i) => `<div class="dow ${i === 0 ? "sun" : i === 6 ? "sat" : ""}" role="columnheader">${d}</div>`).join("");
  const LANES = 3;   // 한 칸에 보여 줄 선(여러 날 일정)의 최대 줄 수
  const showLunar = lunarOn() && !!LUNAR_FMT;
  const cySt = cyOn() ? cycleCalc() : null;
  const inDays = cySt && inMine() ? new Set(IN.list.map(r => r.date)) : null;
  const ans = annivItems();
  for (let w = 0; w < 6; w++) {
    const days = [];
    for (let i = 0; i < 7; i++) { const d = new Date(start); d.setDate(start.getDate() + w * 7 + i); days.push({ d, k: ymd(d) }); }
    // 이번 주에 걸친 여러 날 일정을 같은 줄(lane)에 이어서 그려요
    const multi = new Map();
    days.forEach(({ k }, i) => { for (const e of eventsOn(k)) if (spanOf(e)) { const m = multi.get(e.id) || { e, from: i, to: i }; m.to = i; multi.set(e.id, m); } });
    const lanes = [], laneOf = new Map();
    [...multi.values()].sort((x, y) => x.from - y.from || (y.to - y.from) - (x.to - x.from)).forEach(m => {
      let l = lanes.findIndex(end => end < m.from);
      if (l < 0) { if (lanes.length >= LANES) return; l = lanes.length; lanes.push(-1); }
      lanes[l] = m.to; laneOf.set(m.e.id, l);
    });
    for (const { d, k } of days) {
      const evs = eventsOn(k);
      const segs = Array(lanes.length).fill('<span class="seg seg-gap"></span>');
      const single = [];
      for (const e of evs) {
        const l = spanOf(e) ? laneOf.get(e.id) : undefined;
        if (l === undefined) { single.push(e); continue; }
        const info = spanInfo(e, k);
        const cl = ["seg", info.first && "first", info.last && "last", d.getDay() === 0 && "wk-start", d.getDay() === 6 && "wk-end"].filter(Boolean).join(" ");
        const label = info.first || d.getDay() === 0 ? `<span class="seg-t">${esc(e.title)}</span>` : "";
        segs[l] = `<span class="${cl}" style="background:${tagOf(e.tag).c}">${label}</span>`;
      }
      const dots = [...new Set(single.map(e => e.tag))].slice(0, 4).map(t => `<span class="dot" style="background:${tagOf(t).c}"></span>`).join("");
      const cyT = cySt && cySt.map.get(k);
      const inT = inDays && inDays.has(k);
      const anT = ans.length && ans.some(a => annivOn(a, k));
      const xT = extOn(k).length > 0, vT = vaxOn(k).length > 0, bT = billsOn(k).length > 0;
      const hol = holidayOf(k);
      const cls = ["cell", hol && "hol", cyT && "cy-" + cyT, d.getMonth() !== S.vm && "out", k === today && "today", k === S.sel && "sel", d.getDay() === 0 && "sun", d.getDay() === 6 && "sat"].filter(Boolean).join(" ");
      h += `<button type="button" class="${cls}" data-day="${k}" aria-label="${nice(k)}${hol ? `, ${hol}` : ""}${anT ? ", 기념일" : ""}${cyT ? `, ${CYL[cyT]}` : ""}${evs.length ? `, 일정 ${evs.length}개` : ""}"><span class="n">${d.getDate()}</span>${hol ? `<span class="hn">${esc(holShort(hol))}</span>` : ""}${showLunar ? `<span class="lu${lunarOf(k)?.d === 1 ? " lu1" : ""}">${lunarText(lunarOf(k))}</span>` : ""}${lanes.length ? `<span class="spans">${segs.join("")}</span>` : ""}<span class="dots">${dots}${inT ? '<span class="in-dot" aria-hidden="true">♥</span>' : ""}${anT ? '<span class="an-dot" aria-hidden="true">★</span>' : ""}${vT ? '<span class="dot" style="background:#e5484d" aria-hidden="true"></span>' : ""}${bT ? '<span class="dot" style="background:#4a6bff" aria-hidden="true"></span>' : ""}${xT ? '<span class="dot" style="background:#9aa0ad" aria-hidden="true"></span>' : ""}</span></button>`;
    }
  }
  $("#grid").innerHTML = h;
  $("#legend").innerHTML = TAGS().map(t => `<span><span class="dot" style="background:${t.c}"></span>${esc(t.l)}</span>`).join("")
    + (cySt ? `<span><span class="dot" style="background:var(--cy)"></span>생리</span><span><span class="dot" style="background:var(--cy-o)"></span>가임기</span>` : "");
  $("#dayLabel").textContent = S.sel === today ? `오늘, ${nice(S.sel)}` : nice(S.sel);
  const list = eventsOn(S.sel);
  const cyTxt = cySt ? cycleDayText(cySt, S.sel) : "";
  const lifeLines = [
    ...vaxOn(S.sel).map(v => ["#e5484d", `💉 ${v.name}`, v.note || "예방접종 (권장 시기)", "baby"]),
    ...choresOn(S.sel).map(c => ["#1fa392", `🧹 ${c.name}`, c.who ? `${nameOf(c.who, "")} 당번` : "같이", "life"]),
    ...billsOn(S.sel).map(b => ["#4a6bff", `💳 ${b.name}`, b.amount ? won(b.amount) : "고정비", "life"]),
    ...(bodyOf(S.sel) && cyOn() ? [["var(--cy)", "📝 몸 상태", bodyText(bodyOf(S.sel)), "cycle"]] : []),
    ...extOn(S.sel).map(e => ["#9aa0ad", `📅 ${e.t}`, `${e.tm ? `${e.tm}${e.te ? `~${e.te}` : ""} · ` : ""}${nameOf(e.who, "")}의 구글 캘린더`, ""])
  ].map(([c, t, m, go]) => `<li class="item"${go ? ` data-go="${go}"` : ""}><span class="bar" style="background:${c}"></span><span class="main"><span class="t">${esc(t)}</span><br><span class="m">${esc(m)}</span></span></li>`).join("");
  const holT = holidayOf(S.sel);
  const holLine = holT ? `<li class="item"><span class="bar" style="background:#e0435a"></span><span class="main"><span class="t">🇰🇷 ${esc(holT)}</span><br><span class="m">공휴일</span></span></li>` : "";
  const anLine = ans.map(a => annivOn(a, S.sel)).filter(Boolean).map(l => `<li class="item" data-go="set"><span class="bar" style="background:#f5a623"></span><span class="main"><span class="t">🎉 ${esc(l)}</span></span></li>`).join("");
  const inDay = inMine() ? IN.list.filter(r => r.date === S.sel) : [];
  const inLine = inDay.map(r => `<li class="item" data-fb="${esc(r.id)}"><span class="bar" style="background:var(--cy)"></span><span class="main"><span class="t">♥ 관계 기록${r.time ? " " + esc(r.time) : ""}</span><br><span class="m">${esc(protText(r))}</span></span></li>`).join("");
  const cyLine = cyTxt ? `<li class="item" data-go="cycle"><span class="bar" style="background:${CYC[cySt.map.get(S.sel)]}"></span><span class="main"><span class="t">${esc(cyTxt)}</span><br><span class="m">${esc(cyOwnerName() ? cyOwnerName() + "의 주기" : "주기")}</span></span></li>` : "";
  $("#dayList").innerHTML = holLine + anLine + lifeLines + cyLine + inLine + (list.length ? list.map(evItem).join("") : `<li class="empty-line">일정이 없어요.</li>`);
  // 일정마다 가장 가까운 한 번만 보여 줘요 (매주 반복이 목록을 덮지 않게)
  const up = [], seen = new Set();
  for (let i = 0; i < 60 && up.length < 8; i++) {
    const d = addDays(today, i);
    for (const e of eventsOn(d)) if (up.length < 8 && !seen.has(e.id)) { seen.add(e.id); up.push({ e, d }); }
  }
  $("#upList").innerHTML = up.length ? up.map(({ e, d }) => evItem(e, d)).join("") : `<li class="empty-line">앞으로 60일 동안 일정이 없어요.</li>`;
  renderSearch();
}
// "14:00~16:00" 처럼 시간 범위 글자 (끝나는 시간이 없으면 시작 시간만)
const timeText = e => e.time ? (e.timeEnd ? `${e.time}~${e.timeEnd}` : e.time) : "";
function evItem(e, day, searchDay) {
  const t = tagOf(e.tag);
  const span = spanOf(e);
  const range = span ? `${nice(e.date).replace(/ \(.\)$/, "")}~${nice(e.endDate).replace(/ \(.\)$/, "")}${e.repeat && e.repeat !== "none" ? " 기준" : ""}` : "";
  const when = day ? (day === ymd(new Date()) ? "오늘" : `${nice(day)}`) : (timeText(e) || (span ? `${span + 1}일` : "종일"));
  const rem = Array.isArray(e.reminders) && e.reminders.length ? `알림 ${e.reminders.map(remLabel).join(", ")}` : "";
  const lu = lunarOf(e.date);
  const rep = e.repeat === "lunar" && lu ? `매년 음력 ${lu.m}월 ${lu.d}일` : e.repeat === "lunarMonthly" && lu ? `매달 음력 ${lu.d}일` : REPEAT[e.repeat];
  const extra = [range, day && timeText(e), rep, t.l, rem, authorOf(e) && `${authorOf(e)} 작성`].filter(Boolean).join(" · ");
  const attr = searchDay ? `data-search-ev="${esc(e.id)}" data-search-day="${esc(searchDay)}"` : `data-ev="${esc(e.id)}"`;
  return `<li><button type="button" class="item" ${attr}><span class="bar" style="background:${t.c}"></span><span class="main"><span class="t">${esc(e.title)}</span><br><span class="m">${esc(extra)}${e.memo ? "\n" + esc(e.memo) : ""}</span></span><span class="when">${esc(when)}</span></button></li>`;
}


/* ---------- 일정 검색 ---------- */
// 띄어쓰기와 대소문자를 무시하고 부분 일치로 찾아요 (예: "생신 선물" → "생신선물")
const normText = s => String(s ?? "").toLowerCase().replace(/\s+/g, "");
// 반복 일정은 오늘 이후 가장 가까운 회차 날짜를, 지난 일정은 원래 날짜를 대표로 써요
function nextOccurrence(e, today) {
  if (!e.date) return today;
  if (occursOn(e, today)) return today;
  if (!e.repeat || e.repeat === "none") return e.date;
  const from = e.date > today ? e.date : today;
  const limit = e.repeat === "weekly" ? 7 : (e.repeat === "monthly" || e.repeat === "lunarMonthly") ? 70 : 400;
  for (let i = 0; i <= limit; i++) { const d = addDays(from, i); if (startsOn(e, d)) return d; }
  return e.date;
}
function searchEvents(list, query, today = ymd(new Date())) {
  const q = normText(query);
  if (!q) return [];
  return list
    .filter(e => normText(e.title).includes(q) || normText(e.memo).includes(q) || normText(tagOf(e.tag).l).includes(q))
    .map(e => ({ e, day: nextOccurrence(e, today) }))
    .sort((x, y) => {
      const xf = x.day >= today, yf = y.day >= today;
      if (xf !== yf) return xf ? -1 : 1;                 // 다가오는 일정 먼저
      const byDay = xf ? x.day.localeCompare(y.day) : y.day.localeCompare(x.day);
      return byDay || String(x.e.title || "").localeCompare(String(y.e.title || ""), "ko");
    });
}
const SEARCH_MAX = 50;
function renderSearch() {
  const input = $("#evSearch"); if (!input) return;
  const q = input.value.trim();
  $("#evSearchClear").hidden = !q;
  const box = $("#searchBox");
  if (!q) { box.hidden = true; $("#searchList").innerHTML = ""; return; }
  const found = searchEvents(S.events, q);
  box.hidden = false;
  $("#searchHead").textContent = found.length ? `검색 결과 ${found.length}개` : "검색 결과";
  $("#searchList").innerHTML = found.length
    ? found.slice(0, SEARCH_MAX).map(({ e, day }) => evItem(e, day, day)).join("")
      + (found.length > SEARCH_MAX ? `<li class="empty-line">결과가 많아 처음 ${SEARCH_MAX}개만 보여 줘요. 검색어를 더 길게 적어 보세요.</li>` : "")
    : `<li class="empty-line">“${esc(q)}”에 맞는 일정이 없어요.</li>`;
}

/* ---------- 일정 창 ---------- */
let editing = null, delArmed = false;
/* ---------- 일정 알림 ---------- */
const REM_PRESETS = [0, 10, 30, 60, 1440, 4320, 10080];
function remLabel(m) {
  if (m === 0) return "정시";
  if (m % 10080 === 0) return `${m / 10080}주 전`;
  if (m % 1440 === 0) return `${m / 1440}일 전`;
  if (m % 60 === 0) return `${m / 60}시간 전`;
  if (m > 60) return `${Math.floor(m / 60)}시간 ${m % 60}분 전`;
  return `${m}분 전`;
}
let remSel = new Set();
function renderRem() {
  const all = [...new Set([...REM_PRESETS, ...remSel])].sort((a, b) => a - b);
  $("#evRem").innerHTML = all.map(m => `<label><input type="checkbox" value="${m}" ${remSel.has(m) ? "checked" : ""}><span style="color:var(--ink)">${esc(remLabel(m))}</span></label>`).join("");
}

function openEv(e) {
  editing = e || null; delArmed = false;
  $("#evTitle").textContent = e ? "일정 고치기" : "일정 추가";
  $("#evName").value = e?.title || "";
  $("#evDate").value = e?.date || S.sel;
  $("#evEnd").value = e?.endDate || "";
  $("#evTime").value = e?.time || "";
  $("#evTimeEnd").value = e?.timeEnd || "";
  setAllDay(!e?.time);
  lunarHint();
  // 음력 반복은 "매년/매달 + 음력 기준"으로 보여 줘요
  const rp = e?.repeat || "none";
  $("#evRepeat").value = rp === "lunar" ? "yearly" : rp === "lunarMonthly" ? "monthly" : rp;
  document.querySelector(`#calKind input[value="${rp === "lunar" || rp === "lunarMonthly" ? "lunar" : "solar"}"]`).checked = true;
  $("#evMemo").value = e?.memo || "";
  // 새 일정은 설정의 "새 일정 기본 알림"을 미리 골라 둬요 (기본: 시작할 때, 종일 일정은 오전 9시)
  const defRem = Number(S.settings.defRem ?? 0);
  remSel = new Set(e ? (Array.isArray(e.reminders) ? e.reminders.filter(n => Number.isFinite(n)) : []) : (defRem >= 0 ? [defRem] : []));
  renderRem(); $("#remNum").value = "";
  const cur = e?.tag || "together";
  $("#evTags").innerHTML = TAGS().map(t => `<label style="color:${t.c}"><input type="radio" name="tag" value="${t.k}" ${t.k === cur ? "checked" : ""}><span class="dot" style="background:${t.c}"></span><span style="color:var(--ink)">${esc(t.l)}</span></label>`).join("");
  $("#evDel").hidden = !e; $("#evDel").textContent = "삭제";
  $("#evErr").textContent = "";
  $("#evDlg").showModal();
  if (!e) $("#evName").focus();
}
// 반복이 매달·매년이면 양력/음력 기준을 고를 수 있어요
const isLunarKind = () => (document.querySelector("#calKind input:checked") || {}).value === "lunar";
function repeatValue() {
  const r = $("#evRepeat").value;
  if (isLunarKind() && r === "yearly") return "lunar";
  if (isLunarKind() && r === "monthly") return "lunarMonthly";
  return r;
}
function lunarHint() {
  const r = $("#evRepeat").value;
  $("#calKind").hidden = !(r === "monthly" || r === "yearly") || !LUNAR_FMT;
  const el = $("#lunarHint"); const l = $("#evDate").value && lunarOf($("#evDate").value);
  if (!$("#calKind").hidden && isLunarKind() && l) {
    el.textContent = r === "yearly"
      ? `음력 ${l.leap ? "윤" : ""}${l.m}월 ${l.d}일 — 해마다 이 음력 날짜에 맞춰 보여 줘요.${l.leap ? " (윤달은 다음 해부터 평달 같은 날로 보여요)" : ""}`
      : `음력 ${l.d}일 — 달마다 음력 ${l.d}일에 맞춰 보여 줘요.`;
    el.hidden = false;
  } else el.hidden = true;
}
// 종일 체크: 켜면 시간 칸을 잠그고, 끄면 시간을 고를 수 있어요
function setAllDay(on) {
  $("#evAllDay").checked = on;
  $("#evTime").disabled = on; $("#evTimeEnd").disabled = on;
  $(".time-in").classList.toggle("off", on);
  if (!on && !$("#evTime").value) $("#evTime").value = "09:00";
}
async function saveEv(ev) {
  ev.preventDefault();
  const data = {
    title: $("#evName").value.trim(), date: $("#evDate").value, endDate: $("#evEnd").value, time: $("#evAllDay").checked ? "" : $("#evTime").value, timeEnd: $("#evAllDay").checked ? "" : $("#evTimeEnd").value,
    repeat: repeatValue(), memo: $("#evMemo").value.trim(),
    tag: (document.querySelector("#evTags input:checked") || {}).value || "together",
    reminders: [...remSel].sort((a, b) => a - b)
  };
  if (!data.title) { $("#evErr").textContent = "무엇을 하는지 적어 주세요."; return; }
  if (!data.date) { $("#evErr").textContent = "날짜를 골라 주세요."; return; }
  if (!$("#evAllDay").checked && !data.time) { $("#evErr").textContent = "시간을 고르거나 '종일'을 눌러 주세요."; return; }
  // 하루짜리 일정은 끝나는 시간이 시작보다 뒤여야 해요 (여러 날 일정은 마지막 날의 끝나는 시간)
  if (data.timeEnd && !(data.endDate && data.endDate > data.date) && data.timeEnd <= data.time) { $("#evErr").textContent = "끝나는 시간은 시작 시간보다 뒤여야 해요."; return; }
  if (data.endDate && data.endDate < data.date) { $("#evErr").textContent = "끝나는 날은 시작하는 날과 같거나 뒤여야 해요."; return; }
  if (!data.endDate || data.endDate === data.date) data.endDate = "";   // 하루짜리 일정
  $("#evSave").disabled = true;
  try {
    editing ? await S.store.updateEvent(editing.id, data) : await S.store.addEvent(data);
    S.sel = data.date; const d = parse(data.date); S.vy = d.getFullYear(); S.vm = d.getMonth();
    $("#evDlg").close(); renderCal();
  } catch (err) { $("#evErr").textContent = "저장하지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요."; console.error(err); }
  finally { $("#evSave").disabled = false; }
}
async function delEv() {
  if (!delArmed) { delArmed = true; $("#evDel").textContent = "한 번 더 누르면 삭제"; return; }
  try { await S.store.deleteEvent(editing.id); $("#evDlg").close(); }
  catch (err) { $("#evErr").textContent = "삭제하지 못했어요. 다시 눌러 주세요."; }
}

/* ---------- 육아 ---------- */
const LOGT = {
  feed: { c: "#f2780c", l: "수유", lab: "양", amt: "양 ml (예: 120)", num: true, ic: '<path d="M9 2h6M10 2v3l-2 3v12a2 2 0 002 2h4a2 2 0 002-2V8l-2-3V2"/><path d="M8 13h8"/>' },
  diaper: { c: "#1fa392", l: "기저귀", lab: "종류", amt: "소변 / 대변", ic: '<path d="M3 7h18v3a9 9 0 01-18 0z"/><path d="M8 7v3M16 7v3"/>' },
  sleep: { c: "#7262e8", l: "수면", lab: "잔 시간", amt: "얼마나 (예: 1시간 30분)", ic: '<path d="M20 14A8 8 0 019 4a8 8 0 1011 10z"/>' },
  health: { c: "#e5484d", l: "병원·약", lab: "내용", amt: "내용 (예: 예방접종 BCG)", ic: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/>' },
  memo: { c: "#7d8396", l: "메모", amt: "", ic: '<path d="M5 4h14v16H5z"/><path d="M8 9h8M8 13h8M8 17h5"/>' }
};
function babyAge() {
  const b = S.settings.babyBirth; if (!b) return "";
  const today = ymd(new Date()); const n = dayDiff(b, today);
  if (n < 0) return `출산 예정일까지 D-${-n}`;
  const bd = parse(b), t = new Date(); let m = (t.getFullYear() - bd.getFullYear()) * 12 + t.getMonth() - bd.getMonth(); if (t.getDate() < bd.getDate()) m--;
  return `태어난 지 ${n + 1}일째 · ${m}개월`;
}
function renderLastFeed() {
  const f = S.logs.find(l => l.type === "feed");
  if (!f) { $("#lastFeed").innerHTML = "마지막 수유<b>기록 없음</b>"; return; }
  const mins = Math.max(0, Math.round((Date.now() - new Date(f.at).getTime()) / 60000));
  const txt = mins < 60 ? `${mins}분 전` : `${Math.floor(mins / 60)}시간 ${mins % 60}분 전`;
  $("#lastFeed").innerHTML = `마지막 수유<b>${esc(txt)}</b>`;
}
function renderBaby() {
  const has = !!(S.settings.babyName || S.settings.babyBirth);
  $("#babyEmpty").hidden = has; $("#babyMain").hidden = !has;
  if (!has) return;
  $("#babyName").textContent = S.settings.babyName || "우리 아기";
  $("#babyAge").textContent = babyAge();
  renderLastFeed();
  $("#quick").innerHTML = Object.entries(LOGT).map(([k, v]) => `<button type="button" data-log="${k}" style="--c:${v.c}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${v.ic}</svg>${v.l}</button>`).join("");
  const today = ymd(new Date());
  $("#logDayLabel").textContent = S.logDay === today ? "오늘 기록" : `${nice(S.logDay)} 기록`;
  $("#logNext").disabled = S.logDay >= today; $("#logPrev").disabled = S.logDay <= addDays(today, -30);
  const day = S.logs.filter(l => (l.at || "").slice(0, 10) === S.logDay);
  const cnt = {}; let ml = 0;
  day.forEach(l => { cnt[l.type] = (cnt[l.type] || 0) + 1; if (l.type === "feed") { const n = parseFloat(l.amount); if (!isNaN(n)) ml += n; } });
  $("#logSum").innerHTML = Object.entries(LOGT).filter(([k]) => cnt[k]).map(([k, v]) => `<span class="pill" style="--c:${v.c}">${v.l} ${cnt[k]}번${k === "feed" && ml ? ` (${ml}ml)` : ""}</span>`).join("") || "";
  renderChart();
  $("#logList").innerHTML = day.length ? day.map(l => `<li class="item" style="cursor:default"><span class="bar" style="background:${LOGT[l.type]?.c || "var(--t-baby)"}"></span><span class="main"><span class="t">${esc(LOGT[l.type]?.l || "기록")}${l.amount ? " · " + esc(l.amount) + (l.type === "feed" && /^\d+(\.\d+)?$/.test(l.amount) ? "ml" : "") : ""}</span><br><span class="m">${esc([l.note, authorOf(l)].filter(Boolean).join(" · "))}</span></span><span class="when">${esc((l.at || "").slice(11, 16))}<br><button type="button" class="text-btn danger" data-dellog="${esc(l.id)}" style="min-height:36px;padding:0">삭제</button></span></li>`).join("") : `<li class="empty-line">이 날 기록이 없어요. 위 버튼으로 바로 남겨 보세요.</li>`;
}
let logType = "feed";
function openLog(t) {
  logType = t; const v = LOGT[t];
  $("#logTitle").textContent = `${v.l} 기록`;
  $("#logTitle").style.color = v.c;
  $("#logAt").value = nowLocal();
  $("#logAmtWrap").hidden = !v.amt; $("#logAmt").placeholder = v.amt; $("#logAmt").value = "";
  $("#logAmt").inputMode = v.num ? "numeric" : "text";
  $("#logAmtWrap").firstChild.textContent = v.lab || "양";
  $("#logNote").value = "";
  $("#logDlg").showModal();
}
async function saveLog(ev) {
  ev.preventDefault();
  const at = $("#logAt").value; if (!at) return;
  CH.remote = {};
  try { await S.store.addLog({ type: logType, at, amount: $("#logAmt").value.trim(), note: $("#logNote").value.trim() }); $("#logDlg").close(); S.logDay = at.slice(0, 10); renderBaby(); }
  catch (e) { notice("기록하지 못했어요. 인터넷 연결을 확인해 주세요."); }
}

/* ---------- 성장 차트 ---------- */
const CH_KEYS = ["feed", "diaper", "sleep", "health"];
const CH_UNIT = { feed: "ml", diaper: "회", sleep: "분", health: "회" };
const CH_LEFT = ["feed", "sleep"];           // ml·분 → 왼쪽 축
const GRAN_NOTE = { hour: "", day: "최근 14일, 하루 합계", month: "최근 12개월, 한 달 합계", year: "연도별 합계" };
const CH = { gran: "day", on: { feed: true, diaper: true, sleep: true, health: true }, remote: {}, idx: null };
try { const g = localStorage.getItem("uri-chart-gran"); if (g) CH.gran = g; const o = JSON.parse(localStorage.getItem("uri-chart-on") || "null"); if (o) Object.assign(CH.on, o); } catch {}

// "1시간 30분", "1.5시간", "90분", "90" → 분
function sleepMin(s) {
  s = String(s || "");
  const h = s.match(/(\d+(?:\.\d+)?)\s*(시간|h)/i), m = s.match(/(\d+)\s*(분|min|m(?!l))/i);
  if (h || m) return Math.round((h ? parseFloat(h[1]) * 60 : 0) + (m ? parseInt(m[1], 10) : 0));
  const n = parseFloat(s); return isNaN(n) ? 0 : Math.round(n);
}
function logValue(l) {
  if (l.type === "feed") { const n = parseFloat(l.amount); return isNaN(n) ? 0 : n; }
  if (l.type === "sleep") return sleepMin(l.amount);
  if (l.type === "diaper" || l.type === "health") return 1;
  return 0;
}
function chartBuckets() {
  const today = ymd(new Date()); const keys = [], labels = [], full = [];
  if (CH.gran === "hour") {
    for (let h = 0; h < 24; h++) { keys.push(pad(h)); labels.push(`${h}시`); full.push(`${nice(S.logDay)} ${h}시`); }
    return { keys, labels, full, keyOf: l => (l.at || "").slice(0, 10) === S.logDay ? (l.at || "").slice(11, 13) : null };
  }
  if (CH.gran === "day") {
    for (let i = 13; i >= 0; i--) { const d = addDays(today, -i), dt = parse(d); keys.push(d); labels.push(`${dt.getMonth() + 1}/${dt.getDate()}`); full.push(nice(d)); }
    return { keys, labels, full, keyOf: l => (l.at || "").slice(0, 10) };
  }
  if (CH.gran === "month") {
    const t = new Date();
    for (let i = 11; i >= 0; i--) { const d = new Date(t.getFullYear(), t.getMonth() - i, 1); keys.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`); labels.push(`${d.getMonth() + 1}월`); full.push(`${d.getFullYear()}년 ${d.getMonth() + 1}월`); }
    return { keys, labels, full, keyOf: l => (l.at || "").slice(0, 7) };
  }
  const src = chartSource(); const thisY = new Date().getFullYear();
  let first = src.reduce((m, l) => Math.min(m, parseInt((l.at || "").slice(0, 4), 10) || thisY), thisY);
  first = Math.min(first, thisY - 2);
  for (let y = first; y <= thisY; y++) { keys.push(String(y)); labels.push(`${y}`); full.push(`${y}년`); }
  return { keys, labels, full, keyOf: l => (l.at || "").slice(0, 4) };
}
function chartSince() {
  const t = new Date();
  if (CH.gran === "month") { const d = new Date(t.getFullYear(), t.getMonth() - 11, 1); return `${ymd(d)}T00:00`; }
  if (CH.gran === "year") return "0000";
  return null;
}
function chartSource() { return chartSince() ? (CH.remote[CH.gran] || []) : S.logs; }
async function loadRemote(force) {
  const since = chartSince(); if (!since || !S.store) return;
  if (!force && CH.remote[CH.gran]) return;
  const g = CH.gran;
  try { CH.remote[g] = await S.store.queryLogs(since); } catch (e) { CH.remote[g] = CH.remote[g] || []; notice("차트 기록을 불러오지 못했어요. 인터넷 연결을 확인해 주세요."); }
  if (CH.gran === g) drawChart();
}
function niceMax(v) {
  // 눈금 4칸이 딱 떨어지는 둥근 숫자로 맞춰요 (예: 0·3·6·9·12, 0·500·1,000…)
  if (v <= 0) return 4;
  const raw = v / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / p;
  const m = [1, 2, 3, 4, 5, 6, 8, 10].find(x => n <= x + 1e-9);
  return Math.max(1, m * p) * 4;
}
const fmt = n => Math.round(n).toLocaleString("ko-KR");
function renderChartControls() {
  document.querySelectorAll("[data-gran]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.gran === CH.gran)));
  $("#chartChips").innerHTML = CH_KEYS.map(k => `<button type="button" data-chip="${k}" aria-pressed="${!!CH.on[k]}" style="--c:${LOGT[k].c}">${LOGT[k].l} <small>(${CH_UNIT[k]})</small></button>`).join("");
}
let chartData = null;
function drawChart() {
  const svg = $("#chartSvg"), fig = $("#chartFig"); if (!svg || $("#babyMain").hidden) return;
  const W = fig.clientWidth, H = fig.clientHeight; if (!W) return;
  const bk = chartBuckets(); const src = chartSource();
  const active = CH_KEYS.filter(k => CH.on[k]);
  const series = {};
  CH_KEYS.forEach(k => { series[k] = bk.keys.map(() => 0); });
  const pos = new Map(bk.keys.map((k, i) => [k, i]));
  src.forEach(l => { if (!series[l.type]) return; const i = pos.get(bk.keyOf(l)); if (i !== undefined) series[l.type][i] += logValue(l); });
  const left = active.filter(k => CH_LEFT.includes(k)), right = active.filter(k => !CH_LEFT.includes(k));
  const dual = left.length && right.length;
  const axisOf = k => (dual ? (CH_LEFT.includes(k) ? "L" : "R") : "L");
  const maxL = niceMax(Math.max(0, ...active.filter(k => axisOf(k) === "L").flatMap(k => series[k])));
  const maxR = niceMax(Math.max(0, ...active.filter(k => axisOf(k) === "R").flatMap(k => series[k])));
  const unitL = dual || left.length ? (left.length ? [...new Set(left.map(k => CH_UNIT[k]))].join("·") : "") : "회";
  const padL = 44, padR = dual ? 36 : 12, padT = 18, padB = 26;
  const iw = W - padL - padR, ih = H - padT - padB, n = bk.keys.length;
  const X = i => padL + (n === 1 ? iw / 2 : (iw * i) / (n - 1));
  const Y = (v, ax) => padT + ih - (ih * v) / (ax === "R" ? maxR : maxL);
  chartData = { bk, series, active, X, n, padL, iw };
  const hasData = active.some(k => series[k].some(v => v > 0));
  $("#chartEmpty").hidden = active.length && hasData;
  $("#chartFig").classList.toggle("is-empty", !(active.length && hasData));
  $("#chartNote").hidden = !(active.length && hasData);   // 비어 있으면 빈 축 대신 안내 상자만 보여요
  $("#chartEmpty").textContent = !active.length ? "보고 싶은 항목을 하나 이상 켜 주세요." : "이 기간에는 아직 기록이 없어요.\n기록이 쌓이면 여기에 그래프가 그려져요.";
  let h = "";
  for (let g = 0; g <= 4; g++) {
    const y = padT + (ih * g) / 4;
    h += `<line x1="${padL}" x2="${W - padR}" y1="${y}" y2="${y}" stroke="var(--line)" stroke-width="1"/>`;
    h += `<text x="${padL - 6}" y="${y + 4}" text-anchor="end">${fmt(maxL * (1 - g / 4))}</text>`;
    if (dual) h += `<text x="${W - padR + 6}" y="${y + 4}">${fmt(maxR * (1 - g / 4))}</text>`;
  }
  h += `<text x="${padL - 6}" y="${padT - 6}" text-anchor="end">${esc(unitL)}</text>`;
  if (dual) h += `<text x="${W - padR + 6}" y="${padT - 6}">회</text>`;
  const every = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(iw / 48))));
  // 마지막 칸부터 거꾸로 일정 간격마다 이름표를 달아 겹치지 않게 해요
  bk.labels.forEach((lb, i) => { if ((n - 1 - i) % every === 0) h += `<text x="${X(i)}" y="${H - 6}" text-anchor="${i === n - 1 && n > 1 ? "end" : i === 0 ? "start" : "middle"}">${esc(lb)}</text>`; });
  const live = CH.gran !== "hour" && n > 1;   // 오늘·이번 달·올해는 아직 진행 중
  if (hasData) active.forEach(k => {
    const ax = axisOf(k), c = LOGT[k].c, pt = i => `${X(i).toFixed(1)},${Y(series[k][i], ax).toFixed(1)}`;
    const solidEnd = live ? n - 2 : n - 1;
    h += `<polyline points="${series[k].slice(0, solidEnd + 1).map((_, i) => pt(i)).join(" ")}" fill="none" stroke="${c}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (live) h += `<polyline points="${pt(n - 2)} ${pt(n - 1)}" fill="none" stroke="${c}" stroke-width="2" stroke-dasharray="4 4" opacity=".7"/>`;
    series[k].forEach((v, i) => {
      if (!(v > 0 || n <= 14)) return;
      const isLive = live && i === n - 1;
      h += `<circle cx="${X(i)}" cy="${Y(v, ax)}" r="${v > 0 ? 3.5 : 2}" fill="${isLive ? "var(--card)" : v > 0 ? c : "var(--line)"}" stroke="${isLive ? c : "none"}" stroke-width="2"/>`;
    });
  });
  if (CH.idx !== null && CH.idx < n && hasData) {
    h += `<line x1="${X(CH.idx)}" x2="${X(CH.idx)}" y1="${padT}" y2="${padT + ih}" stroke="var(--muted)" stroke-dasharray="3 3"/>`;
  }
  h += `<rect x="${padL}" y="0" width="${iw}" height="${H}" fill="transparent" id="chartHit"/>`;
  svg.innerHTML = h;
  renderTip();
  $("#chartNote").textContent = (CH.gran === "hour" ? `${nice(S.logDay)} 시간대별 합계 (아래 기록 날짜를 바꾸면 따라 바뀌어요)` : GRAN_NOTE[CH.gran]) + (dual ? " · 왼쪽 축: ml·분, 오른쪽 축: 횟수" : "") + (CH.gran !== "hour" ? " · 점선은 아직 진행 중인 기간이에요" : "");
}
function renderTip() {
  const tip = $("#chartTip"); const d = chartData;
  if (!d || CH.idx === null || CH.idx >= d.n || !d.active.length) { tip.hidden = true; return; }
  const i = CH.idx;
  tip.innerHTML = `<b>${esc(d.bk.full[i])}</b>` + d.active.map(k => `<span><i style="background:${LOGT[k].c}"></i>${LOGT[k].l} ${fmt(d.series[k][i])}${CH_UNIT[k]}</span>`).join("");
  tip.hidden = false;
  const W = $("#chartFig").clientWidth, tw = tip.offsetWidth, x = d.X(i);
  tip.style.left = `${Math.min(Math.max(4, x > W / 2 ? x - tw - 10 : x + 10), W - tw - 4)}px`;
}
function chartPointer(e) {
  const d = chartData; if (!d) return;
  const r = $("#chartSvg").getBoundingClientRect(); const x = e.clientX - r.left;
  const i = d.n === 1 ? 0 : Math.round(((x - d.padL) / d.iw) * (d.n - 1));
  CH.idx = Math.min(d.n - 1, Math.max(0, i)); drawChart();
}
function saveChartPrefs() { try { localStorage.setItem("uri-chart-gran", CH.gran); localStorage.setItem("uri-chart-on", JSON.stringify(CH.on)); } catch {} }
function renderChart() { renderChartControls(); drawChart(); loadRemote(false); }

/* ---------- 설정 ---------- */
function fillSettings() {
  if ($("#setForm").contains(document.activeElement)) return;
  $("#labA").value = S.settings.labA || ""; $("#labB").value = S.settings.labB || "";
  $("#metDate").value = S.settings.metDate || "";
  if (document.activeElement !== $("#defRem")) $("#defRem").value = String(S.settings.defRem ?? 0);
  $("#babyNameIn").value = S.settings.babyName || ""; $("#babyBirth").value = S.settings.babyBirth || "";
}
async function saveSettings(ev) {
  ev.preventDefault();
  const s = { labA: $("#labA").value.trim(), labB: $("#labB").value.trim(), metDate: $("#metDate").value, babyName: $("#babyNameIn").value.trim(), babyBirth: $("#babyBirth").value };
  try { await S.store.saveSettings(s); $("#setOk").textContent = "저장했어요."; setTimeout(() => $("#setOk").textContent = "", 2500); }
  catch (e) { $("#setOk").textContent = ""; notice("설정을 저장하지 못했어요. 다시 시도해 주세요."); }
}
function renderHeader() {
  const m = S.settings.metDate;
  const el = $("#dday");
  if (m) { const n = dayDiff(m, ymd(new Date())); el.textContent = n >= 0 ? `우리 D+${n + 1}` : `D-${-n}`; el.hidden = false; } else el.hidden = true;
}

/* ---------- 화면 모드 ---------- */
function lunarOn() { try { return localStorage.getItem("uri-lunar") === "1"; } catch { return false; } }
function setLunar(on) { try { on ? localStorage.setItem("uri-lunar", "1") : localStorage.removeItem("uri-lunar"); } catch {} $("#lunarOn").checked = on; renderCal(); }
function themeNow() { try { return localStorage.getItem("uri-theme") || "auto"; } catch { return "auto"; } }
function applyTheme(mode) {
  const root = document.documentElement;
  if (mode === "light" || mode === "dark") root.dataset.theme = mode; else delete root.dataset.theme;
  try { mode === "auto" ? localStorage.removeItem("uri-theme") : localStorage.setItem("uri-theme", mode); } catch {}
  const dark = mode === "dark" || (mode === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.querySelector('meta[name="theme-color"]').setAttribute("content", dark ? "#18245f" : "#2445c8");
  document.querySelectorAll("[data-theme-set]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.themeSet === mode)));
}

/* ---------- 이 폰 알림 켜기 ---------- */
function notiSupported() { return "Notification" in window && "serviceWorker" in navigator && S.store?.enablePush; }
function renderNoti() {
  const st = $("#notiStatus"), on = $("#notiOn"), test = $("#notiTest");
  if (!notiSupported()) { st.textContent = S.store?.mode === "demo" ? "미리보기 모드에서는 알림을 쓸 수 없어요." : "이 브라우저는 알림을 지원하지 않아요. 설치한 부부대공 앱이나 Chrome에서 열어 주세요."; on.hidden = true; test.hidden = true; return; }
  const p = Notification.permission;
  let saved = false; try { saved = localStorage.getItem("uri-push") === "1"; } catch {}
  if (p === "denied") { st.textContent = blockedHelp(); on.textContent = "허용했어요, 다시 연결하기"; on.hidden = false; test.hidden = true; return; }
  if (p === "granted" && saved) { st.textContent = "이 폰에서 알림을 받고 있어요. 일정을 만들 때 알림 시점을 골라 주세요. 알림은 1~2분쯤 늦게 올 수 있어요."; on.textContent = "알림 다시 연결하기"; on.hidden = false; test.hidden = false; return; }
  st.textContent = "켜 두면 이 달력방 사람들의 폰에 일정 알림이 와요. 각자 폰에서 한 번씩 켜 주세요.";
  on.textContent = "이 폰에서 알림 받기"; on.hidden = false; test.hidden = true;
}
// 폰에서 알림이 막혀 있을 때 기기별 안내
function blockedHelp() {
  const ua = navigator.userAgent, ios = /iPhone|iPad|iPod/.test(ua);
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  if (ios && !standalone) return "아이폰은 사파리 탭에서는 알림을 받을 수 없어요. 공유 → '홈 화면에 추가'로 아이콘을 만든 뒤, 그 아이콘으로 열어서 다시 눌러 주세요.";
  if (ios) return "알림이 막혀 있어요. 아이폰 설정 → 알림 → 부부대공에서 '알림 허용'을 켠 뒤 다시 눌러 주세요.";
  if (standalone) return "알림이 막혀 있어요. 폰 설정 → 애플리케이션 → 부부대공 → 알림에서 '알림 허용'을 켠 뒤, 앱을 다시 열고 눌러 주세요.";
  return "알림이 막혀 있어요. 주소창 왼쪽 아이콘 → 권한 → 알림을 '허용'으로 바꾸고(또는 폰 설정 → 애플리케이션 → Chrome → 알림 켜기) 새로고침한 뒤 다시 눌러 주세요.";
}
async function enableNoti() {
  const on = $("#notiOn"); on.disabled = true; $("#notiStatus").textContent = "알림을 연결하는 중이에요…";
  try {
    const p = await Notification.requestPermission();
    if (p !== "granted") { renderNoti(); return; }
    await S.store.enablePush();
    try { localStorage.setItem("uri-push", "1"); } catch {}
    renderNoti();
  } catch (e) {
    console.error(e);
    const why = String(e?.code || e?.message || e).slice(0, 80);
    $("#notiStatus").textContent = /permission-blocked|permission-default|denied/i.test(why)
      ? blockedHelp()
      : `알림을 연결하지 못했어요. 다시 눌러 주세요. (오류 내용: ${why})`;
  }
  finally { on.disabled = false; }
}
async function testNoti() {
  if (S.store?.testPush) {
    const b = $("#notiTest"); b.disabled = true;
    $("#notiStatus").textContent = "시험 알림을 요청하는 중이에요…";
    try {
      await S.store.testPush();
      $("#notiStatus").textContent = "요청했어요. 1분 안에 '부부대공 알림 시험' 알림이 오면 정상이에요. 앱을 닫거나 화면을 꺼 두고 기다려 보세요. 안 오면 아래 안내를 확인해 주세요.";
      $("#notiHelp").hidden = false;
    } catch (e) { console.error(e); $("#notiStatus").textContent = `시험 알림을 요청하지 못했어요. (${String(e?.code || e?.message || e).slice(0, 60)})`; }
    finally { b.disabled = false; }
    return;
  }
  try { const reg = await navigator.serviceWorker.ready; await reg.showNotification("부부대공", { body: "알림이 이렇게 보여요.", icon: "icons/icon-192.png", tag: "test" }); }
  catch { $("#notiStatus").textContent = "시험 알림을 띄우지 못했어요."; }
}

/* ---------- 주기 (생리 기록·예정일·가임기 예측) ---------- */
// 기록은 rooms/{방}/cycles { start, end } 에 저장되고 달력방 멤버가 함께 봐요.
// 상대방 폰 알림은 예측 요약(settings.cyNoti)만 보고 보내므로 서버가 따로 읽는 문서가 늘지 않아요.
const CY = { loaded: false, t: 0, dateTouched: false, editing: null };
const CYL = { p: "생리 기간", pp: "생리 예정", f: "가임기", o: "배란 예정일" };
const CYC = { p: "var(--cy)", pp: "var(--cy)", f: "var(--cy-o)", o: "var(--cy-o)" };
const cyOn = () => !!S.settings.cycleOn;
const avgOf = a => Math.round(a.reduce((x, y) => x + y, 0) / a.length);
const md = s => { const d = parse(s); return `${d.getMonth() + 1}월 ${d.getDate()}일`; };
function cycleCalc() {
  const today = ymd(new Date());
  const list = (S.cycles || []).filter(c => /^\d{4}-\d{2}-\d{2}$/.test(c.start || "")).slice().sort((a, b) => a.start.localeCompare(b.start));
  const lens = [];
  for (let i = 1; i < list.length; i++) { const d = dayDiff(list[i - 1].start, list[i].start); if (d >= 15 && d <= 60) lens.push(d); }
  const recent = lens.slice(-6), autoLen = recent.length ? avgOf(recent) : 0;
  // 기록이 2번 이상 쌓이면 최근 기록으로, 그 전에는 직접 넣은 값(없으면 28일)으로 계산해요
  const len = recent.length >= 2 ? autoLen : (Number(S.settings.cycleLen) || autoLen || 28);
  const pl = list.filter(c => c.end && c.end >= c.start).map(c => dayDiff(c.start, c.end) + 1).filter(n => n >= 1 && n <= 14).slice(-6);
  const plen = pl.length >= 2 ? avgOf(pl) : (Number(S.settings.periodLen) || (pl.length ? avgOf(pl) : 5));
  const map = new Map(), PRI = { p: 4, pp: 3, o: 2, f: 1 };
  const put = (k, t) => { if ((PRI[map.get(k)] || 0) < PRI[t]) map.set(k, t); };
  const fert = ov => { for (let i = -5; i <= 1; i++) put(addDays(ov, i), i === 0 ? "o" : "f"); };
  const last = list[list.length - 1];
  let ongoing = null;
  list.forEach((c, i) => {
    let end = c.end && c.end >= c.start ? c.end : null;
    if (!end) {
      if (c === last && c.start <= today && dayDiff(c.start, today) < 15) {   // 지금 진행 중
        ongoing = c; end = today;
        for (let k = 1; dayDiff(c.start, addDays(today, k)) < plen; k++) put(addDays(today, k), "pp");
      } else end = addDays(c.start, plen - 1);
    }
    for (let d = c.start; d <= end && dayDiff(c.start, d) < 15; d = addDays(d, 1)) put(d, "p");
    const nx = list[i + 1]; if (nx && dayDiff(c.start, nx.start) >= 15) fert(addDays(nx.start, -14));
  });
  let next = null, late = 0;
  if (last) {
    next = addDays(last.start, len);
    while (dayDiff(next, today) > 7) next = addDays(next, len);   // 기록 없이 일주일 넘게 지나면 다음 주기로 넘겨요
    if (today > next) late = dayDiff(next, today);
    for (let k = 0; k < 6; k++) {
      const st = addDays(next, k * len);
      if (k || !late) for (let j = 0; j < plen; j++) put(addDays(st, j), "pp");
      fert(addDays(st, -14));
    }
  }
  let ov = next ? addDays(next, -14) : null;
  if (ov && dayDiff(ov, today) > 1) ov = addDays(next, len - 14);
  return { today, list, len, autoLen, nLens: recent.length, plen, map, next, late, ongoing, ov };
}
function cyOwnerName() { const o = S.settings.cycleOwner; return o ? nameOf(o, "") : ""; }
function fillOwnerSel(sel) {
  const r = S.room || {}, members = r.members || [];
  const cur = S.settings.cycleOwner || S.store?.myEmail?.() || members[0] || "";
  sel.innerHTML = members.map(m => `<option value="${esc(m)}"${m === cur ? " selected" : ""}>${esc(nameOf(m, ""))}${m === S.store?.myEmail?.() ? " (나)" : ""}</option>`).join("") || `<option value="">나</option>`;
}
function fillPartnerSel() {
  const members = (S.room || {}).members || [], owner = S.settings.cycleOwner || "";
  const others = members.filter(m => m !== owner);
  const cur = S.settings.cyPartner || (others.length === 1 ? others[0] : "");
  $("#cyPartner").innerHTML = `<option value="">고르지 않음 (관계 기록 안 씀)</option>` + others.map(m => `<option value="${esc(m)}"${m === cur ? " selected" : ""}>${esc(nameOf(m, ""))}${m === S.store?.myEmail?.() ? " (나)" : ""}</option>`).join("");
}
function cycleDayText(st, day) {
  const t = st.map.get(day); if (!t) return "";
  if (t === "p") { const c = [...st.list].reverse().find(c => c.start <= day && dayDiff(c.start, day) < 15); return c ? `생리 ${dayDiff(c.start, day) + 1}일째` : CYL.p; }
  return CYL[t];
}
function renderCycle() {
  renderIntimacy();
  const on = cyOn();
  $("#cyEmpty").hidden = on; $("#cyMain").hidden = !on;
  if (!on) { fillOwnerSel($("#cyOwner")); return; }
  const st = cycleCalc(), who = cyOwnerName();
  $("#cyWho").textContent = who ? `${who}의 주기` : "주기";
  let big, sub, more = "";
  if (!st.list.length) { big = "기록을 시작해요"; sub = "가장 최근 생리 시작일을 아래에 넣어 주세요."; }
  else if (st.ongoing) { big = `생리 ${dayDiff(st.ongoing.start, st.today) + 1}일째`; sub = `보통 ${st.plen}일쯤 이어져요. 끝나면 아래 버튼을 눌러 주세요.`; }
  else if (st.late) { big = `${st.late}일 늦어지고 있어요`; sub = `예정일은 ${nice(st.next)}였어요.`; }
  else { const d = dayDiff(st.today, st.next); big = d === 0 ? "오늘 생리 예정일" : `생리 예정 D-${d}`; sub = `다음 생리 예정 ${nice(st.next)}`; }
  if (st.list.length) {
    const t = st.map.get(st.today);
    const fs = st.ov ? `가임기 ${md(addDays(st.ov, -5))}~${md(addDays(st.ov, 1))} · 배란 예정 ${md(st.ov)}` : "";
    more = (t === "o" ? "오늘은 배란 예정일이에요. " : t === "f" ? "오늘은 가임기예요. " : "") + fs;
  }
  $("#cyBig").textContent = big; $("#cySub").textContent = sub; $("#cyMore").textContent = more;
  $("#cyBtn").textContent = st.ongoing ? "생리 끝났어요" : "생리 시작했어요";
  if (!CY.dateTouched) $("#cyDate").value = st.today;
  $("#cyDate").max = st.today;
  const rows = [...st.list].reverse().slice(0, 24);
  $("#cyList").innerHTML = rows.length ? rows.map(c => {
    const i = st.list.indexOf(c), nx = st.list[i + 1];
    const days = c.end && c.end >= c.start ? `${dayDiff(c.start, c.end) + 1}일` : (c === st.ongoing ? "진행 중" : "끝난 날 미기록");
    const cyc = nx ? ` · 주기 ${dayDiff(c.start, nx.start)}일` : "";
    return `<li class="item" data-cy="${esc(c.id)}"><span class="bar" style="background:var(--cy)"></span><span class="main"><span class="t">${esc(nice(c.start))}${c.end ? ` ~ ${esc(md(c.end))}` : ""}</span><br><span class="m">${days}${cyc}${authorOf(c) ? ` · ${esc(authorOf(c))} 기록` : ""}</span></span></li>`;
  }).join("") : `<li class="empty-line">아직 기록이 없어요.</li>`;
  $("#cyAuto").textContent = st.nLens >= 2 ? `최근 기록 ${st.nLens + 1}번으로 계산한 평균 주기는 ${st.autoLen}일, 생리 기간은 ${st.plen}일이에요. 기록이 쌓이면 자동으로 맞춰져요.` : "기록이 3번 이상 쌓이면 평균 주기를 자동으로 계산해요. 그 전에는 아래 값으로 예측해요.";
  if (document.activeElement?.closest?.("#cySet")) return;   // 고치는 중에는 덮어쓰지 않아요
  $("#cyLen").value = S.settings.cycleLen || ""; $("#cyPlen").value = S.settings.periodLen || "";
  $("#cyBefore").value = String(S.settings.cyBefore ?? 2); $("#cyOvul").checked = S.settings.cyOvul !== false;
  $("#cyTo").value = S.settings.cyTo || "all"; fillOwnerSel($("#cyOwner2")); fillPartnerSel(); $("#cyFbFrom").value = S.settings.cyFbFrom || "owner";
}
const numIn = (v, lo, hi) => { const n = parseInt(v, 10); return n >= lo && n <= hi ? n : 0; };
async function cyStart(ev) {
  ev.preventDefault();
  const first = $("#cyFirst").value, today = ymd(new Date());
  if (first && first > today) { $("#cyErr0").textContent = "앞으로의 날짜는 넣을 수 없어요."; return; }
  try {
    await S.store.saveSettings({ cycleOn: true, cycleOwner: $("#cyOwner").value || "", cycleLen: numIn($("#cyLen0").value, 15, 60), periodLen: numIn($("#cyPlen0").value, 1, 14), cyBefore: S.settings.cyBefore ?? 2, cyOvul: S.settings.cyOvul !== false, cyTo: S.settings.cyTo || "all", cyPartner: S.settings.cyPartner || (((S.room || {}).members || []).filter(m => m !== ($("#cyOwner").value || "")).length === 1 ? ((S.room || {}).members || []).find(m => m !== $("#cyOwner").value) : "") });
    if (first && !(S.cycles || []).some(c => c.start === first)) await S.store.addCycle({ start: first, end: "" });
    $("#cyErr0").textContent = "";
  } catch (e) { console.error(e); $("#cyErr0").textContent = "저장하지 못했어요. 다시 눌러 주세요."; }
}
async function cyAction() {
  const st = cycleCalc(), d = $("#cyDate").value || st.today;
  const err = m => { $("#cyErr").textContent = m; };
  if (d > st.today) return err("앞으로의 날짜는 기록할 수 없어요.");
  try {
    if (st.ongoing) {
      if (d < st.ongoing.start) return err("시작한 날보다 앞선 날짜예요.");
      await S.store.updateCycle(st.ongoing.id, { end: d });
    } else {
      if (st.list.some(c => Math.abs(dayDiff(c.start, d)) < 10)) return err("그 날 가까이에 이미 기록이 있어요. 아래 기록을 눌러 고쳐 주세요.");
      await S.store.addCycle({ start: d, end: "" });
    }
    err(""); CY.dateTouched = false;
  } catch (e) { console.error(e); err("저장하지 못했어요. 다시 눌러 주세요."); }
}
async function cySaveSet(ev) {
  ev.preventDefault();
  try {
    await S.store.saveSettings({ cycleLen: numIn($("#cyLen").value, 15, 60), periodLen: numIn($("#cyPlen").value, 1, 14), cyBefore: Number($("#cyBefore").value), cyOvul: $("#cyOvul").checked, cyTo: $("#cyTo").value, cycleOwner: $("#cyOwner2").value || S.settings.cycleOwner || "", cyPartner: $("#cyPartner").value || "", cyFbFrom: $("#cyFbFrom").value });
    $("#cySetOk").textContent = "저장했어요."; document.activeElement?.blur?.();
    setTimeout(() => { $("#cySetOk").textContent = ""; }, 2500);
  } catch (e) { console.error(e); $("#cySetOk").textContent = "저장하지 못했어요."; }
}
function openCy(id) {
  const c = (S.cycles || []).find(x => x.id === id); if (!c) return;
  CY.editing = c; $("#cyS").value = c.start; $("#cyE").value = c.end || ""; $("#cyDErr").textContent = "";
  const del = $("#cyDel"); del.textContent = "삭제"; delete del.dataset.armed;
  $("#cyDlg").showModal();
}
async function cySaveEdit(ev) {
  ev.preventDefault();
  const s = $("#cyS").value, e = $("#cyE").value, today = ymd(new Date());
  if (!s) return; if (s > today || (e && e > today)) { $("#cyDErr").textContent = "앞으로의 날짜는 넣을 수 없어요."; return; }
  if (e && e < s) { $("#cyDErr").textContent = "끝난 날이 시작한 날보다 앞서요."; return; }
  if (e && dayDiff(s, e) > 14) { $("#cyDErr").textContent = "생리 기간은 15일을 넘을 수 없어요."; return; }
  try { await S.store.updateCycle(CY.editing.id, { start: s, end: e || "" }); $("#cyDlg").close(); }
  catch (er) { console.error(er); $("#cyDErr").textContent = "저장하지 못했어요."; }
}
// 알림 서버가 읽을 예측 요약을 달력방 설정에 맞춰 둬요 (바뀐 경우에만 저장)
const stable = o => JSON.stringify(Object.keys(o || {}).sort().map(k => [k, o[k]]));
function syncCyNoti() {
  if (!CY.loaded || !S.started || !S.store?.saveSettings) return;
  const st = cyOn() ? cycleCalc() : null;
  const want = st && st.next ? { on: true, next: st.next, len: st.len, before: Number(S.settings.cyBefore ?? 2), ovul: S.settings.cyOvul !== false, to: S.settings.cyTo || "all", owner: S.settings.cycleOwner || "" } : { on: false };
  clearTimeout(CY.t);
  if (stable(want) === stable(S.settings.cyNoti || { on: false })) return;
  CY.t = setTimeout(() => S.store.saveSettings({ cyNoti: want }).catch(() => {}), 1500);
}

/* ---------- 관계 기록 (주기 주인과 파트너 두 사람만) ---------- */
const PROT = [["condom", "콘돔"], ["pill", "피임약 복용 중"], ["withdrawal", "질외사정"], ["after", "사후피임약"], ["none", "피임 안 함"]];
const FB_TAGS = ["최고였어요", "다정했어요", "편안했어요", "더 천천히", "더 길게", "조금 아팠어요", "피곤했어요", "다음엔 피임 꼭"];
const IN = { list: [], editing: null, fbFor: null, rate: 0 };
const inPair = () => { const o = (S.settings.cycleOwner || "").toLowerCase(), p = (S.settings.cyPartner || "").toLowerCase(); return o && p && o !== p ? [o, p] : null; };
const inMine = () => { const pr = inPair(), me = S.store?.myEmail?.() || ""; return !!(pr && pr.includes(me)); };
const protText = r => (r.prot || []).map(k => (PROT.find(p => p[0] === k) || [])[1]).filter(Boolean).join(", ") || "피임 기록 없음";
// 가임기에 콘돔·피임약 없이 기록하면 임신 가능성을 알려 줘요 (참고용)
function inRisk(r) {
  if (!cyOn() || !r?.date) return "";
  const t = cycleCalc().map.get(r.date), pr = r.prot || [];
  if ((t === "f" || t === "o") && !pr.includes("condom") && !pr.includes("pill")) return `${t === "o" ? "배란 예정일" : "가임기"}에 콘돔·피임약 없이 기록됐어요. 임신 가능성이 있어요.`;
  return "";
}
function fbText(fb) {
  if (!fb) return "";
  const h = fb.rate ? "♥".repeat(fb.rate) + "♡".repeat(5 - fb.rate) : "";
  return [h, (fb.tags || []).join(" · "), fb.text].filter(Boolean).map(esc).join("<br>");
}
function renderIntimacy() {
  const box = $("#inBox"), setup = $("#inSetup");
  if (!box) return;
  const pr = inPair(), mine = inMine();
  box.hidden = !cyOn() || !mine;
  setup.hidden = !cyOn() || !!pr;
  if (box.hidden) return;
  const me = S.store.myEmail(), other = pr.find(x => x !== me);
  $("#inWho").textContent = `${nameOf(pr[0], "")}님과 ${nameOf(pr[1], "")}님 두 사람만 볼 수 있어요. 달력방의 다른 멤버에게는 보이지 않아요.`;
  const rows = IN.list.filter(r => r.date).sort((a, b) => (b.date + (b.time || "")).localeCompare(a.date + (a.time || ""))).slice(0, 20);
  $("#inList").innerHTML = rows.length ? rows.map(r => {
    const fb = r.feedback || {}, theirs = fb[other], minefb = fb[me], risk = inRisk(r);
    const badge = [theirs && `💌 ${esc(nameOf(other, ""))}님 피드백 ${theirs.rate ? "♥".repeat(theirs.rate) : ""}`, minefb && "보낸 피드백 있음"].filter(Boolean).join(" · ");
    return `<li class="item" data-fb="${esc(r.id)}"><span class="bar" style="background:var(--cy)"></span><span class="main"><span class="t">${esc(nice(r.date))}${r.time ? " " + esc(r.time) : ""}</span><br><span class="m">${esc(protText(r))}${risk ? ` · <b style="color:var(--cy-ink)">임신 가능성</b>` : ""}</span>${badge ? `<br><span class="m">${badge}</span>` : ""}</span><span class="when"><button type="button" class="text-btn in-edit" data-inedit="${esc(r.id)}">고치기</button></span></li>`;
  }).join("") : `<li class="empty-line">아직 기록이 없어요.</li>`;
}
function renderProt(sel) { $("#inProt").innerHTML = PROT.map(([k, l]) => `<label><input type="checkbox" value="${k}" ${sel.includes(k) ? "checked" : ""}><span style="color:var(--ink)">${l}</span></label>`).join(""); }
function inProtSel() { return [...document.querySelectorAll("#inProt input:checked")].map(i => i.value); }
function inRiskShow() { const t = inRisk({ date: $("#inDate").value, prot: inProtSel() }); $("#inRisk").textContent = t; $("#inRisk").hidden = !t; }
function openIn(r) {
  IN.editing = r || null;
  $("#inTitle").textContent = r ? "관계 기록 고치기" : "관계 기록";
  $("#inDate").value = r?.date || (S.sel <= ymd(new Date()) ? S.sel : ymd(new Date())); $("#inDate").max = ymd(new Date());
  $("#inTime").value = r?.time || ""; $("#inNote").value = r?.note || "";
  renderProt(r?.prot || []); inRiskShow();
  $("#inErr").textContent = ""; const d = $("#inDel"); d.hidden = !r; d.textContent = "삭제"; delete d.dataset.armed;
  $("#inDlg").showModal();
}
async function saveIn(ev) {
  ev.preventDefault();
  const pr = inPair(); if (!pr) return;
  const date = $("#inDate").value; if (!date) { $("#inErr").textContent = "날짜를 골라 주세요."; return; }
  if (date > ymd(new Date())) { $("#inErr").textContent = "앞으로의 날짜는 기록할 수 없어요."; return; }
  let prot = inProtSel(); if (prot.includes("none") && prot.length > 1) prot = prot.filter(k => k !== "none");
  const data = { date, time: $("#inTime").value || "", prot, note: $("#inNote").value.trim() };
  try {
    if (IN.editing) await S.store.updateIntimacy(IN.editing.id, data);
    else await S.store.addIntimacy({ ...data, who: pr });
    $("#inDlg").close();
  } catch (e) { console.error(e); $("#inErr").textContent = e?.code === "permission-denied" ? "아직 서버 보안 규칙이 적용되지 않았어요. 잠시 뒤 다시 해 주세요." : "저장하지 못했어요. 다시 눌러 주세요."; }
}
function renderRate() { $("#fbRate").innerHTML = [1, 2, 3, 4, 5].map(n => `<button type="button" role="radio" aria-checked="${n === IN.rate}" aria-label="하트 ${n}개" data-rate="${n}" class="${n <= IN.rate ? "on" : ""}">♥</button>`).join(""); }
function openFb(id) {
  const r = IN.list.find(x => x.id === id); if (!r) return;
  IN.fbFor = r;
  const me = S.store.myEmail(), other = (r.who || []).find(x => x !== me) || "", fb = r.feedback || {};
  $("#fbFor").textContent = `${nice(r.date)}${r.time ? " " + r.time : ""} · ${protText(r)}${r.note ? " · " + r.note : ""}`;
  $("#fbTheirs").innerHTML = fb[other] ? `<div class="fb-card"><b>${esc(nameOf(other, ""))}님이 보낸 피드백</b><br>${fbText(fb[other])}</div>` : "";
  const can = canSendFb();
  $("#fbWrite").hidden = !can; $("#fbSend").hidden = !can;
  $("#fbNone").hidden = can || !!fb[other];
  $("#fbDlg").querySelector("h2").textContent = can ? "피드백 보내기" : "받은 피드백";
  const m = fb[me] || {};
  IN.rate = m.rate || 0; renderRate();
  $("#fbTags").innerHTML = FB_TAGS.map(t => `<label><input type="checkbox" value="${esc(t)}" ${(m.tags || []).includes(t) ? "checked" : ""}><span style="color:var(--ink)">${esc(t)}</span></label>`).join("");
  $("#fbText").value = m.text || ""; $("#fbErr").textContent = "";
  $("#fbSend").textContent = fb[me] ? "다시 보내기" : `${nameOf(other, "") || "상대방"}님에게 보내기`;
  $("#fbDlg").showModal();
}
// 기본은 주기 주인(아내)만 보낼 수 있어요. 설정에서 "두 사람 모두"로 바꿀 수 있어요
function canSendFb() { const me = S.store?.myEmail?.() || ""; return S.settings.cyFbFrom === "both" ? inMine() : !!me && me === String(S.settings.cycleOwner || "").toLowerCase(); }
async function sendFb(ev) {
  ev.preventDefault();
  if (!canSendFb()) return;
  const tags = [...document.querySelectorAll("#fbTags input:checked")].map(i => i.value), text = $("#fbText").value.trim();
  if (!IN.rate && !tags.length && !text) { $("#fbErr").textContent = "하트나 한마디 중 하나는 골라 주세요."; return; }
  try { await S.store.sendFeedback(IN.fbFor.id, { rate: IN.rate, tags, text }); $("#fbDlg").close(); }
  catch (e) { console.error(e); $("#fbErr").textContent = "보내지 못했어요. 다시 눌러 주세요."; }
}

/* ---------- 대한민국 공휴일 ----------
   holidays.json(매주 자동 갱신, 선거일·임시공휴일 포함)과 자체 계산(대체공휴일 포함)을 합쳐요.
   둘 다 있는 날은 holidays.json 이름을 써요. */
const HOL = { json: {}, cache: new Map() };
fetch("holidays.json", { cache: "no-cache" }).then(r => r.ok ? r.json() : null).then(j => {
  if (j && j.days) { HOL.json = j.days; HOL.cache.clear(); if (S.store) renderCal(); }
}).catch(() => {});
function holidaysOf(year) {
  if (HOL.cache.has(year)) return HOL.cache.get(year);
  const m = { ...ruleHolidays(year, LUNAR_FMT ? lunarOf : null) };
  for (const [d, n] of Object.entries(m)) if (n === "대체공휴일") m[d] = "대체공휴일";
  for (const [d, n] of Object.entries(HOL.json)) if (d.startsWith(year + "-")) m[d] = n;
  HOL.cache.set(year, m); return m;
}
// 달력 칸에 들어가도록 짧게 (전체 이름은 아래 목록에 보여요)
const HOL_SHORT = { "부처님오신날": "석가탄신일", "설날 연휴": "설 연휴", "추석 연휴": "추석 연휴", "크리스마스": "성탄절", "새해첫날": "신정" };
function holShort(n) { const f = n.split("·")[0]; return /^(대체공휴일|쉬는 날)/.test(f) ? "대체공휴일" : (HOL_SHORT[f] || f); }
const holidayOf = day => holidaysOf(Number(day.slice(0, 4)))[day] || "";

/* ---------- 기념일·D-day ---------- */
// 저장: 달력방 설정 annivs[{ id, name, date, type: yearly|once|count, lunar, years, alert }]
// 처음 만난 날(metDate)과 아기 생일(babyBirth)은 따로 저장하지 않고 자동으로 100일·주년·돌을 계산해요.
// 알림 서버도 같은 설정만 보고 계산하므로 읽는 문서가 늘지 않아요.
const AN = { editing: null };
const isLeapY = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const sameMD = (a, b) => { const A = a.slice(5), B = b.slice(5); return A === B || (A === "02-29" && B === "02-28" && !isLeapY(Number(b.slice(0, 4)))); };
const anMile = n => (n % 100 === 0 && n <= 1000) || n % 1000 === 0;
function annivItems() {
  const st = S.settings, today = ymd(new Date()), ba = Number(st.builtinAlert ?? 1);
  const out = (Array.isArray(st.annivs) ? st.annivs : []).filter(a => a && a.name && /^\d{4}-\d{2}-\d{2}$/.test(a.date || ""));
  if (st.metDate) out.push({ id: "_met", name: "우리", date: st.metDate, type: "count", years: true, alert: ba, builtin: true });
  if (st.babyBirth) {
    const bn = st.babyName || "아기";
    out.push(st.babyBirth > today ? { id: "_baby", name: `${bn} 출산 예정일`, date: st.babyBirth, type: "once", alert: ba, builtin: true }
      : { id: "_baby", name: bn, date: st.babyBirth, type: "count", baby: true, alert: ba, builtin: true });
  }
  return out;
}
// 그날이 기념일이면 보여 줄 이름을, 아니면 "" (한국식으로 시작한 날을 1일로 세요: 100일 = 시작일 + 99일)
function annivOn(a, day) {
  if (day < a.date) return "";
  if (a.type === "once") return day === a.date ? a.name : "";
  const k = Number(day.slice(0, 4)) - Number(a.date.slice(0, 4));
  if (a.type === "count") {
    if (k > 0 && sameMD(a.date, day)) return a.baby ? (k === 1 ? `${a.name} 돌` : `${a.name} ${k}번째 생일`) : `${a.name} ${k}주년`;
    const n = dayDiff(a.date, day) + 1;
    return anMile(n) || (a.baby && n === 50) ? `${a.name} ${n}일` : "";
  }
  if (a.lunar ? !(day === a.date || lunarMatch({ date: a.date }, day, false)) : !sameMD(a.date, day)) return "";
  return a.years && k > 0 ? `${a.name} ${k}주년` : a.name;
}
function annivNext(a, today) {
  for (let i = 0; i <= 1100; i++) { const d = addDays(today, i), l = annivOn(a, d); if (l) return { day: d, label: l, left: i, a }; }
  return null;
}
const dText = left => left === 0 ? "오늘" : `D-${left}`;
function renderAnniv() {
  const today = ymd(new Date()), items = annivItems();
  const nx = items.map(a => annivNext(a, today)).filter(Boolean).sort((x, y) => x.left - y.left);
  $("#annivStrip").innerHTML = nx.slice(0, 8).map(n => `<button type="button" class="an-chip${n.left === 0 ? " today" : ""}" data-an-go="${n.day}"><b>${dText(n.left)}</b>${esc(n.label)}</button>`).join("")
    + `<button type="button" class="an-chip add" data-an-add>+ 기념일</button>`;
  const own = items.filter(a => !a.builtin);
  const TY = { yearly: "매년", once: "D-day", count: "D+" };
  $("#annivList").innerHTML = own.length ? own.map(a => {
    const n = annivNext(a, today), lu = a.lunar ? lunarOf(a.date) : null;
    const when = a.lunar && lu ? `매년 음력 ${lu.m}월 ${lu.d}일` : `${TY[a.type] || ""} · ${nice(a.date)}`;
    return `<li class="item" data-an="${esc(a.id)}"><span class="bar" style="background:#f5a623"></span><span class="main"><span class="t">${esc(a.name)}</span><br><span class="m">${esc(when)}${n ? ` · 다음 ${esc(md(n.day))} (${dText(n.left)})` : a.type === "once" ? ` · 지난 날 (D+${dayDiff(a.date, today)})` : ""}</span></span></li>`;
  }).join("") : `<li class="empty-line">아직 추가한 기념일이 없어요.</li>`;
  if (!document.activeElement?.closest?.("#annivBox")) $("#builtinAlert").value = String(S.settings.builtinAlert ?? 1);
}
function anTypeSel() { return (document.querySelector("#anType input:checked") || {}).value || "yearly"; }
function anSync() {
  const t = anTypeSel();
  $("#anLunarRow").hidden = t !== "yearly" || !LUNAR_FMT; $("#anYearsRow").hidden = t !== "yearly";
  const d = $("#anDate").value, lu = d && lunarOf(d);
  $("#anHint").textContent = t === "yearly" && $("#anLunar").checked && lu ? `음력 ${lu.leap ? "윤" : ""}${lu.m}월 ${lu.d}일로 매년 챙겨요.${lu.leap ? " (윤달은 평달 같은 날로 챙겨요)" : ""}`
    : t === "count" ? "시작한 날을 1일로 세서 100일·200일…1000일과 매년 주년을 알려 줘요." : t === "once" ? "그날까지 남은 날을 세요." : "";
}
function openAn(a) {
  AN.editing = a || null;
  $("#anTitle").textContent = a ? "기념일 고치기" : "기념일 추가";
  $("#anPreset").hidden = !!a;
  $("#anName").value = a?.name || ""; $("#anDate").value = a?.date || "";
  document.querySelector(`#anType input[value="${a?.type || "yearly"}"]`).checked = true;
  $("#anLunar").checked = !!a?.lunar; $("#anYears").checked = a ? !!a.years : true;
  $("#anAlert").value = String(a?.alert ?? 1);
  $("#anErr").textContent = ""; const del = $("#anDel"); del.hidden = !a; del.textContent = "삭제"; delete del.dataset.armed;
  anSync(); $("#anDlg").showModal();
}
const AN_PRESET = {
  wed: { name: "결혼기념일", type: "yearly", years: true, lunar: false },
  bday: { name: "생일", type: "yearly", years: false, lunar: false },
  parent: { name: "부모님 생신", type: "yearly", years: false, lunar: true },
  dday: { name: "", type: "once", years: false, lunar: false }
};
async function saveAnnivs(list) { await S.store.saveSettings({ annivs: list }); }
async function saveAn(ev) {
  ev.preventDefault();
  const name = $("#anName").value.trim(), date = $("#anDate").value, type = anTypeSel();
  if (!name) { $("#anErr").textContent = "이름을 적어 주세요."; return; }
  if (!date) { $("#anErr").textContent = "날짜를 골라 주세요."; return; }
  const item = { id: AN.editing?.id || Math.random().toString(36).slice(2, 10), name, date, type,
    lunar: type === "yearly" && $("#anLunar").checked && !!LUNAR_FMT, years: type === "yearly" && $("#anYears").checked, alert: Number($("#anAlert").value) };
  const cur = Array.isArray(S.settings.annivs) ? S.settings.annivs : [];
  const list = AN.editing ? cur.map(x => x.id === item.id ? item : x) : [...cur, item];
  try { await saveAnnivs(list.slice(0, 40)); $("#anDlg").close(); }
  catch (e) { console.error(e); $("#anErr").textContent = "저장하지 못했어요. 다시 눌러 주세요."; }
}

/* ---------- 베타 사용자 관리 (개발자만) ---------- */
let allowUnsub = null;
async function renderAdmin() {
  const box = $("#adminBox");
  const on = S.store?.mode === "firebase" && !!(await S.store.isAdminNow?.());
  box.hidden = !on;
  if (!on || allowUnsub) return;
  allowUnsub = S.store.onAllowList(list => {
    $("#allowList").innerHTML = list.length ? list.sort((a, b) => a.email.localeCompare(b.email)).map(a => `<li class="item"><span class="bar" style="background:var(--accent)"></span><span class="main"><span class="t">${esc(a.email)}</span></span><span class="when"><button type="button" class="text-btn danger" data-unallow="${esc(a.email)}">허가 취소</button></span></li>`).join("")
      : `<li class="empty-line">아직 따로 허가한 계정이 없어요. (처음부터 쓰던 두 계정은 늘 허가돼요)</li>`;
  }, e => { $("#allowErr").textContent = "목록을 불러오지 못했어요. 보안 규칙이 적용될 때까지 1분쯤 기다려 주세요."; console.warn(e); });
}
async function allowAddNow() {
  const v = $("#allowEmail").value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { $("#allowErr").textContent = "이메일을 확인해 주세요."; return; }
  try { await S.store.allowAdd(v); $("#allowEmail").value = ""; $("#allowErr").textContent = ""; }
  catch (e) { console.error(e); $("#allowErr").textContent = "허가하지 못했어요. 다시 눌러 주세요."; }
}

/* ================= 생활 기능 =================
   - 할 일·장보기(todos), 지출(expenses), 피임약(pills), 몸 상태(daylogs), 키·몸무게(growth): 달력방 하위 컬렉션
   - 집안일 당번(chores), 고정비(bills), 타이머(timer), 알림 설정: 달력방 설정 → 알림 서버가 추가로 읽지 않아요
   - 가져온 구글 캘린더(external): 1시간마다 서버가 받아서 넣어 주고, 앱은 읽기만 해요 */
const L = { todos: [], expenses: [], pills: [], daylogs: [], growth: [], ext: [], list: "todo", expMonth: ymd(new Date()).slice(0, 7), growKind: "weight", chore: null, bill: null };
const won = n => `${Number(n || 0).toLocaleString("ko-KR")}원`;
const DOW_K = ["일", "월", "화", "수", "목", "금", "토"];
const memberOpts = (cur, withBoth) => (withBoth ? `<option value="">같이</option>` : "") + ((S.room || {}).members || []).map(m => `<option value="${esc(m)}"${m === cur ? " selected" : ""}>${esc(nameOf(m, ""))}</option>`).join("");
function startLifeData() {
  if (!S.store.onCol) return;
  const sub = (name, key, after) => S.unsubs.push(S.store.onCol(name, list => { L[key] = list; after(); }, e => console.warn(name, e?.code)));
  sub("todos", "todos", renderTodos);
  sub("expenses", "expenses", renderExpenses);
  sub("pills", "pills", renderPill);
  sub("daylogs", "daylogs", () => { renderBody(); renderCal(); });
  sub("growth", "growth", renderGrowth);
  sub("external", "ext", () => { renderCal(); renderIcs(); });
}
function renderLife() { renderTodos(); renderChores(); renderBills(); renderExpenses(); }

/* ----- 할 일·장보기 ----- */
function renderTodos() {
  document.querySelectorAll("[data-list]").forEach(b => b.setAttribute("aria-selected", String(b.dataset.list === L.list)));
  $("#todoText").placeholder = L.list === "shop" ? "살 것 추가 (예: 기저귀)" : "할 일 추가";
  const mine = L.todos.filter(t => (t.list || "todo") === L.list);
  const ts = t => t.createdAt?.toMillis ? t.createdAt.toMillis() : Number(t.createdAt || 0);
  const open = mine.filter(t => !t.done).sort((a, b) => ts(a) - ts(b)), done = mine.filter(t => t.done).sort((a, b) => ts(b) - ts(a));
  $("#todoList").innerHTML = mine.length ? [...open, ...done].map(t => `<li class="todo${t.done ? " done" : ""}"><button type="button" class="chk" data-todo="${esc(t.id)}" aria-pressed="${!!t.done}" aria-label="${t.done ? "완료 취소" : "완료"}">${t.done ? "✓" : ""}</button><span class="tt">${esc(t.text)}${t.done && t.doneBy ? `<small> · ${esc(nameOf(t.doneBy, ""))}</small>` : ""}</span><button type="button" class="x" data-tododel="${esc(t.id)}" aria-label="삭제">×</button></li>`).join("")
    : `<li class="empty-line">${L.list === "shop" ? "살 것이 없어요." : "할 일이 없어요."}</li>`;
  $("#todoClear").hidden = !done.length;
}
async function addTodo(ev) {
  ev.preventDefault();
  const text = $("#todoText").value.trim(); if (!text) return;
  $("#todoText").value = "";
  try { await S.store.addTo("todos", { text: text.slice(0, 80), list: L.list, done: false, doneBy: "" }); } catch (e) { console.error(e); notice("추가하지 못했어요."); }
}

/* ----- 집안일 당번 ----- */
function chores() { return Array.isArray(S.settings.chores) ? S.settings.chores : []; }
function choresOn(day) { const w = parse(day).getDay(); return chores().filter(c => (c.days || []).includes(w)); }
function renderChores() {
  const list = chores();
  $("#choreList").innerHTML = list.length ? list.map(c => `<li class="item" data-chore="${esc(c.id)}"><span class="bar" style="background:#1fa392"></span><span class="main"><span class="t">🧹 ${esc(c.name)}</span><br><span class="m">${esc(c.who ? nameOf(c.who, "") : "같이")} · ${(c.days || []).slice().sort().map(d => DOW_K[d]).join(", ") || "요일 없음"}</span></span></li>`).join("")
    : `<li class="empty-line">아직 정한 당번이 없어요.</li>`;
}
function openChore(c) {
  L.chore = c || null;
  $("#choreTitle").textContent = c ? "당번 고치기" : "집안일 당번 추가";
  $("#choreName").value = c?.name || "";
  $("#choreWho").innerHTML = memberOpts(c?.who || "", true);
  $("#choreDays").innerHTML = DOW_K.map((d, i) => `<label><input type="checkbox" value="${i}" ${(c?.days || []).includes(i) ? "checked" : ""}><span>${d}</span></label>`).join("");
  $("#choreErr").textContent = ""; const del = $("#choreDel"); del.hidden = !c; del.textContent = "삭제"; delete del.dataset.armed;
  $("#choreDlg").showModal();
}
async function saveChore(ev) {
  ev.preventDefault();
  const name = $("#choreName").value.trim(), days = [...document.querySelectorAll("#choreDays input:checked")].map(i => Number(i.value));
  if (!name) { $("#choreErr").textContent = "할 일을 적어 주세요."; return; }
  if (!days.length) { $("#choreErr").textContent = "요일을 하나 이상 골라 주세요."; return; }
  const item = { id: L.chore?.id || Math.random().toString(36).slice(2, 10), name: name.slice(0, 20), who: $("#choreWho").value, days };
  const list = L.chore ? chores().map(c => c.id === item.id ? item : c) : [...chores(), item];
  try { await S.store.saveSettings({ chores: list.slice(0, 30) }); $("#choreDlg").close(); } catch { $("#choreErr").textContent = "저장하지 못했어요."; }
}

/* ----- 고정비 ----- */
function bills() { return Array.isArray(S.settings.bills) ? S.settings.bills : []; }
// 31일처럼 없는 날은 그 달 마지막 날로
function billDay(b, ym) { const [y, m] = ym.split("-").map(Number), last = new Date(y, m, 0).getDate(); return `${ym}-${String(Math.min(Number(b.day) || 1, last)).padStart(2, "0")}`; }
function billsOn(day) { return bills().filter(b => billDay(b, day.slice(0, 7)) === day); }
function renderBills() {
  const list = bills().slice().sort((a, b) => a.day - b.day);
  const total = list.reduce((s, b) => s + (Number(b.amount) || 0), 0);
  $("#billList").innerHTML = list.length ? list.map(b => `<li class="item" data-bill="${esc(b.id)}"><span class="bar" style="background:#4a6bff"></span><span class="main"><span class="t">💳 ${esc(b.name)}</span><br><span class="m">매달 ${b.day}일${b.amount ? ` · ${won(b.amount)}` : ""}</span></span></li>`).join("")
    + (total ? `<li class="empty-line">한 달 고정비 합계 ${won(total)}</li>` : "")
    : `<li class="empty-line">등록한 고정비가 없어요. (관리비, 보험, 통신비 등)</li>`;
}
function openBill(b) {
  L.bill = b || null;
  $("#billTitle").textContent = b ? "고정비 고치기" : "고정비 추가";
  $("#billName").value = b?.name || ""; $("#billAmt").value = b?.amount || ""; $("#billDay").value = b?.day || "";
  $("#billErr").textContent = ""; const del = $("#billDel"); del.hidden = !b; del.textContent = "삭제"; delete del.dataset.armed;
  $("#billDlg").showModal();
}
async function saveBill(ev) {
  ev.preventDefault();
  const name = $("#billName").value.trim(), day = parseInt($("#billDay").value, 10), amount = Math.max(0, parseInt($("#billAmt").value, 10) || 0);
  if (!name) { $("#billErr").textContent = "이름을 적어 주세요."; return; }
  if (!(day >= 1 && day <= 31)) { $("#billErr").textContent = "1~31일 중에 골라 주세요."; return; }
  const item = { id: L.bill?.id || Math.random().toString(36).slice(2, 10), name: name.slice(0, 20), amount, day };
  const list = L.bill ? bills().map(b => b.id === item.id ? item : b) : [...bills(), item];
  try { await S.store.saveSettings({ bills: list.slice(0, 30) }); $("#billDlg").close(); } catch { $("#billErr").textContent = "저장하지 못했어요."; }
}

/* ----- 지출 ----- */
function renderExpenses() {
  const ym = L.expMonth, [y, m] = ym.split("-").map(Number);
  $("#expHead").textContent = ym === ymd(new Date()).slice(0, 7) ? "이번 달 지출" : `${y}년 ${m}월 지출`;
  if (!$("#expDate").value) $("#expDate").value = ymd(new Date());
  const list = L.expenses.filter(e => (e.date || "").startsWith(ym)).sort((a, b) => b.date.localeCompare(a.date));
  const total = list.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const fixed = bills().reduce((s, b) => s + (Number(b.amount) || 0), 0);
  $("#expSum").innerHTML = `<span><b>${won(total)}</b>기록한 지출</span>${fixed ? `<span><b>${won(fixed)}</b>고정비</span><span><b>${won(total + fixed)}</b>합계</span>` : ""}`;
  $("#expList").innerHTML = list.length ? list.map(e => `<li class="item"><span class="bar" style="background:#f2780c"></span><span class="main"><span class="t">${esc(e.memo || "지출")}</span><br><span class="m">${esc(md(e.date))} · ${esc(authorOf(e) || "")}</span></span><span class="when">${won(e.amount)}<br><button type="button" class="text-btn danger" data-expdel="${esc(e.id)}">삭제</button></span></li>`).join("")
    : `<li class="empty-line">이 달에 기록한 지출이 없어요.</li>`;
}
async function addExpense(ev) {
  ev.preventDefault();
  const amount = parseInt($("#expAmt").value, 10), date = $("#expDate").value || ymd(new Date());
  if (!(amount > 0)) { notice("금액을 넣어 주세요."); return; }
  try { await S.store.addTo("expenses", { date, amount, memo: $("#expMemo").value.trim().slice(0, 40) }); $("#expAmt").value = ""; $("#expMemo").value = ""; L.expMonth = date.slice(0, 7); renderExpenses(); notice(""); }
  catch (e) { console.error(e); notice("기록하지 못했어요."); }
}

/* ----- 수유·수면 타이머 (두 폰에서 같이 보여요) ----- */
let timerTick = 0;
function durText(mins) { const h = Math.floor(mins / 60), m = mins % 60; return h ? `${h}시간${m ? ` ${m}분` : ""}` : `${m}분`; }
function renderTimer() {
  const t = S.settings.timer;
  const on = !!(t && t.type && t.start);
  $("#timerBar").hidden = on; $("#timerRun").hidden = !on;
  clearInterval(timerTick);
  if (!on) return;
  const draw = () => { const mins = Math.max(0, Math.floor((Date.now() - t.start) / 60000)); $("#timerText").textContent = `${t.type === "sleep" ? "🌙 자는 중" : "🍼 수유 중"} · ${durText(mins)}째`; };
  draw(); timerTick = setInterval(draw, 30000);
}
const localAt = ms => { const d = new Date(ms); return `${ymd(d)}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
async function stopTimer(save) {
  const t = S.settings.timer; if (!t) return;
  try {
    if (save) {
      const mins = Math.max(1, Math.round((Date.now() - t.start) / 60000));
      const log = t.type === "sleep" ? { type: "sleep", at: localAt(t.start), amount: durText(mins), note: "" } : { type: "feed", at: localAt(t.start), amount: "", note: `수유 ${durText(mins)}` };
      await S.store.addLog(log);
    }
    await S.store.saveSettings({ timer: null });
  } catch (e) { console.error(e); notice("타이머를 끝내지 못했어요."); }
}
// 다음 수유 알림용: 가장 최근 수유 시각을 달력방 설정에 맞춰 둬요 (알림 서버가 기록을 따로 읽지 않게)
function syncLastFeed() {
  if (!S.started || !S.store?.saveSettings || !(Number(S.settings.feedEvery) > 0)) return;
  const f = S.logs.filter(l => l.type === "feed" && l.at).sort((a, b) => b.at.localeCompare(a.at))[0];
  const at = f ? f.at : "";
  if (at && at !== S.settings.lastFeedAt) S.store.saveSettings({ lastFeedAt: at }).catch(() => {});
}

/* ----- 키·몸무게 ----- */
// WHO 아동 성장 표준 중앙값 (0~24개월, 참고용)
const WHO = {
  weight: { m: [3.3, 4.5, 5.6, 6.4, 7.0, 7.5, 7.9, 8.3, 8.6, 8.9, 9.2, 9.4, 9.6, 9.9, 10.1, 10.3, 10.5, 10.7, 10.9, 11.1, 11.3, 11.5, 11.8, 12.0, 12.2],
            f: [3.2, 4.2, 5.1, 5.8, 6.4, 6.9, 7.3, 7.6, 7.9, 8.2, 8.5, 8.7, 8.9, 9.2, 9.4, 9.6, 9.8, 10.0, 10.2, 10.4, 10.6, 10.9, 11.1, 11.3, 11.5] },
  height: { m: [49.9, 54.7, 58.4, 61.4, 63.9, 65.9, 67.6, 69.2, 70.6, 72.0, 73.3, 74.5, 75.7, 76.9, 78.0, 79.1, 80.2, 81.2, 82.3, 83.2, 84.2, 85.1, 86.0, 86.9, 87.8],
            f: [49.1, 53.7, 57.1, 59.8, 62.1, 64.0, 65.7, 67.3, 68.7, 70.1, 71.5, 72.8, 74.0, 75.2, 76.4, 77.5, 78.6, 79.7, 80.7, 81.7, 82.7, 83.7, 84.6, 85.5, 86.4] }
};
const ageMonths = day => { const b = S.settings.babyBirth; return b ? dayDiff(b, day) / 30.4375 : 0; };
function renderGrowth() {
  if (!$("#growSvg")) return;
  const kind = L.growKind, unit = kind === "weight" ? "kg" : "cm";
  document.querySelectorAll("[data-grow]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.grow === kind)));
  if (!$("#growDate").value) $("#growDate").value = ymd(new Date());
  if (document.activeElement !== $("#babySex")) $("#babySex").value = S.settings.babySex || "";
  const pts = L.growth.filter(g => g.date && Number(g[kind]) > 0).map(g => ({ x: ageMonths(g.date), y: Number(g[kind]), d: g.date })).sort((a, b) => a.x - b.x);
  const std = S.settings.babySex ? WHO[kind][S.settings.babySex] : null;
  const W = 340, H = 200, P = { l: 34, r: 10, t: 10, b: 24 };
  const xMax = Math.max(12, Math.ceil(Math.max(...pts.map(p => p.x), 0) / 6) * 6);
  const ys = [...pts.map(p => p.y), ...(std ? std.slice(0, Math.min(24, xMax) + 1) : [])];
  const yMin = ys.length ? Math.floor(Math.min(...ys) * 0.9) : (kind === "weight" ? 2 : 45), yMax = ys.length ? Math.ceil(Math.max(...ys) * 1.05) : (kind === "weight" ? 12 : 90);
  const X = x => P.l + (x / xMax) * (W - P.l - P.r), Y = y => H - P.b - ((y - yMin) / Math.max(1, yMax - yMin)) * (H - P.t - P.b);
  let g = "";
  for (let i = 0; i <= 4; i++) { const v = yMin + (yMax - yMin) * i / 4; g += `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(v)}" y2="${Y(v)}" class="gl"/><text x="${P.l - 4}" y="${Y(v) + 3}" class="ax" text-anchor="end">${Math.round(v * 10) / 10}</text>`; }
  for (let m = 0; m <= xMax; m += xMax > 24 ? 6 : 3) g += `<text x="${X(m)}" y="${H - 6}" class="ax" text-anchor="middle">${m}개월</text>`;
  if (std) g += `<polyline class="std" points="${std.slice(0, Math.min(24, xMax) + 1).map((v, i) => `${X(i)},${Y(v)}`).join(" ")}"/>`;
  if (pts.length) g += `<polyline class="me" points="${pts.map(p => `${X(p.x)},${Y(p.y)}`).join(" ")}"/>` + pts.map(p => `<circle class="me-pt" cx="${X(p.x)}" cy="${Y(p.y)}" r="3.5"><title>${p.d} ${p.y}${unit}</title></circle>`).join("");
  $("#growSvg").setAttribute("viewBox", `0 0 ${W} ${H}`); $("#growSvg").innerHTML = g;
  $("#growNote").textContent = !S.settings.babyBirth ? "설정에서 아기 생일을 넣으면 개월 수에 맞춰 그려요."
    : (std ? "실선: 우리 아기 · 점선: WHO 표준 중앙값(참고). 차이가 커도 아기마다 달라요. 걱정되면 소아과에 물어봐 주세요." : "성별을 고르면 WHO 표준 중앙값(참고)을 함께 보여 줘요.") + (pts.length ? "" : " 아직 기록이 없어요.");
  const rows = L.growth.filter(r => r.date).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12);
  $("#growList").innerHTML = rows.map(r => `<li class="item"><span class="bar" style="background:#7262e8"></span><span class="main"><span class="t">${esc(nice(r.date))}</span><br><span class="m">${[r.height ? `키 ${r.height}cm` : "", r.weight ? `몸무게 ${r.weight}kg` : ""].filter(Boolean).join(" · ")}</span></span><span class="when"><button type="button" class="text-btn danger" data-growdel="${esc(r.id)}">삭제</button></span></li>`).join("");
}
async function addGrowth(ev) {
  ev.preventDefault();
  const date = $("#growDate").value || ymd(new Date()), h = parseFloat($("#growH").value), w = parseFloat($("#growW").value);
  if (!(h > 0) && !(w > 0)) { notice("키나 몸무게 중 하나는 넣어 주세요."); return; }
  const data = { date }; if (h > 0) data.height = Math.round(h * 10) / 10; if (w > 0) data.weight = Math.round(w * 100) / 100;
  try { await S.store.setIn("growth", date, data); $("#growH").value = ""; $("#growW").value = ""; notice(""); } catch (e) { console.error(e); notice("기록하지 못했어요."); }
}

/* ----- 예방접종 (국가예방접종 표준 일정, 생후 개월 기준) ----- */
const VAX = [
  ["bcg", "BCG(결핵)", 0, "생후 4주 이내"], ["hepb1", "B형간염 1차", 0, "출생 직후"], ["hepb2", "B형간염 2차", 1], ["hepb3", "B형간염 3차", 6],
  ["dtap1", "DTaP 1차", 2], ["ipv1", "폴리오 1차", 2], ["hib1", "Hib 1차", 2], ["pcv1", "폐렴구균 1차", 2], ["rota1", "로타바이러스 1차", 2],
  ["dtap2", "DTaP 2차", 4], ["ipv2", "폴리오 2차", 4], ["hib2", "Hib 2차", 4], ["pcv2", "폐렴구균 2차", 4], ["rota2", "로타바이러스 2차", 4],
  ["dtap3", "DTaP 3차", 6], ["ipv3", "폴리오 3차", 6, "6~18개월"], ["hib3", "Hib 3차", 6], ["pcv3", "폐렴구균 3차", 6], ["rota3", "로타바이러스 3차", 6, "로타텍 접종 시"],
  ["hib4", "Hib 4차", 12, "12~15개월"], ["pcv4", "폐렴구균 4차", 12, "12~15개월"], ["mmr1", "MMR 1차", 12, "12~15개월"], ["var", "수두", 12, "12~15개월"],
  ["hepa1", "A형간염 1차", 12, "12~23개월"], ["je1", "일본뇌염 1차", 12, "불활성화 백신 기준 12~23개월"], ["je2", "일본뇌염 2차", 13, "1차 1개월 뒤"],
  ["dtap4", "DTaP 4차", 15, "15~18개월"], ["hepa2", "A형간염 2차", 18, "1차 6개월 뒤"], ["je3", "일본뇌염 3차", 24, "2차 11개월 뒤"],
  ["dtap5", "DTaP 5차", 48, "만 4~6세"], ["ipv4", "폴리오 4차", 48, "만 4~6세"], ["mmr2", "MMR 2차", 48, "만 4~6세"], ["je4", "일본뇌염 4차", 72, "만 6세"],
  ["tdap", "Tdap", 132, "만 11~12세"], ["je5", "일본뇌염 5차", 144, "만 12세"], ["hpv", "HPV", 144, "만 12세"]
];
function addMonths(day, n) { const d = parse(day); const t = new Date(d.getFullYear(), d.getMonth() + n, 1); const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate(); t.setDate(Math.min(d.getDate(), last)); return ymd(t); }
function vaxSchedule() {
  const b = S.settings.babyBirth; if (!b || b > ymd(new Date())) return [];
  const done = new Set(Array.isArray(S.settings.vaxDone) ? S.settings.vaxDone : []);
  return VAX.map(([id, name, m, note]) => ({ id, name, note: note || "", date: addMonths(b, m), done: done.has(id) }));
}
function vaxOn(day) { return S.settings.vaxOn ? vaxSchedule().filter(v => !v.done && v.date === day) : []; }
function renderVax() {
  if (!$("#vaxList")) return;
  $("#vaxOn").checked = !!S.settings.vaxOn;
  const list = vaxSchedule(), today = ymd(new Date());
  if (!list.length) { $("#vaxList").innerHTML = `<li class="empty-line">아기가 태어난 뒤 생일을 넣으면 일정이 나와요.</li>`; return; }
  const by = new Map(); for (const v of list) { if (!by.has(v.date)) by.set(v.date, []); by.get(v.date).push(v); }
  const groups = [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  // 지난 것 중 안 맞은 것 + 앞으로 3묶음만 먼저 보여 주고, 나머지는 '전체 보기'로
  let future = 0;
  const show = groups.map(([d, vs]) => { const open = vs.some(v => !v.done); if (d <= today) return open; return open && future++ < 3; });
  $("#vaxList").innerHTML = groups.map(([d, vs], i) => {
    const allDone = vs.every(v => v.done), late = !allDone && d < today;
    return `<li class="vax-g${allDone ? " done" : ""}${late ? " late" : ""}"${show[i] ? "" : " hidden"}><div class="vax-d">${esc(nice(d).replace(/^/, d.slice(0, 4) !== today.slice(0, 4) ? d.slice(0, 4) + "년 " : ""))}${late ? " · 지났어요" : d === today ? " · 오늘" : d > today ? ` · D-${dayDiff(today, d)}` : ""}</div>${vs.map(v => `<label class="vax-i"><input type="checkbox" data-vax="${v.id}" ${v.done ? "checked" : ""}><span>${esc(v.name)}${v.note ? `<small> (${esc(v.note)})</small>` : ""}</span></label>`).join("")}</li>`;
  }).join("") + (show.some(x => !x) ? `<li class="empty-line"><button type="button" class="text-btn" id="vaxShowAll">전체 접종 일정 보기</button></li>` : "");
}

/* ----- 피임약 ----- */
function renderPill() {
  if (!$("#pillOn")) return;
  const owner = String(S.settings.cycleOwner || "").toLowerCase(), me = S.store?.myEmail?.() || "";
  $("#pillOn").checked = !!S.settings.pillOn;
  $("#pillRow").hidden = !S.settings.pillOn;
  if (document.activeElement !== $("#pillTime")) $("#pillTime").value = S.settings.pillTime || "21:00";
  const taken = new Set(L.pills.map(p => p.date)), today = ymd(new Date());
  $("#pillTake").textContent = taken.has(today) ? "오늘 먹었어요 ✓" : "오늘 먹었어요";
  $("#pillTake").disabled = taken.has(today);
  $("#pillWeek").innerHTML = S.settings.pillOn ? Array.from({ length: 7 }, (_, i) => addDays(today, i - 6)).map(d => `<span class="pd${taken.has(d) ? " on" : ""}"><b>${taken.has(d) ? "✓" : ""}</b>${DOW_K[parse(d).getDay()]}</span>`).join("")
    + `<small>${owner && owner !== me ? `${esc(nameOf(owner, ""))}님 폰으로 알림이 가요` : "정한 시간에 안 먹었으면 알려 드려요"}</small>` : "";
}

/* ----- 몸 상태 기록 ----- */
const FLOW = [["", "없음"], ["low", "적음"], ["mid", "보통"], ["high", "많음"]];
const MOOD = [["good", "😊"], ["ok", "🙂"], ["meh", "😐"], ["sad", "😢"], ["angry", "😠"]];
const SYM = ["복통", "두통", "허리 통증", "피로", "여드름", "붓기", "식욕 늘어남", "예민함", "가슴 통증", "메스꺼움"];
function bodyOf(day) { return L.daylogs.find(d => d.id === day || d.date === day); }
function bodyText(b) { if (!b) return ""; return [b.flow && `생리 ${FLOW.find(f => f[0] === b.flow)?.[1] || ""}`, b.mood && MOOD.find(m => m[0] === b.mood)?.[1], (b.sym || []).join(", "), b.note].filter(Boolean).join(" · "); }
function renderBody() {
  if (!$("#bodyDate")) return;
  if (!$("#bodyDate").value) $("#bodyDate").value = ymd(new Date());
  if (document.activeElement?.closest?.(".body-box")) return;
  const b = bodyOf($("#bodyDate").value) || {};
  $("#bodyFlow").innerHTML = FLOW.map(([k, l]) => `<label><input type="radio" name="bodyFlow" value="${k}" ${(b.flow || "") === k ? "checked" : ""}><span>${l}</span></label>`).join("");
  $("#bodyMood").innerHTML = MOOD.map(([k, l]) => `<label><input type="radio" name="bodyMood" value="${k}" ${b.mood === k ? "checked" : ""}><span>${l}</span></label>`).join("");
  $("#bodySym").innerHTML = SYM.map(t => `<label><input type="checkbox" value="${esc(t)}" ${(b.sym || []).includes(t) ? "checked" : ""}><span>${esc(t)}</span></label>`).join("");
  $("#bodyNote").value = b.note || "";
}
async function saveBody() {
  const day = $("#bodyDate").value || ymd(new Date());
  const data = { date: day, flow: (document.querySelector('[name="bodyFlow"]:checked') || {}).value || "", mood: (document.querySelector('[name="bodyMood"]:checked') || {}).value || "",
    sym: [...document.querySelectorAll("#bodySym input:checked")].map(i => i.value), note: $("#bodyNote").value.trim().slice(0, 200) };
  try { await S.store.setIn("daylogs", day, data); $("#bodyOk").textContent = "저장했어요."; setTimeout(() => { $("#bodyOk").textContent = ""; }, 2000); document.activeElement?.blur?.(); }
  catch (e) { console.error(e); $("#bodyOk").textContent = "저장하지 못했어요."; }
}

/* ----- 아침 요약·구글 캘린더 설정 ----- */
function renderMorning() {
  if (!$("#morningOn")) return;
  $("#morningOn").checked = !!S.settings.morningOn;
  if (document.activeElement !== $("#morningTime")) $("#morningTime").value = S.settings.morningTime || "08:00";
}
function extOn(day) {
  const out = [];
  for (const f of L.ext) for (const e of (f.events || [])) {
    const end = e.e && e.e > e.d ? e.e : e.d;
    if (e.d <= day && day <= end) out.push({ ...e, who: f.email });
  }
  return out.sort((a, b) => (a.tm || "").localeCompare(b.tm || ""));
}
function renderIcs() {
  if (!$("#icsUrl")) return;
  const me = S.store?.myEmail?.() || "", url = (S.settings.icsFeeds || {})[me] || "";
  if (document.activeElement !== $("#icsUrl")) $("#icsUrl").value = url;
  $("#icsDel").hidden = !url;
  const f = L.ext.find(x => x.email === me);
  $("#icsStatus").textContent = !url ? "" : !f ? "저장했어요. 1시간 안에 처음 가져와요." : f.ok === false ? `가져오지 못했어요: ${f.err || "주소를 확인해 주세요"}` : `일정 ${(f.events || []).length}개를 가져왔어요 (${f.at ? new Date(f.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""} 기준).`;
}
async function saveIcs(del) {
  const me = S.store?.myEmail?.() || ""; if (!me) return;
  const url = del ? "" : $("#icsUrl").value.trim();
  if (url && !/^https:\/\/[^\s]+$/.test(url)) { $("#icsStatus").textContent = "https:// 로 시작하는 주소를 넣어 주세요."; return; }
  const feeds = { ...(S.settings.icsFeeds || {}) }; if (url) feeds[me] = url; else delete feeds[me];
  try { await S.store.saveSettings({ icsFeeds: feeds }); $("#icsStatus").textContent = url ? "저장했어요. 1시간 안에 가져와요." : "연결을 끊었어요."; } catch { $("#icsStatus").textContent = "저장하지 못했어요."; }
}

function bindLife() {
  document.querySelectorAll("[data-list]").forEach(b => b.addEventListener("click", () => { L.list = b.dataset.list; renderTodos(); }));
  $("#todoForm").addEventListener("submit", addTodo);
  $("#todoList").addEventListener("click", e => {
    const c = e.target.closest("[data-todo]");
    if (c) { const t = L.todos.find(x => x.id === c.dataset.todo); if (t) S.store.updateIn("todos", t.id, { done: !t.done, doneBy: t.done ? "" : (S.store.myEmail?.() || "") }).catch(() => notice("바꾸지 못했어요.")); return; }
    const d = e.target.closest("[data-tododel]"); if (d) S.store.delFrom("todos", d.dataset.tododel).catch(() => notice("지우지 못했어요."));
  });
  $("#todoClear").addEventListener("click", () => L.todos.filter(t => t.done && (t.list || "todo") === L.list).forEach(t => S.store.delFrom("todos", t.id).catch(() => {})));
  $("#choreAdd").addEventListener("click", () => openChore(null));
  $("#choreList").addEventListener("click", e => { const it = e.target.closest("[data-chore]"); if (it) openChore(chores().find(c => c.id === it.dataset.chore)); });
  $("#choreForm").addEventListener("submit", saveChore);
  $("#choreCancel").addEventListener("click", () => $("#choreDlg").close());
  $("#choreDel").addEventListener("click", async e => { const b = e.currentTarget; if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "정말 삭제"; return; } try { await S.store.saveSettings({ chores: chores().filter(c => c.id !== L.chore.id) }); $("#choreDlg").close(); } catch {} });
  $("#billAdd").addEventListener("click", () => openBill(null));
  $("#billList").addEventListener("click", e => { const it = e.target.closest("[data-bill]"); if (it) openBill(bills().find(b => b.id === it.dataset.bill)); });
  $("#billForm").addEventListener("submit", saveBill);
  $("#billCancel").addEventListener("click", () => $("#billDlg").close());
  $("#billDel").addEventListener("click", async e => { const b = e.currentTarget; if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "정말 삭제"; return; } try { await S.store.saveSettings({ bills: bills().filter(x => x.id !== L.bill.id) }); $("#billDlg").close(); } catch {} });
  $("#expForm").addEventListener("submit", addExpense);
  const shiftMonth = n => { const [y, m] = L.expMonth.split("-").map(Number); const d = new Date(y, m - 1 + n, 1); L.expMonth = ymd(d).slice(0, 7); renderExpenses(); };
  $("#expPrev").addEventListener("click", () => shiftMonth(-1)); $("#expNext").addEventListener("click", () => shiftMonth(1));
  $("#expList").addEventListener("click", e => { const b = e.target.closest("[data-expdel]"); if (!b) return; if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "정말 삭제"; return; } S.store.delFrom("expenses", b.dataset.expdel).catch(() => {}); });
  document.querySelectorAll("[data-timer]").forEach(b => b.addEventListener("click", () => S.store.saveSettings({ timer: { type: b.dataset.timer, start: Date.now(), by: S.store.myEmail?.() || "" } }).catch(() => notice("타이머를 시작하지 못했어요."))));
  $("#timerStop").addEventListener("click", () => stopTimer(true));
  $("#timerCancel").addEventListener("click", () => stopTimer(false));
  $("#feedEvery").addEventListener("change", e => S.store.saveSettings({ feedEvery: Number(e.target.value) }).then(syncLastFeed).catch(() => {}));
  document.querySelectorAll("[data-grow]").forEach(b => b.addEventListener("click", () => { L.growKind = b.dataset.grow; renderGrowth(); }));
  $("#growForm").addEventListener("submit", addGrowth);
  $("#growList").addEventListener("click", e => { const b = e.target.closest("[data-growdel]"); if (!b) return; if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "정말 삭제"; return; } S.store.delFrom("growth", b.dataset.growdel).catch(() => {}); });
  $("#babySex").addEventListener("change", e => S.store.saveSettings({ babySex: e.target.value }).catch(() => {}));
  $("#vaxOn").addEventListener("change", e => S.store.saveSettings({ vaxOn: e.target.checked }).catch(() => {}));
  $("#vaxList").addEventListener("change", e => {
    const c = e.target.closest("[data-vax]"); if (!c) return;
    const done = new Set(Array.isArray(S.settings.vaxDone) ? S.settings.vaxDone : []);
    c.checked ? done.add(c.dataset.vax) : done.delete(c.dataset.vax);
    S.store.saveSettings({ vaxDone: [...done] }).catch(() => notice("저장하지 못했어요."));
  });
  $("#vaxList").addEventListener("click", e => { if (e.target.id === "vaxShowAll") { document.querySelectorAll("#vaxList [hidden]").forEach(x => { x.hidden = false; }); e.target.closest("li").remove(); } });
  $("#pillOn").addEventListener("change", e => S.store.saveSettings({ pillOn: e.target.checked, pillTime: $("#pillTime").value || "21:00" }).catch(() => {}));
  $("#pillTime").addEventListener("change", e => S.store.saveSettings({ pillTime: e.target.value || "21:00" }).catch(() => {}));
  $("#pillTake").addEventListener("click", () => { const d = ymd(new Date()); S.store.setIn("pills", d, { date: d }).catch(() => notice("기록하지 못했어요.")); });
  $("#bodyDate").addEventListener("change", () => { document.activeElement?.blur?.(); renderBody(); });
  $("#bodySave").addEventListener("click", saveBody);
  $("#morningOn").addEventListener("change", e => S.store.saveSettings({ morningOn: e.target.checked, morningTime: $("#morningTime").value || "08:00" }).catch(() => {}));
  $("#morningTime").addEventListener("change", e => S.store.saveSettings({ morningTime: e.target.value || "08:00" }).catch(() => {}));
  $("#icsSave").addEventListener("click", () => saveIcs(false));
  $("#icsDel").addEventListener("click", () => saveIcs(true));
}

/* ---------- 탭 ---------- */
function go(tab) {
  ["cal", "life", "cycle", "baby", "set"].forEach(t => { $(`#tab-${t}`).hidden = t !== tab; });
  document.querySelectorAll(".tabs button").forEach(b => { if (b.dataset.tab === tab) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
  window.scrollTo(0, 0);
  if (tab === "baby") requestAnimationFrame(drawChart);
  if (tab === "cycle") { renderCycle(); renderPill(); renderBody(); }
  if (tab === "life") renderLife();
  if (tab === "baby") { renderGrowth(); renderVax(); }
}


/* ---------- 달력방 ---------- */
const emailOk = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const splitEmails = s => String(s || "").split(/[,\s;]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
function savedRoom() { try { return localStorage.getItem("uri-room") || ""; } catch { return ""; } }
function pickRoom(id) {
  if (!id || S.store.roomId?.() === id && S.started) return;
  try { localStorage.setItem("uri-room", id); } catch {}
  stopData(); S.store.useRoom(id); startData(); renderRoomSel();
}
function renderRoomSel() {
  const sel = $("#roomSel");
  sel.hidden = S.rooms.length < 2;
  sel.innerHTML = S.rooms.map(r => `<option value="${esc(r.id)}" ${r.id === S.store.roomId?.() ? "selected" : ""}>${esc(r.name || "달력방")}</option>`).join("");
  const cur = S.rooms.find(r => r.id === S.store.roomId?.());
  // 예전 기본 이름(우리 달력)으로 만든 달력방은 새 이름으로 한 번 바꿔요
  if (cur?.name === "우리 달력" && S.store?.renameRoom && !S.renamedOnce) { S.renamedOnce = true; S.store.renameRoom("부부대공").catch(() => {}); }
  $("#title").textContent = cur?.name === "우리 달력" ? "부부대공" : (cur?.name || "부부대공");
  document.title = cur?.name && !["우리 달력", "부부대공"].includes(cur.name) ? `${cur.name} · 부부대공` : "부부대공";
}
// 달력방에서 보이는 이름: 직접 정한 닉네임 → 구글 이름 → 이메일
// 작성자 표시: 이메일이 없는 예전 기록은 구글 이름으로 주인을 찾아서 바뀐 닉네임을 보여 줘요
function authorOf(rec) {
  if (!rec) return "";
  const r = S.room || {}, names = r.names || {};
  let mail = String(rec.byEmail || "").toLowerCase();
  if (!mail && rec.byName) mail = Object.keys(names).find(k => names[k] === rec.byName) || "";
  return mail ? nameOf(mail, rec.byName) : (rec.byName || "");
}
function nameOf(email, fallback) {
  const r = S.room || {}, k = String(email || "").toLowerCase();
  return (r.nicks || {})[k] || fallback || (r.names || {})[k] || k;
}
function renderRoomBox() {
  const r = S.room; if (!r) return;
  if (document.activeElement !== $("#roomName")) $("#roomName").value = r.name || "";
  const me = S.store.myEmail?.() || "";
  const names = r.names || {}, nicks = r.nicks || {};
  if ($("#memberList").querySelector(".nick-edit")) return;   // 닉네임을 고치는 중이면 다시 그리지 않아요
  $("#memberList").innerHTML = (r.members || []).map(m => {
    const joined = !!names[m];
    const shown = nicks[m] || names[m] || m;
    const sub = [m, nicks[m] && names[m] && names[m] !== nicks[m] ? `구글 이름 ${names[m]}` : "", joined ? "" : "아직 로그인 전"].filter(Boolean).join(" · ");
    return `<li data-mail="${esc(m)}"><span class="who"><b>${esc(shown)}${m === me ? " (나)" : ""}</b><small>${esc(sub)}</small></span>` +
      `<button type="button" class="nick-btn" data-nick="${esc(m)}" aria-label="${esc(shown)} 닉네임 바꾸기">✎</button>` +
      (m === me ? "" : `<button type="button" class="rm" data-rm="${esc(m)}" aria-label="${esc(m)} 내보내기">×</button>`) + `</li>`;
  }).join("");
}
function startNickEdit(email) {
  const li = $("#memberList").querySelector(`li[data-mail="${CSS.escape(email)}"]`); if (!li) return;
  const cur = (S.room?.nicks || {})[email] || (S.room?.names || {})[email] || "";
  li.innerHTML = `<form class="nick-edit"><input maxlength="20" value="${esc(cur)}" aria-label="닉네임" placeholder="닉네임 (비우면 구글 이름)"><button class="btn" type="submit">저장</button><button class="text-btn" type="button" data-cancel>취소</button></form>`;
  const f = li.querySelector("form"), inp = f.querySelector("input");
  inp.focus(); inp.select();
  f.querySelector("[data-cancel]").onclick = () => { li.querySelector("form").remove(); renderRoomBox(); };
  f.onsubmit = async ev => {
    ev.preventDefault();
    const v = inp.value.trim();
    try { await S.store.setNick(email, v); $("#roomOk").textContent = v ? "닉네임을 바꿨어요." : "구글 이름으로 되돌렸어요."; }
    catch (e) { console.error(e); $("#roomOk").textContent = "닉네임을 바꾸지 못했어요."; }
    f.remove(); renderRoomBox(); renderCal(); renderBaby();
  };
}
function showSetup(mode) {
  S.setupMode = mode;
  const u = S.store.user();
  $("#app").hidden = true; $("#login").hidden = true; $("#setup").hidden = false;
  $("#setupErr").textContent = "";
  if (mode === "migrate") {
    $("#setupTitle").textContent = "부부대공이 새로워졌어요";
    $("#setupText").textContent = "이제 달력방에 초대한 사람만 일정을 볼 수 있어요. 지금까지의 일정과 육아 기록은 새 달력방으로 그대로 옮겨져요. 같이 쓰던 분의 이메일을 넣어 주세요.";
    $("#setupName").value = "우리 집"; $("#setupGo").textContent = "옮기고 시작하기";
  } else {
    $("#setupTitle").textContent = "달력방 만들기";
    $("#setupText").textContent = `${u?.name || ""}님, 아직 들어간 달력방이 없어요. 새로 만들거나, 초대받은 경우엔 초대한 분에게 이메일(${u?.email || ""})을 알려 주세요.`;
    $("#setupName").value = $("#setupName").value || "부부대공"; $("#setupGo").textContent = "달력방 만들기";
  }
}
async function submitSetup(ev) {
  ev.preventDefault();
  const name = $("#setupName").value.trim() || "부부대공";
  const emails = splitEmails($("#setupEmails").value);
  const bad = emails.find(e => !emailOk(e));
  if (bad) { $("#setupErr").textContent = `이메일을 다시 확인해 주세요: ${bad}`; return; }
  $("#setupGo").disabled = true; $("#setupErr").textContent = S.setupMode === "migrate" ? "옮기는 중이에요… 잠시만요." : "";
  try {
    const rid = S.setupMode === "migrate" ? await S.store.migrateLegacy(name, emails[0] || "") : await S.store.createRoom(name, emails);
    if (S.setupMode === "migrate" && emails.length > 1) { S.store.useRoom(rid); for (const e of emails.slice(1)) await S.store.invite(e); }
    try { localStorage.setItem("uri-room", rid); } catch {}
    $("#setupEmails").value = "";
    $("#setup").hidden = true; $("#app").hidden = false;
  } catch (e) { console.error(e); $("#setupErr").textContent = "만들지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요."; }
  finally { $("#setupGo").disabled = false; }
}
async function onRoomsChanged(list) {
  S.rooms = list.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  if (!list.length) {
    stopData();
    const leg = await S.store.legacyInfo();
    showSetup(leg?.has && !leg.migrated ? "migrate" : "create");
    return;
  }
  $("#setup").hidden = true; $("#app").hidden = false;
  const cur = S.store.roomId?.();
  const want = list.find(r => r.id === cur) ? cur : (list.find(r => r.id === savedRoom())?.id || list[0].id);
  if (want !== cur || !S.started) pickRoom(want); else renderRoomSel();
}
function bindRooms() {
  $("#setupForm").addEventListener("submit", submitSetup);
  $("#roomSel").addEventListener("change", e => pickRoom(e.target.value));
  $("#inviteForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const emails = splitEmails($("#inviteEmail").value);
    if (!emails.length || emails.some(e => !emailOk(e))) { $("#roomOk").textContent = "이메일을 정확히 적어 주세요."; return; }
    try { for (const e of emails) await S.store.invite(e); $("#inviteEmail").value = ""; $("#roomOk").textContent = `초대했어요. ${emails.join(", ")} 계정으로 로그인하면 이 달력방이 보여요.`; }
    catch (e) { console.error(e); $("#roomOk").textContent = "초대하지 못했어요. 다시 시도해 주세요."; }
  });
  $("#memberList").addEventListener("click", async e => {
    const nb = e.target.closest("[data-nick]"); if (nb) { startNickEdit(nb.dataset.nick); return; }
    const b = e.target.closest("[data-rm]"); if (!b) return;
    if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "확인"; b.style.fontSize = "13px"; b.style.width = "auto"; return; }
    try { await S.store.removeMember(b.dataset.rm); $("#roomOk").textContent = "내보냈어요. 이제 그 이메일로는 이 달력방을 볼 수 없어요."; }
    catch { $("#roomOk").textContent = "내보내지 못했어요."; }
  });
  $("#roomRename").addEventListener("click", async () => {
    const n = $("#roomName").value.trim(); if (!n) return;
    try { await S.store.renameRoom(n); $("#roomOk").textContent = "이름을 바꿨어요."; } catch { $("#roomOk").textContent = "바꾸지 못했어요."; }
  });
  $("#newRoom").addEventListener("click", () => { $("#setupName").value = ""; $("#setupEmails").value = ""; showSetup("create"); $("#setupText").textContent = "새 달력방을 만들어요. 함께 볼 사람의 이메일을 넣어 주세요. 지금 달력방은 그대로 있어요."; });
  $("#leaveRoom").addEventListener("click", async e => {
    const b = e.currentTarget;
    if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "정말 나갈까요? 한 번 더 누르면 나가요"; return; }
    try { await S.store.removeMember(S.store.myEmail()); try { localStorage.removeItem("uri-room"); } catch {} }
    catch { $("#roomOk").textContent = "나가지 못했어요."; }
    b.dataset.armed = ""; b.textContent = "이 달력방에서 나가기";
  });
}

/* ---------- 시작 ---------- */
function onDataError(e) {
  console.error(e);
  if (e?.code === "permission-denied") notice("이 달력방을 볼 권한이 없어요. 초대받은 이메일로 로그인했는지 확인해 주세요.");
  else notice("서버와 연결이 끊겼어요. 잠시 뒤 다시 열어 주세요.");
}
function startData() {
  if (S.started) return; S.started = true;
  S.events = []; S.logs = []; S.settings = {}; CH.remote = {};
  S.unsubs.push(S.store.onRoom(r => { S.room = r; renderRoomBox(); renderRoomSel(); renderCal(); renderBaby(); renderCycle(); renderChores(); }, onDataError));
  let loaded = false;
  const timer = setTimeout(() => { if (!loaded && S.store.mode === "firebase") notice("서버에 연결하는 중이에요. 인터넷 연결을 확인해 주세요."); }, 10000);
  S.unsubs.push(S.store.onEvents(list => { loaded = true; clearTimeout(timer); if (S.store.mode === "firebase") notice(""); S.events = list; renderCal(); }, onDataError));
  S.unsubs.push(S.store.onSettings(s => { S.settings = s || {}; fillSettings(); renderHeader(); renderAnniv(); renderCal(); renderBaby(); renderCycle(); syncCyNoti(); renderLife(); renderTimer(); renderGrowth(); renderVax(); renderPill(); renderMorning(); renderIcs(); syncLastFeed(); if (document.activeElement !== $("#feedEvery")) $("#feedEvery").value = String(S.settings.feedEvery || 0); }, onDataError));
  CY.loaded = false; S.cycles = [];
  if (S.store.onCycles) S.unsubs.push(S.store.onCycles(list => { S.cycles = list; CY.loaded = true; renderCal(); renderCycle(); syncCyNoti(); }, onDataError));
  IN.list = [];
  if (S.store.onIntimacy) S.unsubs.push(S.store.onIntimacy(list => { IN.list = list; renderCal(); renderIntimacy(); }, e => { console.warn("intimacy", e?.code); IN.list = []; }));
  S.unsubs.push(S.store.onLogs(`${addDays(ymd(new Date()), -30)}T00:00`, list => { S.logs = list; renderBaby(); syncLastFeed(); }, onDataError));
  startLifeData();
  if (S.store.mode === "demo") notice("미리보기 모드예요. 지금은 이 기기에만 저장되고, Firebase를 연결하면 초대한 사람과 함께 써요.");
}
function stopData() { S.unsubs.forEach(u => { try { u(); } catch {} }); S.unsubs = []; S.started = false; }

function bind() {
  bindRooms();
  $("#signin").addEventListener("click", async () => {
    $("#loginErr").textContent = "";
    try { await S.store.signIn(); } catch (e) { $("#loginErr").textContent = "로그인하지 못했어요. 다시 눌러 주세요."; console.error(e); }
  });
  $("#signout").addEventListener("click", () => S.store.signOut());
  // 달력을 손가락으로 밀어서 달 넘기기: 왼쪽 → 다음 달, 오른쪽 → 이전 달
  (() => {
    const g = $("#grid"); let sx = 0, sy = 0, st = 0, moved = false;
    const shift = n => {
      S.vm += n; if (S.vm > 11) { S.vm = 0; S.vy++; } if (S.vm < 0) { S.vm = 11; S.vy--; }
      renderCal();
      g.classList.remove("slide-l", "slide-r"); void g.offsetWidth; g.classList.add(n > 0 ? "slide-l" : "slide-r");
    };
    g.addEventListener("touchstart", e => { if (e.touches.length !== 1) return; sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now(); moved = false; }, { passive: true });
    g.addEventListener("touchend", e => {
      const t = e.changedTouches[0]; if (!t || !st) return;
      const dx = t.clientX - sx, dy = t.clientY - sy; st = 0;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) { moved = true; shift(dx < 0 ? 1 : -1); }
    }, { passive: true });
    // 밀고 나서 손을 뗀 칸이 눌린 걸로 처리되지 않게
    g.addEventListener("click", e => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
  })();
  $("#prevM").addEventListener("click", () => { S.vm--; if (S.vm < 0) { S.vm = 11; S.vy--; } renderCal(); });
  $("#nextM").addEventListener("click", () => { S.vm++; if (S.vm > 11) { S.vm = 0; S.vy++; } renderCal(); });
  $("#todayBtn").addEventListener("click", () => { const t = new Date(); S.vy = t.getFullYear(); S.vm = t.getMonth(); S.sel = ymd(t); renderCal(); });
  $("#grid").addEventListener("click", e => { const c = e.target.closest("[data-day]"); if (!c) return; S.sel = c.dataset.day; const d = parse(S.sel); if (d.getMonth() !== S.vm) { S.vy = d.getFullYear(); S.vm = d.getMonth(); } renderCal(); });
  document.addEventListener("click", e => {
    const ev = e.target.closest("[data-ev]"); if (ev) openEv(S.events.find(x => x.id === ev.dataset.ev));
    const lg = e.target.closest("[data-log]"); if (lg) openLog(lg.dataset.log);
    const gt = e.target.closest("[data-go]"); if (gt) go(gt.dataset.go);
    const th = e.target.closest("[data-theme-set]"); if (th) applyTheme(th.dataset.themeSet);
    const dl = e.target.closest("[data-dellog]");
    if (dl) { if (dl.dataset.armed) { CH.remote = {}; S.store.deleteLog(dl.dataset.dellog).catch(() => notice("삭제하지 못했어요.")); } else { dl.dataset.armed = "1"; dl.textContent = "정말 삭제"; } }
  });
  $("#addEv").addEventListener("click", () => openEv(null));
  bindLife();
  $("#evSearch").addEventListener("input", renderSearch);
  $("#evSearch").addEventListener("keydown", e => { if (e.key === "Escape") { e.target.value = ""; renderSearch(); } });
  $("#evSearchClear").addEventListener("click", () => { $("#evSearch").value = ""; renderSearch(); $("#evSearch").focus(); });
  // 검색 결과를 누르면 그 날짜로 달력을 옮기고 일정 창을 열어요
  $("#searchList").addEventListener("click", e => {
    const b = e.target.closest("[data-search-ev]"); if (!b) return;
    const ev = S.events.find(x => x.id === b.dataset.searchEv); if (!ev) return;
    S.sel = b.dataset.searchDay || ev.date;
    const d = parse(S.sel); S.vy = d.getFullYear(); S.vm = d.getMonth();
    renderCal(); openEv(ev);
  });
  $("#allowAddBtn").addEventListener("click", allowAddNow);
  $("#allowEmail").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); allowAddNow(); } });
  $("#allowList").addEventListener("click", async e => {
    const b = e.target.closest("[data-unallow]"); if (!b) return;
    if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "정말 취소"; return; }
    try { await S.store.allowRemove(b.dataset.unallow); } catch { $("#allowErr").textContent = "취소하지 못했어요."; }
  });
  $("#annivAdd").addEventListener("click", () => openAn(null));
  $("#annivList").addEventListener("click", e => { const it = e.target.closest("[data-an]"); if (it) openAn((S.settings.annivs || []).find(a => a.id === it.dataset.an)); });
  $("#annivStrip").addEventListener("click", e => {
    if (e.target.closest("[data-an-add]")) { openAn(null); return; }
    const g = e.target.closest("[data-an-go]"); if (!g) return;
    S.sel = g.dataset.anGo; const d = parse(S.sel); S.vy = d.getFullYear(); S.vm = d.getMonth(); renderCal();
  });
  $("#anPreset").addEventListener("click", e => {
    const b = e.target.closest("[data-p]"); if (!b) return; const p = AN_PRESET[b.dataset.p];
    $("#anName").value = p.name; document.querySelector(`#anType input[value="${p.type}"]`).checked = true;
    $("#anLunar").checked = p.lunar; $("#anYears").checked = p.years; anSync(); (p.name ? $("#anDate") : $("#anName")).focus();
  });
  $("#anType").addEventListener("change", anSync); $("#anLunar").addEventListener("change", anSync); $("#anDate").addEventListener("change", anSync);
  $("#anForm").addEventListener("submit", saveAn);
  $("#anCancel").addEventListener("click", () => $("#anDlg").close());
  $("#anDel").addEventListener("click", async e => {
    const b = e.currentTarget;
    if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "정말 삭제"; return; }
    try { await saveAnnivs((S.settings.annivs || []).filter(a => a.id !== AN.editing.id)); $("#anDlg").close(); } catch { $("#anErr").textContent = "삭제하지 못했어요."; }
  });
  $("#defRem").addEventListener("change", async e => {
    try { await S.store.saveSettings({ defRem: Number(e.target.value) }); $("#notiStatus").textContent = "새 일정 기본 알림을 저장했어요."; } catch {}
  });
  $("#builtinAlert").addEventListener("change", async e => {
    try { await S.store.saveSettings({ builtinAlert: Number(e.target.value) }); $("#annivOk").textContent = "알림 설정을 저장했어요."; setTimeout(() => { $("#annivOk").textContent = ""; }, 2500); } catch {}
  });
  $("#cyEmpty").addEventListener("submit", cyStart);
  $("#inAdd").addEventListener("click", () => openIn(null));
  $("#inForm").addEventListener("submit", saveIn);
  $("#inCancel").addEventListener("click", () => $("#inDlg").close());
  $("#inProt").addEventListener("change", e => {
    if (e.target.value === "none" && e.target.checked) document.querySelectorAll("#inProt input").forEach(i => { if (i.value !== "none") i.checked = false; });
    else if (e.target.checked) { const n = document.querySelector('#inProt input[value="none"]'); if (n) n.checked = false; }
    inRiskShow();
  });
  $("#inDate").addEventListener("change", inRiskShow);
  $("#inDel").addEventListener("click", async e => {
    const b = e.currentTarget;
    if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "정말 삭제"; return; }
    try { await S.store.deleteIntimacy(IN.editing.id); $("#inDlg").close(); } catch { $("#inErr").textContent = "삭제하지 못했어요."; }
  });
  document.addEventListener("click", e => {
    const ed = e.target.closest("[data-inedit]"); if (ed) { e.stopPropagation(); openIn(IN.list.find(r => r.id === ed.dataset.inedit)); return; }
    const fb = e.target.closest("[data-fb]"); if (fb) openFb(fb.dataset.fb);
  }, true);
  $("#fbRate").addEventListener("click", e => { const b = e.target.closest("[data-rate]"); if (!b) return; const n = Number(b.dataset.rate); IN.rate = IN.rate === n ? 0 : n; renderRate(); });
  $("#fbForm").addEventListener("submit", sendFb);
  $("#fbCancel").addEventListener("click", () => $("#fbDlg").close());
  $("#cyBtn").addEventListener("click", cyAction);
  $("#cyDate").addEventListener("change", () => { CY.dateTouched = true; $("#cyErr").textContent = ""; });
  $("#cySet").addEventListener("submit", cySaveSet);
  $("#cyList").addEventListener("click", e => { const it = e.target.closest("[data-cy]"); if (it) openCy(it.dataset.cy); });
  $("#cyForm").addEventListener("submit", cySaveEdit);
  $("#cyCancel").addEventListener("click", () => $("#cyDlg").close());
  $("#cyDel").addEventListener("click", async e => {
    const b = e.currentTarget;
    if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "정말 삭제"; return; }
    try { await S.store.deleteCycle(CY.editing.id); $("#cyDlg").close(); } catch { $("#cyDErr").textContent = "삭제하지 못했어요."; }
  });
  $("#cyOff").addEventListener("click", async e => {
    const b = e.currentTarget;
    if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "한 번 더 누르면 꺼져요 (기록은 남아요)"; return; }
    delete b.dataset.armed; b.textContent = "주기 기능 끄기";
    await S.store.saveSettings({ cycleOn: false }).catch(() => {});
    go("cycle");
  });
  $("#evForm").addEventListener("submit", saveEv);
  $("#lunarOn").addEventListener("change", e => setLunar(e.target.checked));
  $("#evRepeat").addEventListener("change", lunarHint); $("#evDate").addEventListener("change", lunarHint);
  $("#calKind").addEventListener("change", lunarHint);
  $("#evAllDay").addEventListener("change", e => { setAllDay(e.target.checked); if (!e.target.checked) $("#evTime").focus(); });
  $("#evCancel").addEventListener("click", () => $("#evDlg").close());
  $("#evDel").addEventListener("click", delEv);
  $("#logForm").addEventListener("submit", saveLog);
  $("#logCancel").addEventListener("click", () => $("#logDlg").close());
  $("#logPrev").addEventListener("click", () => { S.logDay = addDays(S.logDay, -1); renderBaby(); });
  $("#logNext").addEventListener("click", () => { S.logDay = addDays(S.logDay, 1); renderBaby(); });
  $("#setForm").addEventListener("submit", saveSettings);
  $("#evRem").addEventListener("change", e => { const v = Number(e.target.value); if (e.target.checked) remSel.add(v); else remSel.delete(v); });
  $("#remAdd").addEventListener("click", () => {
    const n = parseInt($("#remNum").value, 10), u = Number($("#remUnit").value);
    if (!(n > 0) || n > 999) { $("#evErr").textContent = "알림 시간은 1~999 사이 숫자로 적어 주세요."; return; }
    const m = n * u; if (m > 525600) { $("#evErr").textContent = "알림은 1년 전까지만 정할 수 있어요."; return; }
    $("#evErr").textContent = ""; remSel.add(m); $("#remNum").value = ""; renderRem();
  });
  $("#notiOn").addEventListener("click", enableNoti);
  $("#notiTest").addEventListener("click", testNoti);
  document.querySelectorAll("[data-gran]").forEach(b => b.addEventListener("click", () => { CH.gran = b.dataset.gran; CH.idx = null; saveChartPrefs(); renderChart(); }));
  $("#chartChips").addEventListener("click", e => { const c = e.target.closest("[data-chip]"); if (!c) return; CH.on[c.dataset.chip] = !CH.on[c.dataset.chip]; saveChartPrefs(); renderChart(); });
  $("#chartSvg").addEventListener("pointerdown", chartPointer);
  $("#chartSvg").addEventListener("pointermove", e => { if (e.pointerType === "mouse" || e.buttons) chartPointer(e); });
  $("#chartFig").addEventListener("pointerleave", e => { if (e.pointerType === "mouse") { CH.idx = null; drawChart(); } });
  const chartRO = new ResizeObserver(() => drawChart()); chartRO.observe($("#chartFig"));
  document.querySelectorAll(".tabs button").forEach(b => b.addEventListener("click", () => go(b.dataset.tab)));
  setInterval(() => { if (!$("#babyMain").hidden) renderLastFeed(); }, 60000);
}

async function main() {
  bind();
  applyTheme(themeNow()); $("#lunarOn").checked = lunarOn();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(themeNow()));
  try {
    if (firebaseConfig) { const m = await import("./store-firebase.js"); S.store = await m.createStore(firebaseConfig); }
    else { const m = await import("./store-demo.js"); S.store = await m.createStore(); }
  } catch (e) {
    $("#boot").textContent = "앱을 불러오지 못했어요. 인터넷 연결을 확인하고 다시 열어 주세요."; console.error(e); return;
  }
  S.store.onAuth(u => {
    $("#boot").hidden = true;
    if (u) {
      $("#login").hidden = true;
      enterIfAllowed(u);
    } else { $("#gate").hidden = true; if (S.roomsUnsub) { S.roomsUnsub(); S.roomsUnsub = null; } stopData(); S.rooms = []; $("#app").hidden = true; $("#setup").hidden = true; $("#login").hidden = false; }
  });
  async function enterIfAllowed(u) {
    // 베타: 개발자가 허가한 계정만 들어와요
    if (S.store.checkAccess && !(await S.store.checkAccess())) {
      $("#app").hidden = true; $("#setup").hidden = true; $("#gate").hidden = false;
      $("#gateMail").textContent = u.email || ""; return;
    }
    $("#gate").hidden = true; $("#app").hidden = false;   // 달력방 목록이 오면 필요할 때 설정 화면으로 바뀌어요
      $("#acctLine").textContent = S.store.mode === "demo" ? "미리보기 모드 (로그인 없음)" : `${u.name} (${u.email})로 로그인됨`;
      if (S.roomsUnsub) S.roomsUnsub();
      S.roomsUnsub = S.store.onRooms(onRoomsChanged, onDataError);
      renderNoti();
      if (S.store.mode === "firebase" && "Notification" in window && Notification.permission === "granted") { try { if (localStorage.getItem("uri-push") === "1") S.store.enablePush().catch(() => {}); } catch {} }
      renderAdmin();
  }
  $("#gateRetry").addEventListener("click", () => enterIfAllowed({ email: $("#gateMail").textContent }));
  $("#gateOut").addEventListener("click", () => S.store.signOut?.());
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    // 새 버전이 올라오면 바로 받아서 한 번 새로고침해요
    const hadCtrl = !!navigator.serviceWorker.controller; let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadCtrl && !reloaded) { reloaded = true; location.reload(); } });
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(reg => {
      const check = () => reg.update().catch(() => {});
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
    }).catch(() => {});
  }
}
main();
