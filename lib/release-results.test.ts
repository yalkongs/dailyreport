import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyReleaseSchedule, collectKrCcsiResult, signedPct, periodLabel, expectedReferenceMonth, type Fetcher } from "./release-results";
import type { EconomicEvent } from "./types";

// FRED 응답 모양은 API 문서(fred/series/observations, fred/release/dates)의 예시를 따른다.
// 수치는 2026-12-24 피드백의 실제 발표치(GDP +4.3%, PCE +0.1%/+3.8%, 근원 +0.2%/+3.4%)와 FRED 계열 페이지의 최신 관측 기간.
function fredFetcher(opts: { withData: Record<number, string[]>; obs: Record<string, { date: string; value: string }>; fail?: RegExp }): { fetcher: Fetcher; urls: string[] } {
  const urls: string[] = [];
  const fetcher = (async (url: string) => {
    urls.push(url);
    if (opts.fail?.test(url)) throw new Error("HTTP 500");
    const u = new URL(url);
    if (u.pathname.endsWith("/release/dates")) {
      assert.equal(u.searchParams.get("include_release_dates_with_no_data"), "false");
      return { release_dates: (opts.withData[Number(u.searchParams.get("release_id"))] ?? []).map((date) => ({ date })) };
    }
    const key = `${u.searchParams.get("series_id")}:${u.searchParams.get("units")}`;
    return { observations: opts.obs[key] ? [opts.obs[key]] : [] };
  }) as Fetcher;
  return { fetcher, urls };
}

const ev = (releaseId: number, event: string, date: string, released: boolean): EconomicEvent => ({
  date, kstDate: date, time: "22:30", country: "US", event, importance: 4, releaseId, ...(released ? { released: true } : {}),
});

test("12-24: 전날 밤 나온 GDP·PCE에 발표치를 채운다", async () => {
  const { fetcher } = fredFetcher({
    withData: { 53: ["2026-12-23", "2026-11-25"], 54: ["2026-12-23", "2026-11-25"] },
    obs: {
      "A191RL1Q225SBEA:lin": { date: "2026-07-01", value: "4.3" },
      "PCEPI:lin": { date: "2026-11-01", value: "132.847" },
      "PCEPI:pch": { date: "2026-11-01", value: "0.11234" },
      "PCEPI:pc1": { date: "2026-11-01", value: "3.80912" },
      "PCEPILFE:pch": { date: "2026-11-01", value: "0.2031" },
      "PCEPILFE:pc1": { date: "2026-11-01", value: "3.4402" },
    },
  });
  const out = await verifyReleaseSchedule([ev(53, "Gross Domestic Product", "2026-12-23", true), ev(54, "PCE", "2026-12-23", true)], "k", fetcher);
  assert.equal(out.events[0].actual, "3분기 실질 GDP 전기 대비 연율 +4.3% (FRED 확인)");
  assert.equal(out.events[1].actual, "11월 PCE 물가 전월 대비 +0.1%, 전년 대비 +3.8% · 근원 PCE 물가 전월 대비 +0.2%, 전년 대비 +3.4% (FRED 확인)");
  assert.deepEqual(out.mismatches, []);
});

test("일정에는 발표됐다는데 FRED 실제 발표일에 없으면 발표치를 싣지 않고 불일치로 남긴다", async () => {
  const { fetcher } = fredFetcher({ withData: { 53: ["2026-11-25"] }, obs: { "A191RL1Q225SBEA:lin": { date: "2026-07-01", value: "4.3" } } });
  const logs: string[] = [];
  const out = await verifyReleaseSchedule([ev(53, "Gross Domestic Product", "2026-12-23", true)], "k", fetcher, (m) => logs.push(m));
  assert.equal(out.events[0].actual, undefined);
  assert.equal(out.mismatches.length, 1);
  assert.match(logs[0], /실제 발표일 목록에 없음/);
});

test("12-21: '12/23 주택착공 예정'은 11월 값이 이미 나와 있으므로 일정에서 뺀다(이번 오류를 잡았을 검사)", async () => {
  const { fetcher } = fredFetcher({ withData: {}, obs: { "HOUST:lin": { date: "2026-11-01", value: "1191" }, "PCEPI:lin": { date: "2026-10-01", value: "132.7" } } });
  const out = await verifyReleaseSchedule([ev(27, "Housing Starts", "2026-12-23", false), ev(54, "PCE", "2026-12-23", false)], "k", fetcher);
  assert.deepEqual(out.events.map((e) => e.event), ["PCE"]); // 10월 값까지만 있는 PCE는 그대로 예정
  assert.match(out.mismatches[0], /Housing Starts.*11월 값이 이미 나와 있음/);
});

test("12-16: '12/17 주택착공 예정'은 10월 값까지만 있으므로 그대로 둔다. 분기 지표(GDP)는 이 검사를 하지 않는다", async () => {
  const { fetcher, urls } = fredFetcher({ withData: {}, obs: { "HOUST:lin": { date: "2026-10-01", value: "1250" } } });
  const out = await verifyReleaseSchedule([ev(27, "Housing Starts", "2026-12-17", false), ev(53, "Gross Domestic Product", "2026-12-23", false)], "k", fetcher);
  assert.equal(out.events.length, 2);
  assert.equal(urls.some((u) => u.includes("A191RL1Q225SBEA")), false);
});

test("밀린 발표(대상 월이 두 달 전)는 지우지 않는다 — 1/30 PPI(12월분)", async () => {
  const { fetcher } = fredFetcher({ withData: {}, obs: { "PPIFIS:lin": { date: "2025-11-01", value: "150" } } });
  const out = await verifyReleaseSchedule([ev(46, "Producer Price Index", "2026-01-30", false)], "k", fetcher);
  assert.equal(out.events.length, 1);
});

test("조회가 실패하면 일정을 그대로 둔다(리포트를 막지 않는다)", async () => {
  const { fetcher } = fredFetcher({ withData: {}, obs: {}, fail: /./ });
  const input = [ev(53, "Gross Domestic Product", "2026-12-23", true), ev(27, "Housing Starts", "2026-12-23", false)];
  const out = await verifyReleaseSchedule(input, "k", fetcher);
  assert.deepEqual(out.events, input);
});

test("대표 계열과 대상 기간이 다른 값은 쓰지 않는다", async () => {
  const { fetcher } = fredFetcher({
    withData: { 54: ["2026-12-23"] },
    obs: { "PCEPI:lin": { date: "2026-11-01", value: "132.8" }, "PCEPI:pch": { date: "2026-11-01", value: "0.1" }, "PCEPILFE:pch": { date: "2026-10-01", value: "0.3" } },
  });
  const out = await verifyReleaseSchedule([ev(54, "PCE", "2026-12-23", true)], "k", fetcher);
  assert.equal(out.events[0].actual, "11월 PCE 물가 전월 대비 +0.1% (FRED 확인)");
});

test("표기 도우미", () => {
  assert.equal(signedPct(-0.04), "0.0%");
  assert.equal(signedPct(-0.26), "-0.3%");
  assert.equal(periodLabel("2026-07-01", "quarterly"), "3분기");
  assert.equal(periodLabel("2026-11-01", "monthly"), "11월");
  assert.equal(expectedReferenceMonth("2027-01-20"), "2026-12-01");
  assert.equal(expectedReferenceMonth("2026-12-23"), "2026-11-01");
});

// ECOS StatisticSearch 응답 모양은 lib/ecos-data.ts가 쓰는 것과 같다(row: TIME·DATA_VALUE·ITEM_NAME1).
const ecos = (rows: Array<[string, string]>, name = "소비자심리지수"): Fetcher =>
  (async () => ({ StatisticSearch: { row: rows.map(([TIME, DATA_VALUE]) => ({ TIME, DATA_VALUE, ITEM_NAME1: name, ITEM_NAME2: "전체" })) } })) as Fetcher;
const SCHEDULE = [{ date: "2026-12-24", name: "한국은행 2026년 12월 소비자동향조사 결과 (ECOS 공표)" }, { date: "2026-12-30", name: "산업활동동향 발표 — 2026년 11월" }];

test("12-24: 12월 소비자심리지수가 ECOS에 있으면 결과 한 줄 — 102.0, 전월 대비 -1.1p", async () => {
  const out = await collectKrCcsiResult(SCHEDULE, "k", ecos([["202610", "104.0"], ["202611", "103.1"], ["202612", "102.0"]]));
  assert.deepEqual(out, ["2026년 12월 소비자심리지수(CCSI) 102.0, 전월 대비 -1.1p — 한국은행 ECOS에 게시됨(이미 발표된 지표)"]);
});

test("12-21: 12월 값이 아직 없으면 결과 없음(아직 발표 전) · 항목 이름이 다르면 쓰지 않음 · 일정에 없으면 조회하지 않음", async () => {
  assert.deepEqual(await collectKrCcsiResult(SCHEDULE, "k", ecos([["202610", "104.0"], ["202611", "103.1"]])), []);
  assert.deepEqual(await collectKrCcsiResult(SCHEDULE, "k", ecos([["202612", "102.0"]], "현재생활형편CSI")), []);
  let called = 0;
  const spy = (async () => { called++; return {}; }) as Fetcher;
  assert.deepEqual(await collectKrCcsiResult([SCHEDULE[1]], "k", spy), []);
  assert.equal(called, 0);
});
