// lib/kr-macro-calendar.test.ts
// C03 (2026-10-16 감사): 추정 일정이 '(오늘)' 표시로 확정 당일 변수로 승격되던 문제.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyBokStatsReleaseTime, applyOfficialSchedules, formatKrMacroEventLine, isEstimatedKrMacroEvent, isReleasedBefore, type KrMacroEvent } from "./kr-macro-calendar";

const OLD_CACHE_ESTIMATED: KrMacroEvent = {
  date: "2026-10-15", category: "employment", name: "통계청 2026년 9월 고용동향 발표", importance: 4,
  description: "e-나라지표 '일반고용동향' 입력예정일 2026-10-16 기재. 통계청 공표 관행상 매 익월 중순 수요일 발표. 해당 주 발표 추정.",
};

test("옛 캐시의 추정 일정: '(오늘)' 없이 [발표일 추정] 표시", () => {
  assert.equal(isEstimatedKrMacroEvent(OLD_CACHE_ESTIMATED), true);
  const line = formatKrMacroEventLine(OLD_CACHE_ESTIMATED, "2026-10-15");
  assert.doesNotMatch(line, /\(오늘\)/);
  assert.match(line, /\[발표일 추정 — 확정 아님\]/);
  assert.match(line, /^10\/15\(목\)/);
});

test("확정 일정: 오늘이면 '(오늘)'과 발표 시각", () => {
  const e: KrMacroEvent = { date: "2026-10-16", category: "employment", name: "9월 고용동향", importance: 4, confirmed: true, time: "08:00" };
  assert.equal(isEstimatedKrMacroEvent(e), false);
  assert.match(formatKrMacroEventLine(e, "2026-10-16"), /^10\/16\(금\) ★★★★☆ 9월 고용동향 \(오늘\) 08:00 KST/);
});

test("confirmed:false 는 설명과 무관하게 추정", () => {
  assert.equal(isEstimatedKrMacroEvent({ date: "2026-10-22", category: "bok_mpb", name: "금통위", importance: 5, confirmed: false }), true);
});

test("요일 교정: '10월 22일(수)'·'10월 22일 수요일' 형식도 실제 요일(목)로", async () => {
  const { checkAndFixTemporal } = await import("./temporal-consistency");
  const r = checkAndFixTemporal("다음 주 가장 중요한 이벤트는 10월 22일(수) 한국은행 금통위입니다. 10월 22일 수요일 회의.", "2026-10-16");
  assert.equal(r.fixed, "다음 주 가장 중요한 이벤트는 10월 22일(목) 한국은행 금통위입니다. 10월 22일 목요일 회의.");
  assert.equal(r.softFixes.length, 2);
  // 일요일 교정에서 '22일'의 '일'을 건드리지 않는다
  assert.equal(checkAndFixTemporal("10월 25일(토)", "2026-10-16").fixed, "10월 25일(일)");
  // 맞는 요일은 그대로
  assert.equal(checkAndFixTemporal("10월 22일(목)", "2026-10-16").softFixes.length, 0);
});

// 2026-10-31: 웹 검색 캐시가 10월 CPI를 11/2(confirmed:true)로 저장 — 공식 보도계획은 11/3(화).
test("공식 보도계획: 검색 결과의 CPI 날짜를 공식 일정으로 교체", async () => {
  const { applyKostatOfficialPlan } = await import("./kr-macro-calendar");
  const searched: KrMacroEvent[] = [
    { date: "2026-11-02", category: "cpi", name: "한국 소비자물가지수(CPI) 발표 — 2026년 10월", importance: 5, confirmed: true },
    { date: "2026-11-02", category: "trade", name: "수출입 동향 발표 — 2026년 10월", importance: 3, confirmed: true },
    { date: "2026-11-05", category: "other", name: "소비자물가 관련 설명", importance: 2 },
  ];
  const out = applyKostatOfficialPlan(searched, "2026-11-01", "2026-11-15");
  assert.deepEqual(out.map((e) => [e.date, e.category]), [
    ["2026-11-02", "trade"],
    ["2026-11-03", "cpi"],
    ["2026-11-11", "employment"],
  ]);
  const cpi = out.find((e) => e.category === "cpi")!;
  assert.equal(cpi.confirmed, true);
  assert.equal(cpi.time, "08:00");
  assert.match(cpi.name, /소비자물가동향 발표 — 2026년 10월/);
});

test("공식 보도계획: 범위 밖 공식 일정은 넣지 않는다", async () => {
  const { applyKostatOfficialPlan } = await import("./kr-macro-calendar");
  assert.deepEqual(applyKostatOfficialPlan([], "2026-11-04", "2026-11-10"), []);
});

test("공식 보도계획: 해외 지표·다른 국내 통계는 카테고리가 겹쳐도 남긴다", async () => {
  const { applyKostatOfficialPlan } = await import("./kr-macro-calendar");
  const others: KrMacroEvent[] = [
    { date: "2026-11-06", category: "employment", name: "미국 고용보고서(비농업 고용·실업률) 발표", importance: 3 },
    { date: "2026-11-12", category: "cpi", name: "미국 소비자물가지수(CPI) 발표", importance: 4 },
    { date: "2026-11-24", category: "other", name: "한국은행 소비자동향조사", importance: 2 },
    { date: "2026-11-25", category: "employment", name: "사업체노동력조사 발표", importance: 2 },
  ];
  const out = applyKostatOfficialPlan(others, "2026-11-04", "2026-11-10");
  assert.deepEqual(out.map((e) => e.name), others.map((e) => e.name));
});

test("공식 보도계획: 연도 경계 — 대상 월이 표에 있으면 다음 해 날짜의 검색 결과도 교체, 없으면 유지", async () => {
  const { applyKostatOfficialPlan } = await import("./kr-macro-calendar");
  const searched: KrMacroEvent[] = [
    { date: "2027-01-05", category: "cpi", name: "2026년 12월 소비자물가동향", importance: 5, confirmed: true },
    { date: "2027-01-13", category: "employment", name: "2026년 12월 및 연간 고용동향", importance: 4, confirmed: true },
  ];
  const out = applyKostatOfficialPlan(searched, "2026-12-28", "2027-01-15");
  assert.deepEqual(out.map((e) => [e.date, e.category]), [
    ["2026-12-30", "industrial"],
    ["2026-12-31", "cpi"],
    ["2027-01-13", "employment"],
  ]);
});

// 2026-11-22 갱신 캐시가 금통위를 09:00(회의 시작)으로 가져와 11-25·26 마켓이 "09:00 결정 발표"라고 썼다.
test("applyBokOfficialSchedule: 검색 결과의 금통위를 공식 일정(10:00 발표)으로 교체", () => {
  const { applyBokOfficialSchedule } = require("./kr-macro-calendar");
  const out = applyBokOfficialSchedule(
    [
      { date: "2026-11-26", category: "bok_mpb", name: "한국은행 금융통화위원회", importance: 5, time: "09:00", confirmed: true },
      { date: "2026-11-26", category: "bok_outlook", name: "한국은행 수정 경제전망", importance: 4, time: "13:30", confirmed: true },
      { date: "2026-12-10", category: "bok_mpb", name: "금통위(추정)", importance: 5 },
    ],
    "2026-11-25",
    "2026-12-31",
  );
  const mpb = out.filter((e: { category: string }) => e.category === "bok_mpb");
  assert.equal(mpb.length, 1);
  assert.equal(mpb[0].date, "2026-11-26");
  assert.equal(mpb[0].time, "10:00");
  assert.ok(out.some((e: { category: string }) => e.category === "bok_outlook"));
});

test("applyBokOfficialSchedule: 일정표 밖 연도는 검색 결과를 그대로 둔다", () => {
  const { applyBokOfficialSchedule } = require("./kr-macro-calendar");
  const ev = { date: "2028-01-13", category: "bok_mpb", name: "한국은행 금융통화위원회", importance: 5 };
  assert.deepEqual(applyBokOfficialSchedule([ev], "2028-01-01", "2028-01-31"), [ev]);
});

test("12-02: 어제·내일·모레를 코드가 붙인다(어제 발표분은 '이미 발표됨')", () => {
  const e = (date: string): KrMacroEvent => ({ date, category: "cpi", name: "산업활동동향 발표", importance: 3, confirmed: true, time: "08:00" });
  assert.match(formatKrMacroEventLine(e("2026-11-30"), "2026-12-01"), /\(어제 — 이미 발표됨\)/);
  assert.match(formatKrMacroEventLine(e("2026-12-02"), "2026-12-01"), /\(내일\) 08:00 KST/);
  assert.match(formatKrMacroEventLine(e("2026-12-03"), "2026-12-01"), /\(모레\)/);
  assert.doesNotMatch(formatKrMacroEventLine(e("2026-12-04"), "2026-12-01"), /\((오늘|내일|모레)\)/);
});

// 2026-12-15: 06:00에 나온 11월 수출입물가를 06:41 생성분이 "오늘 발표합니다"로 실었다(캐시에 시각 없음).
const kst = (s: string) => new Date(`${s}:00+09:00`);
const CACHE_1215: KrMacroEvent[] = [
  { date: "2026-12-15", category: "other", name: "한국은행 총재 물가안정목표 운영상황 점검 기자설명회", importance: 4, confirmed: true, time: "14:00" },
  { date: "2026-12-15", category: "trade", name: "2026년 11월 수출입물가지수 및 무역지수 발표", importance: 3, confirmed: true, description: "한국은행이 2026년 11월 수출입물가지수 및 무역지수를 발표.", source: "kbthink.com (한국은행 주간일정 인용) / bok.or.kr" },
  { date: "2026-12-15", category: "other", name: "미국 11월 생산자물가지수(PPI) 발표", importance: 4, confirmed: true, time: "22:30" },
  { date: "2026-12-18", category: "other", name: "미시간대 소비자심리지수 12월 확정치", importance: 2, confirmed: true },
];

test("한은 06:00 통계: 시각을 채우고 미국 지표는 건드리지 않는다", () => {
  const [briefing, trade, usPpi, umich] = applyOfficialSchedules(CACHE_1215, "2026-12-14", "2026-12-22").filter((e) => CACHE_1215.some((c) => c.name === e.name));
  assert.equal(briefing.time, "14:00");
  assert.equal(trade.time, "06:00");
  assert.equal(usPpi.time, "22:30");
  assert.equal(umich.time, undefined);
  const bok = { importance: 3 as const, confirmed: true, category: "other" as const, source: "bok.or.kr" };
  const more = applyBokStatsReleaseTime([
    { ...bok, date: "2026-12-22", name: "2026년 11월 생산자물가지수(잠정)" },
    { ...bok, date: "2026-12-15", name: "한국은행 11월 수입물가지수 발표" },
    // 검색이 가져온 시각은 덮지 않는다
    { ...bok, date: "2026-12-24", name: "2026년 12월 소비자동향조사 결과", time: "06:00" },
    // 한은 본부 통계가 아닌 것(Codex 지적): 지역본부·다른 나라·다른 기관·출처 불명
    { ...bok, date: "2026-11-25", name: "2026년 11월 경기지역 기업경기조사 결과", time: "12:00" },
    { ...bok, date: "2026-11-25", name: "2026년 11월 경기지역 기업경기조사 결과" },
    { ...bok, date: "2026-12-16", name: "영국 11월 생산자물가지수(PPI)" },
    { date: "2026-12-23", category: "other", name: "한국경제인협회 12월 기업경기실사지수(BSI) 전망", importance: 3, confirmed: true, source: "fki.or.kr" },
    { date: "2026-12-22", category: "other", name: "11월 생산자물가지수", importance: 3, confirmed: true, source: "example.com" },
    { date: "2026-12-02", category: "cpi", name: "소비자물가동향 발표 — 2026년 11월", importance: 5, confirmed: true, time: "08:00" },
  ]);
  assert.deepEqual(more.map((e) => e.time), ["06:00", "06:00", "06:00", "12:00", undefined, undefined, undefined, undefined, "08:00"]);
});

test("생성 시각 전에 나온 오늘 발표: '(오늘 06:00 — 이미 발표됨)', 아직이면 '(오늘)'", () => {
  const events = applyBokStatsReleaseTime(CACHE_1215);
  const [briefing, trade, usPpi] = events;
  const at0641 = kst("2026-12-15T06:41");
  assert.match(formatKrMacroEventLine(trade, "2026-12-15", at0641), /수출입물가지수 및 무역지수 발표 \(오늘 06:00 — 이미 발표됨\) — 한국은행이/);
  assert.match(formatKrMacroEventLine(briefing, "2026-12-15", at0641), /\(오늘\) 14:00 KST/);
  assert.match(formatKrMacroEventLine(usPpi, "2026-12-15", at0641), /\(오늘\) 22:30 KST/);
  // 05:50 실행이면 아직 예정이다
  assert.match(formatKrMacroEventLine(trade, "2026-12-15", kst("2026-12-15T05:50")), /\(오늘\) 06:00 KST/);
  // now를 안 넘기면 시각을 비교하지 않는다(기존 동작)
  assert.match(formatKrMacroEventLine(trade, "2026-12-15"), /\(오늘\) 06:00 KST/);
});

test("08:00 고용동향: 06:41 실행은 '(오늘)', 08:10 백업 실행은 '이미 발표됨'", () => {
  const e: KrMacroEvent = { date: "2026-12-16", category: "employment", name: "고용동향 발표 — 2026년 11월", importance: 4, confirmed: true, time: "08:00" };
  assert.match(formatKrMacroEventLine(e, "2026-12-16", kst("2026-12-16T06:41")), /\(오늘\) 08:00 KST/);
  assert.match(formatKrMacroEventLine(e, "2026-12-16", kst("2026-12-16T08:10")), /\(오늘 08:00 — 이미 발표됨\)/);
  assert.equal(isReleasedBefore(e, kst("2026-12-16T08:00")), true);
});

test("추정 일정·시각 없는 일정은 '이미 발표됨'으로 판정하지 않는다", () => {
  const now = kst("2026-12-15T06:41");
  assert.equal(isReleasedBefore({ date: "2026-12-15", category: "other", name: "그린북", importance: 3, confirmed: true }, now), false);
  const est: KrMacroEvent = { date: "2026-12-15", category: "other", name: "생산자물가지수", importance: 3, confirmed: false, time: "06:00" };
  assert.equal(isReleasedBefore(est, now), false);
  assert.match(formatKrMacroEventLine(est, "2026-12-15", now), /\[발표일 추정 — 확정 아님\]/);
});

// ── 2026-12-24: 같은 지표가 캐시에 두 날짜로 들어온 경우 ──
test("같은 지표·같은 대상 월이 두 날짜면 둘 다 추정으로 내린다 — 12월 소비자동향조사 12/21·12/24", async () => {
  const { demoteConflictingDuplicates, isEstimatedKrMacroEvent, formatKrMacroEventLine, krSeriesKey } = await import("./kr-macro-calendar");
  // data/kr-macro-calendar.json (2026-12-20 갱신)의 실제 두 항목
  const a = { date: "2026-12-21", category: "other" as const, name: "한국은행 2026년 12월 소비자동향조사 결과 발표", importance: 2 as const, confirmed: true, time: "06:00" };
  const b = { date: "2026-12-24", category: "other" as const, name: "한국은행 2026년 12월 소비자동향조사 결과 (ECOS 공표)", importance: 2 as const, confirmed: true, time: "06:00" };
  const ppi = { date: "2026-12-22", category: "other" as const, name: "한국은행 2026년 11월 생산자물가지수(PPI) 발표", importance: 2 as const, confirmed: true, time: "06:00" };
  assert.equal(krSeriesKey(a.name), krSeriesKey(b.name));
  assert.notEqual(krSeriesKey(a.name), krSeriesKey(ppi.name));
  const logs: string[] = [];
  const out = demoteConflictingDuplicates([a, ppi, b], (m) => logs.push(m));
  assert.equal(isEstimatedKrMacroEvent(out[0]), true);
  assert.equal(isEstimatedKrMacroEvent(out[2]), true);
  assert.equal(isEstimatedKrMacroEvent(out[1]), false); // 다른 지표는 그대로
  assert.equal(logs.length, 1);
  assert.match(logs[0], /12\/21·12\/24/);
  // 틀린 날(12-21)에 '(오늘)'로 올라가지 않는다
  const line = formatKrMacroEventLine(out[0], "2026-12-21");
  assert.doesNotMatch(line, /\(오늘\)/);
  assert.match(line, /발표일 추정 — 확정 아님/);
});

test("같은 날짜에 두 번 들어온 같은 지표, 대상 월이 다른 같은 지표는 중복 충돌이 아니다", async () => {
  const { demoteConflictingDuplicates } = await import("./kr-macro-calendar");
  const base = { category: "other" as const, importance: 2 as const, confirmed: true };
  const same = [
    { ...base, date: "2026-12-24", name: "한국은행 2026년 12월 소비자동향조사 결과 발표" },
    { ...base, date: "2026-12-24", name: "한국은행 2026년 12월 소비자동향조사 결과 (ECOS 공표)" },
    { ...base, date: "2026-11-24", name: "한국은행 2026년 11월 소비자동향조사 결과 발표" },
    { ...base, date: "2027-01-14", name: "KOSPI200 선물·옵션 월물 만기일" },
  ];
  assert.ok(demoteConflictingDuplicates(same).every((e) => e.confirmed === true));
});

test("추정으로 내려간 지난 일정에는 '이미 발표됨'을 붙이지 않는다 — 12-22에 본 12/21 중복 일정", async () => {
  const { demoteConflictingDuplicates, formatKrMacroEventLine } = await import("./kr-macro-calendar");
  const base = { category: "other" as const, importance: 2 as const, confirmed: true, time: "06:00" };
  const out = demoteConflictingDuplicates([
    { ...base, date: "2026-12-21", name: "한국은행 2026년 12월 소비자동향조사 결과 발표" },
    { ...base, date: "2026-12-24", name: "한국은행 2026년 12월 소비자동향조사 결과 (ECOS 공표)" },
  ]);
  const line = formatKrMacroEventLine(out[0], "2026-12-22", new Date("2026-12-22T06:40:00+09:00"));
  assert.doesNotMatch(line, /이미 발표됨/);
  assert.match(line, /발표일 추정 — 확정 아님/);
});
