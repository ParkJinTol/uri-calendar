// 대한민국 공휴일 목록을 구글 공개 달력(한국의 휴일)에서 받아 holidays.json 으로 저장해요.
// 앱은 이 목록과 자체 계산(대체공휴일 포함)을 합쳐서 보여 줘요. 선거일·임시공휴일은 여기서만 들어와요.
import { writeFileSync, readFileSync, existsSync } from "node:fs";
const URL = "https://calendar.google.com/calendar/ical/ko.south_korea%23holiday%40group.v.calendar.google.com/public/basic.ics";
const res = await fetch(URL);
if (!res.ok) { console.log("fetch failed", res.status); process.exit(0); }
const text = (await res.text()).replace(/\r?\n[ \t]/g, "");
const out = {}, seen = [];
for (const ev of text.split("BEGIN:VEVENT").slice(1)) {
  const get = k => (ev.match(new RegExp(`^${k}[^:]*:(.*)$`, "m")) || [])[1] || "";
  const d = get("DTSTART").slice(0, 8), name = get("SUMMARY").trim(), desc = get("DESCRIPTION").replace(/\\n/g, " ");
  if (!/^\d{8}$/.test(d) || !name) continue;
  seen.push(`${d} ${name} | ${desc.slice(0, 30)}`);
  if (!/공휴일/.test(desc) || /^기념일/.test(desc.trim())) continue;   // 기념일(쉬지 않는 날)은 빼요
  const day = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
  const nm = name.replace(/^쉬는 날\s*(.+)$/, "대체공휴일($1)").replace(/^새해첫날$/, "신정").replace(/^크리스마스$/, "성탄절");
  out[day] = out[day] ? `${out[day]}·${nm}` : nm;
}
console.log("events", seen.length, "holidays", Object.keys(out).length);
if (process.env.VERBOSE) seen.sort().forEach(l => console.log(l));
if (Object.keys(out).length < 10) { console.log("too few, skip"); process.exit(0); }
const sorted = Object.fromEntries(Object.entries(out).sort());
const prev = existsSync("holidays.json") ? JSON.parse(readFileSync("holidays.json", "utf8")).days : null;
if (JSON.stringify(prev) === JSON.stringify(sorted)) { console.log("no change"); process.exit(0); }
writeFileSync("holidays.json", JSON.stringify({ source: "Google 한국의 휴일", updated: new Date().toISOString().slice(0, 10), days: sorted }, null, 1) + "\n");
console.log("updated");
