import { firebaseConfig } from "./firebase-config.js";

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

const S = { store: null, events: [], settings: {}, logs: [], sel: ymd(new Date()), vy: 0, vm: 0, logDay: ymd(new Date()), started: false, unsubs: [] };
{ const t = new Date(); S.vy = t.getFullYear(); S.vm = t.getMonth(); }

const TAGS = () => [
  { k: "together", c: "var(--t-together)", l: "함께" },
  { k: "a", c: "var(--t-a)", l: S.settings.labA || "남편" },
  { k: "b", c: "var(--t-b)", l: S.settings.labB || "아내" },
  { k: "baby", c: "var(--t-baby)", l: S.settings.babyName || "아기" }
];
const tagOf = k => TAGS().find(t => t.k === k) || TAGS()[0];
const REPEAT = { none: "", weekly: "매주", monthly: "매달", yearly: "매년" };

function occursOn(e, day) {
  if (!e.date || day < e.date) return false;
  if (e.date === day) return true;
  const a = parse(e.date), b = parse(day);
  if (e.repeat === "weekly") return a.getDay() === b.getDay();
  // 31일·29일처럼 그 달에 없는 날짜는 그 달의 마지막 날로 맞춰요
  const lastDay = new Date(b.getFullYear(), b.getMonth() + 1, 0).getDate();
  const target = Math.min(a.getDate(), lastDay);
  if (e.repeat === "monthly") return target === b.getDate();
  if (e.repeat === "yearly") return a.getMonth() === b.getMonth() && target === b.getDate();
  return false;
}
const eventsOn = day => S.events.filter(e => occursOn(e, day)).sort((x, y) => (x.time || "").localeCompare(y.time || ""));

function notice(msg) { const n = $("#notice"); n.textContent = msg || ""; n.hidden = !msg; }

/* ---------- 달력 ---------- */
function renderCal() {
  $("#monthLabel").textContent = `${S.vy}년 ${S.vm + 1}월`;
  const first = new Date(S.vy, S.vm, 1);
  const start = new Date(first); start.setDate(1 - first.getDay());
  const today = ymd(new Date());
  let h = DOW.map((d, i) => `<div class="dow ${i === 0 ? "sun" : i === 6 ? "sat" : ""}" role="columnheader">${d}</div>`).join("");
  for (let i = 0; i < 42; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const k = ymd(d);
    const evs = eventsOn(k);
    const dots = [...new Set(evs.map(e => e.tag))].slice(0, 4).map(t => `<span class="dot" style="background:${tagOf(t).c}"></span>`).join("");
    const cls = ["cell", d.getMonth() !== S.vm && "out", k === today && "today", k === S.sel && "sel", d.getDay() === 0 && "sun", d.getDay() === 6 && "sat"].filter(Boolean).join(" ");
    h += `<button type="button" class="${cls}" data-day="${k}" aria-label="${nice(k)}${evs.length ? `, 일정 ${evs.length}개` : ""}"><span class="n">${d.getDate()}</span><span class="dots">${dots}</span></button>`;
  }
  $("#grid").innerHTML = h;
  $("#legend").innerHTML = TAGS().map(t => `<span><span class="dot" style="background:${t.c}"></span>${esc(t.l)}</span>`).join("");
  $("#dayLabel").textContent = S.sel === today ? `오늘, ${nice(S.sel)}` : nice(S.sel);
  const list = eventsOn(S.sel);
  $("#dayList").innerHTML = list.length ? list.map(evItem).join("") : `<li class="empty-line">일정이 없어요.</li>`;
  // 일정마다 가장 가까운 한 번만 보여 줘요 (매주 반복이 목록을 덮지 않게)
  const up = [], seen = new Set();
  for (let i = 0; i < 60 && up.length < 8; i++) {
    const d = addDays(today, i);
    for (const e of eventsOn(d)) if (up.length < 8 && !seen.has(e.id)) { seen.add(e.id); up.push({ e, d }); }
  }
  $("#upList").innerHTML = up.length ? up.map(({ e, d }) => evItem(e, d)).join("") : `<li class="empty-line">앞으로 60일 동안 일정이 없어요.</li>`;
}
function evItem(e, day) {
  const t = tagOf(e.tag);
  const when = day ? (day === ymd(new Date()) ? "오늘" : `${nice(day)}`) : (e.time || "종일");
  const extra = [day && e.time, REPEAT[e.repeat], t.l, e.byName && `${e.byName} 작성`].filter(Boolean).join(" · ");
  return `<li><button type="button" class="item" data-ev="${esc(e.id)}"><span class="bar" style="background:${t.c}"></span><span class="main"><span class="t">${esc(e.title)}</span><br><span class="m">${esc(extra)}${e.memo ? "\n" + esc(e.memo) : ""}</span></span><span class="when">${esc(when)}</span></button></li>`;
}

/* ---------- 일정 창 ---------- */
let editing = null, delArmed = false;
function openEv(e) {
  editing = e || null; delArmed = false;
  $("#evTitle").textContent = e ? "일정 고치기" : "일정 추가";
  $("#evName").value = e?.title || "";
  $("#evDate").value = e?.date || S.sel;
  $("#evTime").value = e?.time || "";
  $("#evRepeat").value = e?.repeat || "none";
  $("#evMemo").value = e?.memo || "";
  const cur = e?.tag || "together";
  $("#evTags").innerHTML = TAGS().map(t => `<label style="color:${t.c}"><input type="radio" name="tag" value="${t.k}" ${t.k === cur ? "checked" : ""}><span class="dot" style="background:${t.c}"></span><span style="color:var(--ink)">${esc(t.l)}</span></label>`).join("");
  $("#evDel").hidden = !e; $("#evDel").textContent = "삭제";
  $("#evErr").textContent = "";
  $("#evDlg").showModal();
  if (!e) $("#evName").focus();
}
async function saveEv(ev) {
  ev.preventDefault();
  const data = {
    title: $("#evName").value.trim(), date: $("#evDate").value, time: $("#evTime").value,
    repeat: $("#evRepeat").value, memo: $("#evMemo").value.trim(),
    tag: (document.querySelector("#evTags input:checked") || {}).value || "together"
  };
  if (!data.title) { $("#evErr").textContent = "무엇을 하는지 적어 주세요."; return; }
  if (!data.date) { $("#evErr").textContent = "날짜를 골라 주세요."; return; }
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
  $("#logNext").disabled = S.logDay >= today; $("#logPrev").disabled = S.logDay <= addDays(today, -6);
  const day = S.logs.filter(l => (l.at || "").slice(0, 10) === S.logDay);
  const cnt = {}; let ml = 0;
  day.forEach(l => { cnt[l.type] = (cnt[l.type] || 0) + 1; if (l.type === "feed") { const n = parseFloat(l.amount); if (!isNaN(n)) ml += n; } });
  $("#logSum").innerHTML = Object.entries(LOGT).filter(([k]) => cnt[k]).map(([k, v]) => `<span class="pill" style="--c:${v.c}">${v.l} ${cnt[k]}번${k === "feed" && ml ? ` (${ml}ml)` : ""}</span>`).join("") || "";
  $("#logList").innerHTML = day.length ? day.map(l => `<li class="item" style="cursor:default"><span class="bar" style="background:${LOGT[l.type]?.c || "var(--t-baby)"}"></span><span class="main"><span class="t">${esc(LOGT[l.type]?.l || "기록")}${l.amount ? " · " + esc(l.amount) + (l.type === "feed" && /^\d+(\.\d+)?$/.test(l.amount) ? "ml" : "") : ""}</span><br><span class="m">${esc([l.note, l.byName].filter(Boolean).join(" · "))}</span></span><span class="when">${esc((l.at || "").slice(11, 16))}<br><button type="button" class="text-btn danger" data-dellog="${esc(l.id)}" style="min-height:36px;padding:0">삭제</button></span></li>`).join("") : `<li class="empty-line">이 날 기록이 없어요. 위 버튼으로 바로 남겨 보세요.</li>`;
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
  try { await S.store.addLog({ type: logType, at, amount: $("#logAmt").value.trim(), note: $("#logNote").value.trim() }); $("#logDlg").close(); S.logDay = at.slice(0, 10); renderBaby(); }
  catch (e) { notice("기록하지 못했어요. 인터넷 연결을 확인해 주세요."); }
}

/* ---------- 설정 ---------- */
function fillSettings() {
  if ($("#setForm").contains(document.activeElement)) return;
  $("#labA").value = S.settings.labA || ""; $("#labB").value = S.settings.labB || "";
  $("#metDate").value = S.settings.metDate || "";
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
function themeNow() { try { return localStorage.getItem("uri-theme") || "auto"; } catch { return "auto"; } }
function applyTheme(mode) {
  const root = document.documentElement;
  if (mode === "light" || mode === "dark") root.dataset.theme = mode; else delete root.dataset.theme;
  try { mode === "auto" ? localStorage.removeItem("uri-theme") : localStorage.setItem("uri-theme", mode); } catch {}
  const dark = mode === "dark" || (mode === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.querySelector('meta[name="theme-color"]').setAttribute("content", dark ? "#18245f" : "#2445c8");
  document.querySelectorAll("[data-theme-set]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.themeSet === mode)));
}

/* ---------- 탭 ---------- */
function go(tab) {
  ["cal", "baby", "set"].forEach(t => { $(`#tab-${t}`).hidden = t !== tab; });
  document.querySelectorAll(".tabs button").forEach(b => { if (b.dataset.tab === tab) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
  window.scrollTo(0, 0);
}

/* ---------- 시작 ---------- */
function onDataError(e) {
  console.error(e);
  if (e?.code === "permission-denied") {
    $("#loginErr").textContent = "이 구글 계정은 우리 달력에 등록되지 않았어요. 등록된 계정으로 다시 로그인해 주세요.";
    S.store.signOut();
  } else notice("서버와 연결이 끊겼어요. 잠시 뒤 다시 열어 주세요.");
}
function startData() {
  if (S.started) return; S.started = true;
  let loaded = false;
  const timer = setTimeout(() => { if (!loaded && S.store.mode === "firebase") notice("서버에 연결하는 중이에요. 인터넷 연결을 확인해 주세요."); }, 10000);
  S.unsubs.push(S.store.onEvents(list => { loaded = true; clearTimeout(timer); if (S.store.mode === "firebase") notice(""); S.events = list; renderCal(); }, onDataError));
  S.unsubs.push(S.store.onSettings(s => { S.settings = s || {}; fillSettings(); renderHeader(); renderCal(); renderBaby(); }, onDataError));
  S.unsubs.push(S.store.onLogs(`${addDays(ymd(new Date()), -6)}T00:00`, list => { S.logs = list; renderBaby(); }, onDataError));
  if (S.store.mode === "demo") notice("미리보기 모드예요. 지금은 이 기기에만 저장되고, Firebase를 연결하면 둘이 함께 써요.");
}
function stopData() { S.unsubs.forEach(u => { try { u(); } catch {} }); S.unsubs = []; S.started = false; }

function bind() {
  $("#signin").addEventListener("click", async () => {
    $("#loginErr").textContent = "";
    try { await S.store.signIn(); } catch (e) { $("#loginErr").textContent = "로그인하지 못했어요. 다시 눌러 주세요."; console.error(e); }
  });
  $("#signout").addEventListener("click", () => S.store.signOut());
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
    if (dl) { if (dl.dataset.armed) S.store.deleteLog(dl.dataset.dellog).catch(() => notice("삭제하지 못했어요.")); else { dl.dataset.armed = "1"; dl.textContent = "정말 삭제"; } }
  });
  $("#addEv").addEventListener("click", () => openEv(null));
  $("#evForm").addEventListener("submit", saveEv);
  $("#evCancel").addEventListener("click", () => $("#evDlg").close());
  $("#evDel").addEventListener("click", delEv);
  $("#logForm").addEventListener("submit", saveLog);
  $("#logCancel").addEventListener("click", () => $("#logDlg").close());
  $("#logPrev").addEventListener("click", () => { S.logDay = addDays(S.logDay, -1); renderBaby(); });
  $("#logNext").addEventListener("click", () => { S.logDay = addDays(S.logDay, 1); renderBaby(); });
  $("#setForm").addEventListener("submit", saveSettings);
  document.querySelectorAll(".tabs button").forEach(b => b.addEventListener("click", () => go(b.dataset.tab)));
  setInterval(() => { if (!$("#babyMain").hidden) renderLastFeed(); }, 60000);
}

async function main() {
  bind();
  applyTheme(themeNow());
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
      $("#login").hidden = true; $("#app").hidden = false;
      $("#acctLine").textContent = S.store.mode === "demo" ? "미리보기 모드 (로그인 없음)" : `${u.name} (${u.email})로 로그인됨`;
      startData();
    } else { stopData(); $("#app").hidden = true; $("#login").hidden = false; }
  });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}
main();
