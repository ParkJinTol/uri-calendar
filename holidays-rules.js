// 대한민국 공휴일 계산 (양력 고정 + 음력 + 대체공휴일)
// - holidays.json(매주 자동으로 받아 오는 공식 달력)에 있는 해는 그 목록을 그대로 쓰고,
//   없는 해는 아래 규칙으로 계산해요. 선거일·임시공휴일은 holidays.json에만 있어요.
// - 대체공휴일 규칙
//   · 설날·추석 연휴: 일요일 또는 다른 공휴일과 겹치면 연휴 다음 첫 평일
//   · 어린이날·삼일절·노동절·제헌절·광복절·개천절·한글날·부처님오신날·성탄절: 토·일요일 또는 다른 공휴일과 겹치면 다음 첫 평일
//   · 노동절(5월 1일)·제헌절(7월 17일)은 2026년부터 공휴일
//   · 신정·현충일: 대체공휴일 없음
const FIXED = [["01-01", "신정", 0], ["03-01", "삼일절", 1], ["05-05", "어린이날", 1], ["06-06", "현충일", 0],
  ["08-15", "광복절", 1], ["10-03", "개천절", 1], ["10-09", "한글날", 1], ["12-25", "성탄절", 1]];
const pad = n => String(n).padStart(2, "0");
const ymdU = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const addU = (day, n) => { const [y, m, d] = day.split("-").map(Number); return ymdU(new Date(Date.UTC(y, m - 1, d + n))); };
const dowU = day => { const [y, m, d] = day.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };

export function ruleHolidays(year, lunarOf) {
  const H = new Map();            // 날짜 → [이름...]
  const add = (day, name) => { if (!H.has(day)) H.set(day, []); H.get(day).push(name); };
  const subs = [];                // 대체공휴일 후보 { after, count }
  for (const [md, name, sub] of FIXED) add(`${year}-${md}`, name);
  if (year >= 2026) { add(`${year}-05-01`, "노동절"); add(`${year}-07-17`, "제헌절"); }
  // 음력 공휴일: 그 해 양력 날짜를 하루씩 훑어서 찾아요 (전 해 12월 말 설 전날도 포함)
  const groups = { seol: [], chuseok: [] }; let buddha = null;
  if (lunarOf) for (let day = `${year - 1}-12-15`; day <= `${year}-12-31`; day = addU(day, 1)) {
    const l = lunarOf(day); if (!l || l.leap) continue;
    if (l.m === 1 && l.d === 1) { const prev = addU(day, -1); groups.seol = [prev, day, addU(day, 1)]; }
    if (l.m === 4 && l.d === 8 && day.startsWith(String(year))) buddha = day;
    if (l.m === 8 && l.d === 15 && day.startsWith(String(year))) groups.chuseok = [addU(day, -1), day, addU(day, 1)];
  }
  groups.seol.forEach((d, i) => add(d, i === 1 ? "설날" : "설날 연휴"));
  groups.chuseok.forEach((d, i) => add(d, i === 1 ? "추석" : "추석 연휴"));
  if (buddha) add(buddha, "부처님오신날");
  // 대체공휴일
  const subOK = new Set(["삼일절", "노동절", "제헌절", "어린이날", "광복절", "개천절", "한글날", "성탄절", "부처님오신날"]);
  for (const g of [groups.seol, groups.chuseok]) {
    if (g.length !== 3) continue;
    const n = g.filter(d => dowU(d) === 0 || H.get(d).length > 1).length;
    if (n) subs.push({ after: g[2], count: n });
  }
  const inGroup = d => groups.seol.includes(d) || groups.chuseok.includes(d);
  for (const [day, names] of H) {
    if (inGroup(day)) continue;                       // 설·추석 겹침은 위에서 처리
    const elig = names.filter(n => subOK.has(n)).length; if (!elig) continue;
    const wd = dowU(day);
    const n = wd === 0 || wd === 6 ? elig : names.length - 1;
    if (n > 0) subs.push({ after: day, count: n });
  }
  subs.sort((a, b) => a.after.localeCompare(b.after));
  for (const s of subs) {
    let d = s.after;
    for (let k = 0; k < s.count; k++) {
      do d = addU(d, 1); while (dowU(d) === 0 || dowU(d) === 6 || H.has(d));
      add(d, "대체공휴일");   // 이름은 앱에서 (원래 공휴일) 붙여 보여 줘요
    }
  }
  const out = {};
  for (const [d, names] of H) if (d.startsWith(String(year))) out[d] = [...new Set(names)].join("·");
  return out;
}
