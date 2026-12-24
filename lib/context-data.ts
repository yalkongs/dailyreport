/**
 * 컨텍스트 데이터 오케스트레이터
 * 모든 컨텍스트 소스를 병렬 수집하고, 실패해도 계속 진행
 */

import { collectNews } from "./news-collector";
import { collectEconomicCalendar, reportDateOverride } from "./economic-calendar";
import { collectFredData } from "./fred-data";
import { collectEcosData } from "./ecos-data";
import { collectInvestorFlow } from "./krx-investor-flow";
import { collectHistoricalData, collectKospiSessions, collectVix } from "./market-data";
import { collectPolicyRates, formatPolicyRateLog } from "./policy-rate";
import { getUpcomingKrMacroEvents } from "./kr-macro-calendar";
import { collectKrCcsiResult } from "./release-results";
import { fetchWithTimeout } from "./fetch-utils";
import type { ContextData, ContextError, MarketSentiment } from "./types";

/** 일정에 있는 한국 지표 가운데 결과가 이미 게시된 것(현재 소비자심리지수). 키 없음·조회 실패면 [] — 리포트를 막지 않는다. */
async function collectKrReleaseResults(): Promise<string[]> {
  const apiKey = process.env.ECOS_API_KEY;
  if (!apiKey) return [];
  const todayKst = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  // 지난 날짜 재생성에서는 조회하지 않는다 — 지금 ECOS에 있는 값은 그날 아침에는 없던 값일 수 있다.
  const override = reportDateOverride();
  if (override && override !== todayKst) return [];
  try {
    return await collectKrCcsiResult(getUpcomingKrMacroEvents(todayKst, 7), apiKey, fetchWithTimeout, (m) => console.log(m));
  } catch (err) {
    console.log(`  ⚠️ 한국 발표 결과 조회 실패(${(err as Error).message}) — 결과 없이 진행`);
    return [];
  }
}

// CNN Fear & Greed 수집은 뺐다(2026-11-27): CNN 서버가 10-18부터 매일 HTTP 418로 막아 항목이 조용히 비었다.
// 시장 심리는 VIX로 준다. MarketSentiment.fearGreed 필드는 다른 출처가 생기면 다시 쓸 수 있게 남겨 둔다.

export async function collectContextData(): Promise<ContextData> {
  console.log("📰 컨텍스트 데이터 수집 시작...");
  const errors: ContextError[] = [];

  // 모든 소스 병렬 수집 — 개별 실패는 전체를 중단하지 않음
  const [news, calendar, fred, ecos, investorFlow, vix, historical, policyRateResult, kospiSessions, krReleaseResults] =
    await Promise.all([
      collectNews().catch((err) => {
        errors.push({ source: "news", status: "error", message: (err as Error).message });
        return [] as Awaited<ReturnType<typeof collectNews>>;
      }),
      collectEconomicCalendar().catch((err) => {
        errors.push({ source: "calendar", status: "error", message: (err as Error).message });
        return [] as Awaited<ReturnType<typeof collectEconomicCalendar>>;
      }),
      collectFredData().catch((err) => {
        errors.push({ source: "fred", status: "error", message: (err as Error).message });
        return [] as Awaited<ReturnType<typeof collectFredData>>;
      }),
      collectEcosData().catch((err) => {
        errors.push({ source: "ecos", status: "error", message: (err as Error).message });
        return [] as Awaited<ReturnType<typeof collectEcosData>>;
      }),
      collectInvestorFlow().catch((err) => {
        errors.push({ source: "krx", status: "error", message: (err as Error).message });
        return null;
      }),
      collectVix().catch((err) => {
        errors.push({ source: "vix", status: "error", message: (err as Error).message });
        return undefined;
      }),
      collectHistoricalData().catch((err) => {
        errors.push({ source: "historical", status: "error", message: (err as Error).message });
        return [] as Awaited<ReturnType<typeof collectHistoricalData>>;
      }),
      collectPolicyRates().catch((err) => ({
        rates: { fed: null, bok: null },
        errors: [{ source: "policy-rate", status: "error", message: (err as Error).message }],
      })),
      // 카드 스트라이프 전용 — 실패해도 [] 를 돌려주며, 리포트 근거(contextErrors·tier)에는 넣지 않는다.
      collectKospiSessions(20),
      collectKrReleaseResults(),
    ]);

  const sentiment: MarketSentiment = {};
  if (vix) sentiment.vix = vix;

  errors.push(...policyRateResult.errors);

  const contextData: ContextData = {
    news,
    economicCalendar: calendar,
    fredIndicators: fred,
    sentiment,
    investorFlow,
    koreanBonds: ecos,
    policyRates: policyRateResult.rates,
    historicalComparison: historical,
    contextErrors: errors,
    kospiSessions,
    krReleaseResults,
  };

  // 수집 결과 로그
  console.log(`  📰 뉴스: ${news.length}건`);
  console.log(`  📅 캘린더: ${calendar.length}건`);
  console.log(`  📊 FRED: ${fred.length}건`);
  console.log(`  🏦 ECOS: ${ecos.length}건`);
  console.log(`  ${formatPolicyRateLog(policyRateResult.rates)}`);
  console.log(`  💰 투자자 수급: ${investorFlow ? "OK" : "없음"}`);
  console.log(`  😨 VIX: ${vix ? vix.value.toFixed(2) : "없음"}`);
  console.log(`  📈 과거 비교: ${historical.length}건`);
  console.log(`  🟥 코스피 일봉(카드): ${kospiSessions.length}거래일`);
  if (errors.length > 0) {
    console.log(`  ⚠️ 수집 에러: ${errors.map((e) => `${e.source}(${e.message})`).join(", ")}`);
  }
  console.log(`✅ 컨텍스트 데이터 수집 완료`);

  return contextData;
}
