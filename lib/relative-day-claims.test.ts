import { test } from "node:test";
import assert from "node:assert/strict";
import { findRelativeDayMismatches, type ScheduledRelease } from "./relative-day-claims";

// 12-01(화) 리포트가 받던 일정: 한국 매크로 캐시(어제~7일 뒤) + FRED
const REL_1201: ScheduledRelease[] = [
  { country: "KR", date: "2026-11-30", name: "산업활동동향 발표 — 2026년 10월" },
  { country: "KR", date: "2026-12-02", name: "소비자물가동향 발표 — 2026년 11월" },
  { country: "US", date: "2026-12-04", name: "Employment Situation" },
  { country: "US", date: "2026-12-10", name: "미국 FOMC 기준금리 결정 (12월)" },
];

test("12-01 실문장: 전날 발표된 산업활동동향을 '오늘', 내일 CPI를 '모레'로 쓰면 위반", () => {
  const hits = findRelativeDayMismatches(
    "오늘 오전 8시 10월 산업활동동향 발표가 첫 단서입니다.\n모레 오전 8시 11월 소비자물가가 나옵니다.",
    REL_1201,
    "2026-12-01",
  );
  assert.equal(hits.length, 2);
  assert.match(hits[0], /일정상 어제/);
  assert.match(hits[1], /일정상 내일/);
});

test("맞는 시점어·일정에 없는 지표·멀리 떨어진 시점어는 통과", () => {
  const ok = [
    "어제 발표된 10월 산업활동동향은 생산 반등을 보였습니다.",
    "내일 오전 8시 11월 소비자물가동향이 발표됩니다.",
    "금요일 밤 미국 고용지표가 나옵니다.",
    "오늘 장에서는 외국인 수급과 환율이 관건이고, 이번 주 후반에 나올 지표들이 방향을 정합니다. 소비자물가는 수요일입니다.",
    "오늘 개장 전 확인할 것은 내일 소비자물가입니다.", // 가장 가까운 시점어는 '내일'
    "오늘 발표되는 생산자물가가 변수입니다.", // 일정에 없음 — 모름
  ].join("\n");
  assert.deepEqual(findRelativeDayMismatches(ok, REL_1201, "2026-12-01"), []);
});

test("미국 지표는 미국 일정과 대조한다", () => {
  assert.equal(findRelativeDayMismatches("내일 밤 미국 고용지표가 발표됩니다.", REL_1201, "2026-12-01").length, 1);
  assert.deepEqual(findRelativeDayMismatches("모레 밤 미국 고용지표가 발표됩니다.", REL_1201, "2026-12-02"), []);
});

test("밤 발표·미국 용어는 한국 일정과 섞지 않는다(11-06 '오늘 밤 고용보고서' — 한국 고용동향은 11/11)", () => {
  const rel: ScheduledRelease[] = [{ country: "KR", date: "2026-11-11", name: "10월 고용동향" }];
  assert.deepEqual(findRelativeDayMismatches("오늘 밤 고용보고서 주목", rel, "2026-11-06"), []);
  assert.deepEqual(findRelativeDayMismatches("오늘 밤 PPI 결과가 다음 주 첫 단추입니다.", rel, "2026-11-13"), []);
  assert.equal(findRelativeDayMismatches("오늘 오전 고용동향이 나옵니다.", rel, "2026-11-06").length, 1);
});

test("Codex 지적: 시장을 꾸미는 시점어·다른 나라·모호한 나라는 판단을 바꾼다", () => {
  assert.deepEqual(findRelativeDayMismatches("오늘 시장은 소비자물가 발표를 기다립니다.", REL_1201, "2026-12-01"), []);
  assert.deepEqual(findRelativeDayMismatches("오늘 증시는 산업활동동향 부진을 소화합니다.", REL_1201, "2026-12-01"), []);
  assert.deepEqual(findRelativeDayMismatches("오늘 중국 소비자물가가 발표됩니다.", REL_1201, "2026-12-01"), []);
  const withUsCpi: ScheduledRelease[] = [...REL_1201, { country: "US", date: "2026-12-01", name: "Consumer Price Index" }];
  assert.deepEqual(findRelativeDayMismatches("미국에서는 오늘 22:30에 CPI가 발표됩니다.", withUsCpi, "2026-12-01"), []);
  // FOMC: 12/9 결정 → 한국시간 12/10 새벽
  const fomc: ScheduledRelease[] = [{ country: "US", date: "2026-12-10", name: "FOMC 기준금리 결정" }];
  assert.equal(findRelativeDayMismatches("오늘 새벽 FOMC 결과가 나옵니다.", fomc, "2026-12-09").length, 1);
  assert.deepEqual(findRelativeDayMismatches("내일 새벽 FOMC 결과가 나옵니다.", fomc, "2026-12-09"), []);
});
