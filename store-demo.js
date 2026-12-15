// 미리보기 저장소: Firebase 설정 전, 이 기기 안에만 저장합니다.
const KEY = "uri-demo-v1";
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const COLS = ["todos", "expenses", "pills", "daylogs", "growth", "external"];
let state = Object.assign({ events: [], logs: [], settings: {}, cycles: [], intimacy: [] }, ...COLS.map(c => ({ [c]: [] })), load());
const subs = { events: new Set(), logs: new Set(), settings: new Set(), cycles: new Set(), intimacy: new Set(), ...Object.fromEntries(COLS.map(c => [c, new Set()])) };
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} };
const emit = k => { save(); subs[k].forEach(f => f()); };
const id = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const me = { uid: "demo", name: "나 (미리보기)", email: "" };
const stamp = () => ({ byUid: me.uid, byName: me.name });

let demoRoomCb = null;
let demoRoom = { id: "demo", name: "미리보기 달력", members: ["me@example.com", "wife@example.com"], names: { "me@example.com": "Park JinSeok", "wife@example.com": "Kim Jiyoung" }, nicks: {} };
export async function createStore() {
  let signed = true;
  const authCbs = [];
  return {
    mode: "demo",
    onAuth(cb) { authCbs.push(cb); cb(signed ? me : null); },
    async signIn() { signed = true; authCbs.forEach(f => f(me)); },
    async signOut() { signed = false; authCbs.forEach(f => f(null)); },
    user: () => (signed ? me : null),

    onRooms(cb) { cb([{ id: "demo", name: "미리보기 달력", members: [], names: {} }]); return () => {}; },
    async createRoom() { return "demo"; },
    useRoom() {}, roomId: () => "demo",
    onRoom(cb) { demoRoomCb = cb; cb(demoRoom); return () => {}; },
    async invite() {}, async removeMember() {}, async renameRoom() {}, myEmail: () => "me@example.com",
    async isAdminNow() { return true; }, async checkAccess() { return true; },
    onAllowList(cb) { cb([{ email: "friend@example.com" }]); return () => {}; }, async allowAdd() {}, async allowRemove() {},
    async setNick(email, nick) { demoRoom = { ...demoRoom, nicks: { ...demoRoom.nicks, [email]: nick || undefined } }; if (!nick) delete demoRoom.nicks[email]; demoRoomCb && demoRoomCb(demoRoom); },
    async legacyInfo() { return null; }, async migrateLegacy() { return "demo"; },

    onEvents(cb) { const f = () => cb(state.events.slice()); subs.events.add(f); f(); return () => subs.events.delete(f); },
    async addEvent(e) { state.events.push({ id: id(), ...e, ...stamp() }); emit("events"); },
    async updateEvent(i, e) { state.events = state.events.map(x => x.id === i ? { ...x, ...e, ...stamp() } : x); emit("events"); },
    async deleteEvent(i) { state.events = state.events.filter(x => x.id !== i); emit("events"); },

    onSettings(cb) { const f = () => cb({ ...state.settings }); subs.settings.add(f); f(); return () => subs.settings.delete(f); },
    async saveSettings(s) { state.settings = { ...state.settings, ...s }; emit("settings"); },

    onLogs(since, cb) {
      const f = () => cb(state.logs.filter(l => l.at >= since).sort((a, b) => b.at.localeCompare(a.at)));
      subs.logs.add(f); f(); return () => subs.logs.delete(f);
    },
    async queryLogs(since) { return state.logs.filter(l => l.at >= since).sort((a, b) => a.at.localeCompare(b.at)); },
    onCycles(cb) { const f = () => cb(state.cycles.slice()); subs.cycles.add(f); f(); return () => subs.cycles.delete(f); },
    async addCycle(c) { state.cycles.push({ id: id(), ...c, ...stamp() }); emit("cycles"); },
    async updateCycle(i, c) { state.cycles = state.cycles.map(x => x.id === i ? { ...x, ...c, ...stamp() } : x); emit("cycles"); },
    async deleteCycle(i) { state.cycles = state.cycles.filter(x => x.id !== i); emit("cycles"); },
    onIntimacy(cb) { const f = () => cb(state.intimacy.filter(x => (x.who || []).includes("me@example.com"))); subs.intimacy.add(f); f(); return () => subs.intimacy.delete(f); },
    async addIntimacy(r) { state.intimacy.push({ id: id(), ...r, ...stamp(), byEmail: "me@example.com" }); emit("intimacy"); },
    async updateIntimacy(i, r) { state.intimacy = state.intimacy.map(x => x.id === i ? { ...x, ...r } : x); emit("intimacy"); },
    async deleteIntimacy(i) { state.intimacy = state.intimacy.filter(x => x.id !== i); emit("intimacy"); },
    async sendFeedback(i, fb) { state.intimacy = state.intimacy.map(x => x.id === i ? { ...x, feedback: { ...(x.feedback || {}), "me@example.com": { ...fb, at: Date.now() } }, fbBy: "me@example.com" } : x); emit("intimacy"); },
    async addLog(l) { state.logs.push({ id: id(), ...l, ...stamp() }); emit("logs"); },
    async deleteLog(i) { state.logs = state.logs.filter(x => x.id !== i); emit("logs"); },
    onCol(name, cb) { const f = () => cb((state[name] || []).slice()); subs[name].add(f); f(); return () => subs[name].delete(f); },
    async addTo(name, d) { state[name].push({ id: id(), ...d, ...stamp(), createdAt: Date.now() }); emit(name); },
    async setIn(name, i, d) { const cur = state[name].find(x => x.id === i); if (cur) Object.assign(cur, d, stamp()); else state[name].push({ id: i, ...d, ...stamp() }); emit(name); },
    async updateIn(name, i, d) { state[name] = state[name].map(x => x.id === i ? { ...x, ...d, ...stamp() } : x); emit(name); },
    async delFrom(name, i) { state[name] = state[name].filter(x => x.id !== i); emit(name); }
  };
}
