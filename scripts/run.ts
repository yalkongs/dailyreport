import { isLateScheduledRun } from "../lib/schedule-cutoff";
import * as fs from "fs";
import * as path from "path";
import { collectAllMarketData, collectKospiSessions, collectionFailureCounts, OPTIONAL_SYMBOLS, toKSTString } from "../lib/market-data";
import { collectContextData } from "../lib/context-data";
import { buildSessionTimeline } from "../lib/session-timeline";
import { collectUsSessionMoves } from "../lib/etf/market-context";
import { generateReport } from "../lib/claude-client";
import { summarySentence } from "../lib/market-summary";
import type { AntiRepetitionContext } from "../lib/claude-client";
import type { ContextData } from "../lib/types";
import { selectAngle } from "../lib/narrative-angles";
import { analyzeSideways, selectDeepDiveTopic } from "../lib/sideways-detector";
import { analyzeMarketMode } from "../lib/market-mode";
import { getMarketCalendarInfo, describeMarketCalendar, isYearCovered } from "../lib/market-calendar";
import { analyzeEvidenceConfidence } from "../lib/evidence-confidence";
// (2026-05-25) holiday-notice 임포트 제거 — 한국 휴장 시 안내 발송 없이 silent skip 정책으로 변경.
import {
  getRecentEntries,
  saveNarrativeEntry,
} from "../lib/narrative-memory";
import { saveMarketPreviewImage, marketPreviewFilename } from "../lib/market/preview";
import { decodeHtmlEntities } from "../lib/html-entities";
import {
  decideDuplicateGuard,
  decidePriceHashGuard,
  readLastDataHash,
  retryOnce,
  saveMarketReportBundle,
} from "../lib/market-run-guards";
import type { ReportsIndex, MarketSnapshot, MarketSnapshotItem, MarketDataCollection } from "../lib/types";

const REPORTS_DIR = path.join(process.cwd(), "public", "reports");
const INDEX_PATH = path.join(process.cwd(), "data", "reports-index.json");
const SNAPSHOT_PATH = path.join(process.cwd(), "data", "market-snapshot.json");
const LAST_DATA_HASH_PATH = path.join(process.cwd(), "data", "last-data-hash.txt");

function ensureDirectories() {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(INDEX_PATH), { recursive: true });
}

function loadIndex(): ReportsIndex {
  if (fs.existsSync(INDEX_PATH)) {
    return JSON.parse(fs.readFileSync(INDEX_PATH, "utf-8"));
  }
  return { reports: [], lastUpdated: toKSTString(new Date()) };
}

function extractHeadlineFromHtml(html: string): { headline: string; subline: string } {
  // cover-headline에서 추출
  const headlineMatch = html.match(/class="cover-headline"[^>]*>([^<]+)/)
    || html.match(/class="[^"]*headline[^"]*"[^>]*>([^<]+)/)
    || html.match(/<h1[^>]*>([^<]+)<\/h1>/);
  const sublineMatch = html.match(/class="cover-subline"[^>]*>([^<]+)/)
    || html.match(/class="[^"]*subline[^"]*"[^>]*>([^<]+)/);
  // 정규식 추출값은 HTML 엔티티(&amp; 등)가 그대로 남으므로 디코드한다.
  // (미디코드 시 reports-index.json·프리뷰 PNG에 "S&amp;P"로 노출됨)
  return {
    headline: decodeHtmlEntities(headlineMatch?.[1]?.trim() || "iM AI Market Report"),
    subline: decodeHtmlEntities(sublineMatch?.[1]?.trim() || ""),
  };
}

function buildMarketSnapshot(data: MarketDataCollection): MarketSnapshot {
  const items: MarketSnapshotItem[] = [];

  const addIndex = (idx: { nameKo: string; price: number | null; change: number | null; changePercent: number | null }) => {
    if (idx.price == null) return;
    const pct = idx.changePercent ?? 0;
    items.push({
      name: idx.nameKo,
      value: idx.price.toLocaleString("en-US", { maximumFractionDigits: 2 }),
      change: `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`,
      changePercent: pct,
      direction: pct > 0.01 ? "up" : pct < -0.01 ? "down" : "flat",
    });
  };

  const addForex = (fx: { nameKo: string; rate: number | null; change: number | null; changePercent: number | null }) => {
    if (fx.rate == null) return;
    const pct = fx.changePercent ?? 0;
    items.push({
      name: fx.nameKo,
      value: fx.rate.toLocaleString("en-US", { maximumFractionDigits: 2 }),
      change: `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`,
      changePercent: pct,
      direction: pct > 0.01 ? "up" : pct < -0.01 ? "down" : "flat",
    });
  };

  const addCommodity = (c: { nameKo: string; price: number | null; changePercent: number | null }) => {
    if (c.price == null) return;
    const pct = c.changePercent ?? 0;
    items.push({
      name: c.nameKo,
      value: `$${c.price.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
      change: `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`,
      changePercent: pct,
      direction: pct > 0.01 ? "up" : pct < -0.01 ? "down" : "flat",
    });
  };

  // 핵심 지표만 선택
  for (const idx of data.koreaStocks) addIndex(idx);
  // 첫 화면 시장 요약 격자는 9칸 유지(사용자 결정 2026-11-13) — 선택 지표(^SOX) 제외.
  for (const idx of data.usStocks) if (!OPTIONAL_SYMBOLS.has(idx.symbol)) addIndex(idx);
  // 원/달러만
  const usdkrw = data.forex.find(f => f.symbol === "KRW=X");
  if (usdkrw) addForex(usdkrw);
  // WTI
  const wti = data.commodities.find(c => c.symbol === "CL=F");
  if (wti) addCommodity(wti);
  // 금
  const gold = data.commodities.find(c => c.symbol === "GC=F");
  if (gold) addCommodity(gold);
  // 비트코인
  const btc = data.crypto.find(c => c.symbol === "BTC-USD");
  if (btc) {
    const pct = btc.changePercent ?? 0;
    items.push({
      name: btc.nameKo,
      value: `$${(btc.price ?? 0).toLocaleString("en-US", { maximumFractionDigits: 0 })}`,
      change: `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`,
      changePercent: pct,
      direction: pct > 0.01 ? "up" : pct < -0.01 ? "down" : "flat",
    });
  }

  return {
    date: data.date,
    dayOfWeek: data.dayOfWeek,
    collectedAt: data.collectedAt,
    headline: "",
    items,
  };
}

async function main() {
  console.log("🚀 iM AI Market Report 생성 파이프라인 시작\n");

  ensureDirectories();

  // FORCE_REGENERATE=true는 중복 실행 가드(Step 1a)와 가격 해시 가드(Step 2) 둘 다 우회한다.
  const forceRegenerate = process.env.FORCE_REGENERATE === "true";

  if (isLateScheduledRun(process.env.GITHUB_EVENT_NAME)) {
    console.log("⏰ 백업 schedule 실행이 허용 창(06:30~08:50 KST) 밖입니다 — 미국 장중·한국 개장 뒤 시세로 아침 리포트를 만들지 않습니다.");
    process.exit(0);
  }

  // Step 1: 데이터 수집
  console.log("━━━ Step 1: 시장 데이터 수집 ━━━");
  const marketData = await collectAllMarketData();
  console.log();

  // Step 1-guard: 휴일 데이터 커버리지 — 데이터가 낡으면(연도 미커버) 조용한 오발송
  // 대신 큰 소리로 실패한다. exit(1) → GitHub 스케줄 실패 → repo 소유자 자동 이메일.
  // (정상 휴장 skip은 아래 Step 1c에서 exit(0) — exit 코드로 구분된다.)
  {
    const year = Number(marketData.date.slice(0, 4));
    if (!isYearCovered(year, "kr")) {
      console.error(`❌ ${year}년 KR 휴일 데이터 없음 — lib/market-calendar.ts 갱신 필요. 안전을 위해 발송 중단.`);
      process.exit(1);
    }
    if (!isYearCovered(year, "us")) {
      console.warn(`⚠️ ${year}년 US 휴일 데이터 없음 — 미국 휴장 가드레일 저하(별 sub-project B). 발송은 계속.`);
    }
  }

  // Step 1a: 중복 실행 방지 가드 — 오늘 자 리포트가 이미 있으면 종료
  // (GitHub Actions 크론 지연·수동 실행 충돌로 인한 중복 생성/텔레그램 재발송 방지)
  // HTML·인덱스는 있는데 프리뷰 PNG만 없으면 PNG만 복구한다(AI 재호출 없음, F03).
  console.log("━━━ Step 1a: 중복 실행 방지 체크 ━━━");
  {
    const todayDate = marketData.date;
    const todayHtmlPath = path.join(REPORTS_DIR, `${todayDate}.html`);
    const todayPreviewPath = path.join(REPORTS_DIR, marketPreviewFilename(todayDate));
    const existingIndex = loadIndex();
    const todayEntry = existingIndex.reports.find((r) => r.date === todayDate);
    const htmlExists = fs.existsSync(todayHtmlPath);

    const action = decideDuplicateGuard({
      htmlExists,
      indexEntryExists: !!todayEntry,
      previewExists: fs.existsSync(todayPreviewPath),
      force: forceRegenerate,
    });

    if (action === "skip") {
      console.log(`✋ 오늘(${todayDate}) 리포트가 이미 존재합니다. 파이프라인을 종료합니다.`);
      console.log(`   기존 파일: ${todayHtmlPath}`);
      console.log(`   기존 헤드라인: "${todayEntry!.headline}"`);
      console.log(`   기존 생성 시각: ${todayEntry!.generatedAt}`);
      console.log(`   강제 재생성이 필요하면 FORCE_REGENERATE=true 환경변수로 실행하세요.`);
      process.exit(0);
    } else if (action === "repair-png") {
      // repair-png는 HTML·인덱스 항목이 모두 있을 때만 나온다
      const entry = todayEntry!;
      console.log(`🩹 오늘(${todayDate}) HTML·인덱스는 있으나 프리뷰 PNG가 없습니다 — 인덱스 헤드라인·카드 한 줄로 PNG만 복구합니다 (AI 호출 없음).`);
      // 개편 전 항목은 cardLine 이 없다 → 부제로 대신. 코스피 일봉은 수집 실패 시 [] (스트라이프 자리는 중립색).
      const repairSessions = await collectKospiSessions(20);
      const previewPath = await retryOnce(
        () => saveMarketPreviewImage(todayDate, {
          headline: entry.headline,
          line: entry.cardLine ?? entry.subline,
          sessions: repairSessions,
        }),
        (err) => console.warn(`⚠️  프리뷰 PNG 복구 실패 — 1회 재시도합니다:`, err),
      );
      console.log(`🖼️  프리뷰 이미지 복구 완료: ${previewPath}`);
      console.log(`   리포트 본문·인덱스는 그대로 둡니다. 커밋 단계가 복구된 PNG를 반영합니다.`);
      process.exit(0);
    } else if (htmlExists && todayEntry) {
      console.log(`⚠️ 오늘(${todayDate}) 리포트가 이미 존재하지만 FORCE_REGENERATE=true로 재생성합니다.`);
    } else {
      console.log(`✓ 오늘(${todayDate}) 신규 리포트 생성 진행`);
    }
  }
  console.log();

  // Phase B (2026-05-22) → 2026-05-25 정책 변경: **한국 휴장이면 완전 silent skip**.
  // 한국 고객 대상이라 한국 장이 안 열리는 날은 발송 자체가 노이즈. Telegram 침묵.
  // 파일 미생성 → git changes 없음 → 워크플로의 Telegram step 자동 skip.
  // (양국 휴장은 이 안에 포함됨. 미국만 휴장이고 한국 정상이면 정상 발송)
  console.log("━━━ Step 1c: 시장 캘린더 체크 ━━━");
  const calendarInfo = getMarketCalendarInfo(marketData.date);
  console.log(`📅 ${describeMarketCalendar(calendarInfo)}`);
  if (calendarInfo.krStatus !== "open") {
    const reason = calendarInfo.krHolidayName ?? "주말";
    console.log(`🏖️ 한국 시장 휴장(${reason}) — 리포트 미생성·미발송 (silent skip).`);
    console.log(`   다음 한국 영업일: ${calendarInfo.krNextTradingDay}`);
    console.log(`   미국 시장: ${calendarInfo.usStatus === "open" ? "정상" : `휴장(${calendarInfo.usHolidayName ?? "주말"})`}`);
    process.exit(0);
  }
  console.log();

  // Step 1b: 컨텍스트 데이터 수집 (kill switch 지원)
  let contextData: ContextData | null = null;
  if (process.env.DISABLE_CONTEXT === "true") {
    console.log("━━━ Step 1b: 컨텍스트 수집 건너뜀 (DISABLE_CONTEXT=true) ━━━");
  } else {
    console.log("━━━ Step 1b: 컨텍스트 데이터 수집 ━━━");
    contextData = await collectContextData();
    // 2026-12-02: 국내 전일 등락의 해외 원인 후보 = 그 국내 장 직전 미국 장(일봉 종가로 계산, 6초 시한).
    // 12-01 마켓이 국내 11/30 반등을 그 뒤에 열린 간밤 반도체지수로 설명했다 — 직전 장(11/27 +4.69%) 수치가 입력에 없었다.
    try {
      const t = buildSessionTimeline(marketData.date);
      const alias: Record<string, string> = { "S&P500": "S&P 500", 다우: "다우존스" };
      contextData.priorUsMoves = (await collectUsSessionMoves(t.priorUsSession)).map((m) => ({ ...m, nameKo: alias[m.nameKo] ?? m.nameKo }));
      console.log(`  🕰️ 직전 미국 장(${t.priorUsSession}) ${contextData.priorUsMoves.map((m) => `${m.nameKo} ${m.changePercent.toFixed(2)}%`).join(", ") || "수집 실패"}`);
    } catch (e) {
      console.log(`  ⚠️ 직전 미국 장 등락 수집 실패: ${(e as Error).message}`);
    }
    console.log();
  }

  // Step 2: 수집 결과 검증
  console.log("━━━ Step 2: 수집 결과 검증 ━━━");
  // 선택 지표(^SOX)는 분자·분모에서 뺀다 — 하나 실패로 리포트가 멈추지 않게(spec 2026-11-13).
  const { total: totalItems, failed: failedItems } = collectionFailureCounts(marketData);

  console.log(`📋 총 ${totalItems}개 항목 수집, ${failedItems}개 실패(선택 지표 제외)`);

  if (failedItems > totalItems * 0.5) {
    console.error("❌ 50% 이상 데이터 수집 실패. 리포트 생성을 중단합니다.");
    process.exit(1);
  }

  // 동일 데이터 감지 — 핵심 가격 해시 비교
  const priceHash = [
    ...marketData.koreaStocks.map(s => `${s.symbol}:${s.price}`),
    ...marketData.usStocks.map(s => `${s.symbol}:${s.price}`),
    ...marketData.forex.map(f => `${f.symbol}:${f.rate}`),
  ].join("|");

  // 해시는 여기서 기록하지 않는다 — 리포트 HTML·인덱스 저장이 끝난 뒤(Step 5~6)에만
  // 기록해야 생성 실패 후 재시도가 "동일 데이터"로 오판되지 않는다.
  const lastHash = readLastDataHash(LAST_DATA_HASH_PATH);
  if (decidePriceHashGuard({ priceHash, lastHash, force: forceRegenerate }) === "skip") {
    console.log("⚠️ 시장 데이터가 이전과 동일합니다 (주말/휴일 가능성). 리포트 생성을 건너뜁니다.");
    console.log("   강제 생성이 필요하면 FORCE_REGENERATE=true 환경변수로 실행하세요.");
    process.exit(0);
  }
  if (forceRegenerate && lastHash === priceHash) {
    console.log("⚠️ 시장 데이터가 이전과 동일하지만 FORCE_REGENERATE=true로 생성을 계속합니다.");
  }
  console.log();

  // Step 3: 반복 방지 컨텍스트 구성
  console.log("━━━ Step 3: 내러티브 반복 방지 준비 ━━━");

  const recentLog = getRecentEntries(5);
  console.log(`📝 최근 내러티브 로그: ${recentLog.length}건 로드`);

  const angle = selectAngle(recentLog);
  console.log(`🎯 오늘의 앵글: "${angle.name}" (${angle.id})`);

  const sideways = analyzeSideways(marketData);
  let deepDiveTopic: string | null = null;

  if (sideways.isSideways) {
    deepDiveTopic = selectDeepDiveTopic(recentLog);
    console.log(`📊 횡보 감지! 딥다이브 모드 전환 → "${deepDiveTopic}"`);
  } else {
    console.log(`📈 시장 변동 감지 (평균 |변동률|: ${sideways.avgAbsChange.toFixed(2)}%)`);
  }

  // Phase 1 (2026-05-19): 시장 분위기별 가변 포맷 모드.
  const marketMode = analyzeMarketMode(marketData);
  console.log(`🎨 리포트 모드: ${marketMode.mode} — ${marketMode.reason}`);

  // Layer 0: 근거 충분성 판정 (제목 은유의 토대)
  const recentHeadlines = recentLog.map((e) => e.headline).filter(Boolean);
  const evidence = analyzeEvidenceConfidence(contextData, recentHeadlines);
  console.log(`🧭 근거 tier: ${evidence.tier} — ${evidence.reason}`);
  console.log();

  // Step 4: Claude API로 리포트 생성
  console.log("━━━ Step 4: 리포트 HTML 생성 ━━━");
  const ctx: AntiRepetitionContext = {
    angle,
    recentLog,
    sideways,
    deepDiveTopic,
    marketMode,
    calendarInfo,
    evidence,
  };
  const { html, content: reportContent } = await generateReport(marketData, ctx, contextData);
  console.log();

  // Step 5~6: 파일 저장 → 링크 프리뷰 PNG(Telegram sendPhoto + OG card용) → 인덱스 → 가격 해시
  // PNG는 1회 재시도 후에도 실패하면 throw → exit 1 (ETF 파이프라인과 같은 정책).
  // 인덱스·해시를 쓰기 전에 실패하므로 미완성 결과가 "생성 완료"로 고착되지 않는다.
  console.log("━━━ Step 5~6: 파일 저장 · 프리뷰 PNG · 인덱스 업데이트 ━━━");
  const reportDate = marketData.date;
  const { headline, subline } = extractHeadlineFromHtml(html);
  console.log(`📰 헤드라인: "${headline}"`);

  // 카드 한 줄·코스피 일봉은 클로저가 쥔다 — 번들의 RenderPreview 시그니처는 그대로 (date, headline, subline).
  const cardLine = reportContent.cardLine.text;
  const kospiSessions = contextData?.kospiSessions ?? [];
  const { filePath } = await saveMarketReportBundle(
    {
      date: reportDate, html, headline, subline, priceHash, generatedAt: toKSTString(new Date()),
      description: summarySentence(reportContent.summary),
      cardLine,
    },
    { reportsDir: REPORTS_DIR, indexPath: INDEX_PATH, hashPath: LAST_DATA_HASH_PATH },
    { renderPreview: (d, h) => saveMarketPreviewImage(d, { headline: h, line: cardLine, sessions: kospiSessions }) },
  );
  console.log();

  // Step 7: 내러티브 로그 저장 (JSON에서 직접 추출 — 2차 API 호출 불필요)
  console.log("━━━ Step 7: 내러티브 로그 저장 ━━━");
  {
    // Claude JSON 출력에서 직접 내러티브 요소 추출
    const soWhatTopics = reportContent.soWhat.map((s) => s.title);
    const watchTopics = reportContent.watchPoints.map((w) => w.title);
    const compassTopics = (reportContent.compass ?? []).map((c) => c.title);
    const lookingAhead = reportContent.watchPoints[0]?.title || "";

    const narrativeEntry = {
      date: reportDate,
      narrativeAngle: angle.id,
      headline: reportContent.cover.headline,
      bigStoryTopic: reportContent.cover.subline.substring(0, 50),
      walletTopics: [...soWhatTopics.slice(0, 3), ...compassTopics.slice(0, 2)],
      metaphors: reportContent.cover.imageKeywords ?? [],
      lookingAhead,
    };

    saveNarrativeEntry(narrativeEntry);
    console.log(`📝 내러티브 로그 저장 완료 (JSON 직접 추출): 앵글=${angle.id}, 헤드라인="${narrativeEntry.headline}"`);
  }
  console.log();

  // Step 8: 시장 데이터 스냅샷 저장 (홈 페이지 표시용)
  console.log("━━━ Step 8: 시장 스냅샷 저장 ━━━");
  const snapshot = buildMarketSnapshot(marketData);
  fs.writeFileSync(SNAPSHOT_PATH, JSON.stringify(snapshot, null, 2), "utf-8");
  console.log(`📊 시장 스냅샷 저장 완료 (${snapshot.items.length}개 항목)`);
  console.log();

  console.log("✅ 파이프라인 완료!");
  console.log(`📄 리포트: ${filePath}`);
  console.log(`📅 날짜: ${reportDate} (${marketData.dayOfWeek}요일)`);
  console.log(`🎯 앵글: ${angle.name}`);
  if (sideways.isSideways) {
    console.log(`📊 모드: 딥다이브`);
  }
}

main().catch((err) => {
  console.error("❌ 파이프라인 실패:", err);
  process.exit(1);
});
