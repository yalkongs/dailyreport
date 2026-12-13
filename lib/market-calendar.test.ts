import { test } from "node:test";
import assert from "node:assert/strict";
import { getMarketCalendarInfo, isYearCovered, describeSessionRecency } from "./market-calendar";

// 2026 KR 휴장일 — 핫픽스 추가분 포함 전수
const KR_CLOSED_2026 = [
  "2026-01-01", "2026-02-16", "2026-02-17", "2026-02-18", "2026-03-02",
  "2026-05-01", "2026-05-05", "2026-05-25", "2026-06-03", "2026-07-17",
  "2026-08-17", "2026-09-24", "2026-09-25", "2026-10-05", "2026-10-09",
  "2026-12-25", "2026-12-31",
];

test("2026 KR 휴장일은 closed_holiday", () => {
  for (const d of KR_CLOSED_2026) {
    assert.equal(getMarketCalendarInfo(d).krStatus, "closed_holiday", `${d} 휴장이어야 함`);
  }
});

test("2026 정상 영업일은 open", () => {
  // 평일·비휴일: 06-02(화), 06-04(목), 06-05(금)
  for (const d of ["2026-06-02", "2026-06-04", "2026-06-05"]) {
    assert.equal(getMarketCalendarInfo(d).krStatus, "open", `${d} 영업일이어야 함`);
  }
});

test("2026 US 휴장일은 usStatus closed_holiday (예: MLK 01-19)", () => {
  assert.equal(getMarketCalendarInfo("2026-01-19").usStatus, "closed_holiday");
});

test("주말은 closed_weekend (양국)", () => {
  // 2026-06-06 토, 06-07 일
  assert.equal(getMarketCalendarInfo("2026-06-06").krStatus, "closed_weekend");
  assert.equal(getMarketCalendarInfo("2026-06-07").usStatus, "closed_weekend");
});

test("isYearCovered: 2026은 양국 모두 true", () => {
  assert.equal(isYearCovered(2026, "kr"), true);
  assert.equal(isYearCovered(2026, "us"), true);
});

test("2027: 양국 등록 · 대체공휴일·관측일 · 평일 휴장 수(KR 16, US 10)", () => {
  assert.equal(isYearCovered(2027, "kr"), true);
  assert.equal(isYearCovered(2027, "us"), true);
  const closed = (market: "kr" | "us") => {
    const out: string[] = [];
    for (let t = Date.UTC(2027, 0, 1); t <= Date.UTC(2027, 11, 31); t += 86400000) {
      const d = new Date(t).toISOString().slice(0, 10);
      const info = getMarketCalendarInfo(d);
      if ((market === "kr" ? info.krStatus : info.usStatus) === "closed_holiday") out.push(d);
    }
    return out;
  };
  assert.equal(closed("kr").length, 16); // 표의 날짜가 주말이면 closed_weekend라 수가 줄어든다
  assert.equal(closed("us").length, 10);
  assert.equal(getMarketCalendarInfo("2027-02-09").krHolidayName, "설날 대체공휴일");
  assert.equal(getMarketCalendarInfo("2027-07-19").krStatus, "closed_holiday");
  assert.equal(getMarketCalendarInfo("2027-06-07").krStatus, "open"); // 현충일(일)은 대체공휴일 없음
  assert.equal(getMarketCalendarInfo("2027-12-24").usStatus, "closed_holiday");
  assert.equal(getMarketCalendarInfo("2027-01-04").krPrevTradingDay, "2026-12-30");
});

test("2027 미국 휴일 이름은 일정표에서 모두 한글로 나온다", async () => {
  const { marketHolidaysBetween } = await import("./market-calendar");
  const { buildReportCalendar } = await import("./report-calendar");
  for (const h of marketHolidaysBetween("2027-01-01", "2027-12-31").filter((x) => x.market === "us")) {
    const rows = buildReportCalendar(h.date, [], [], { days: 0 });
    assert.ok(rows.some((r) => /미국 증시 휴장/.test(r.event) && !/[A-Za-z]/.test(r.event)), `${h.date} ${h.name}`);
  }
});

test("isYearCovered: 데이터 없는 연도는 false", () => {
  assert.equal(isYearCovered(2099, "kr"), false);
  assert.equal(isYearCovered(2099, "us"), false);
});

test("describeSessionRecency: 화요일(갭1) → KR '전 거래일', US '간밤'", () => {
  const info = getMarketCalendarInfo("2026-06-30"); // 화, prev=06-29(월)
  const kr = describeSessionRecency("2026-06-30", info.krPrevTradingDay, "kr");
  assert.equal(kr.gapDays, 1);
  assert.match(kr.phrase, /전 거래일/);
  const us = describeSessionRecency("2026-06-30", info.usPrevTradingDay, "us");
  assert.equal(us.gapDays, 1);
  assert.match(us.phrase, /간밤/);
});

test("describeSessionRecency: 월요일(갭3) → 양쪽 '지난 금요일', '간밤' 불포함", () => {
  const info = getMarketCalendarInfo("2026-06-29"); // 월, prev=06-26(금)
  const kr = describeSessionRecency("2026-06-29", info.krPrevTradingDay, "kr");
  assert.equal(kr.gapDays, 3);
  assert.match(kr.phrase, /지난 금요일/);
  const us = describeSessionRecency("2026-06-29", info.usPrevTradingDay, "us");
  assert.equal(us.gapDays, 3);
  assert.match(us.phrase, /지난 금요일/);
  assert.doesNotMatch(us.phrase, /간밤/);
});

test("describeSessionRecency.readerPhrase: 갭1 KR '전 거래일', US '간밤', 기존 phrase 불변", () => {
  const info = getMarketCalendarInfo("2026-06-30");
  const kr = describeSessionRecency("2026-06-30", info.krPrevTradingDay, "kr");
  const us = describeSessionRecency("2026-06-30", info.usPrevTradingDay, "us");
  assert.equal(kr.readerPhrase, "전 거래일");
  assert.equal(us.readerPhrase, "간밤");
  assert.equal(kr.phrase, "전 거래일(어제, 2026-06-29)");
  assert.equal(us.phrase, "간밤(2026-06-29 현지 마감)");
});

test("describeSessionRecency.readerPhrase: 갭>1은 한국어 요일·일자, ISO 없음", () => {
  const info = getMarketCalendarInfo("2026-06-29"); // 월, prev 06-26(금)
  const kr = describeSessionRecency("2026-06-29", info.krPrevTradingDay, "kr");
  assert.equal(kr.readerPhrase, "지난 금요일(26일)");
  assert.equal(kr.phrase, "지난 금요일(2026-06-26)");
  const us = describeSessionRecency("2026-06-29", info.usPrevTradingDay, "us");
  assert.equal(us.readerPhrase, "지난 금요일(26일)");
  const k2 = describeSessionRecency("2026-10-06", "2026-10-02", "kr");
  assert.equal(k2.readerPhrase, "지난 금요일(2일)");
});
