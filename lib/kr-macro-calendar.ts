// lib/kr-macro-calendar.ts
//
// 한국 매크로 이벤트 캘린더 reader.
// (Phase F1 — 2026-05-24 설계)
//
// 데이터는 별도 weekly cron(scripts/refresh-kr-macro.ts)이 Anthropic
// web_search 로 갱신해 data/kr-macro-calendar.json 에 캐시한다.
// 본 모듈은 그 캐시를 안전하게 읽어 일일 Market 파이프라인에 제공한다.
//
// **graceful fallback 원칙**: 캐시 파일이 없거나 형식이 깨져 있어도
// 절대 throw 하지 않고 빈 배열을 반환. 결과적으로 프롬프트 블록이
// 빈 문자열이 되어 기존 동작과 100% 동일하게 작동.

import * as fs from "fs";
import * as path from "path";
import { koreanWeekday } from "./market-calendar";
import { BOK_MPB_MEETINGS } from "./policy-rate";
import { calendarDaysBetween } from "./economic-calendar";

export type KrMacroCategory =
  | "bok_mpb"       // 한국은행 금통위
  | "cpi"           // 소비자물가지수
  | "employment"    // 고용지표
  | "gdp"           // 국내총생산
  | "trade"         // 수출입·무역수지
  | "industrial"    // 산업생산
  | "bok_outlook"   // 한국은행 경제전망
  | "futures_expiry" // 선물·옵션 만기
  | "other";

export interface KrMacroEvent {
  date: string;            // YYYY-MM-DD (KST)
  category: KrMacroCategory;
  name: string;            // "한국은행 금융통화위원회"
  importance: 1 | 2 | 3 | 4 | 5;
  description?: string;    // 짧은 컨텍스트
  source?: string;         // 출처 URL 또는 라벨 (운영자 검증용)
  // C03 (2026-10-16): 공식 기관 일정에서 날짜를 확인했으면 true, 관례·패턴 추정이면 false.
  confirmed?: boolean;
  time?: string;           // 발표 시각 "HH:MM" (KST, 확인된 경우만)
}

/**
 * 추정 일정 판정. confirmed 필드가 없던 옛 캐시는 description 의 추정 표기로 판단한다.
 * (10/15 고용동향: 설명엔 '입력예정일 10-16 · 추정'인데 date 10-15 로 들어가 '오늘'로 승격됐다.)
 */
export function isEstimatedKrMacroEvent(e: KrMacroEvent): boolean {
  if (e.confirmed === true) return false;
  if (e.confirmed === false) return true;
  return /추정|잠정|관례|예상일|전후/.test(e.description ?? "");
}

// 국가데이터처 「2026년 물가, 고용, 산업활동동향 보도계획」(https://sri.kostat.go.kr/ansk/file/schedule_2026.pdf).
// 웹 검색은 이 세 지표의 날짜를 틀리게 가져온 적이 있다(10월 CPI: 공식 11/3인데 캐시 11/2, confirmed:true).
// 표가 덮는 연도에서는 이 표가 유일한 출처다. 새해 보도계획이 나오면 행을 추가할 것.
const KOSTAT_SOURCE = "mods.go.kr (국가데이터처 공식 보도계획)";
const KOSTAT_PLAN: Array<[date: string, category: "cpi" | "employment" | "industrial", refMonth: string]> = [
  ["2026-01-14", "employment", "2025년 12월 및 연간"],
  ["2026-01-30", "industrial", "2025년 12월 및 연간"],
  ["2026-02-03", "cpi", "2026년 1월"],
  ["2026-02-11", "employment", "2026년 1월"],
  ["2026-03-04", "industrial", "2026년 1월"],
  ["2026-03-06", "cpi", "2026년 2월"],
  ["2026-03-18", "employment", "2026년 2월"],
  ["2026-03-31", "industrial", "2026년 2월"],
  ["2026-04-02", "cpi", "2026년 3월"],
  ["2026-04-15", "employment", "2026년 3월"],
  ["2026-04-30", "industrial", "2026년 3월"],
  ["2026-05-06", "cpi", "2026년 4월"],
  ["2026-05-13", "employment", "2026년 4월"],
  ["2026-05-29", "industrial", "2026년 4월"],
  ["2026-06-02", "cpi", "2026년 5월"],
  ["2026-06-11", "employment", "2026년 5월"],
  ["2026-06-30", "industrial", "2026년 5월"],
  ["2026-07-02", "cpi", "2026년 6월"],
  ["2026-07-15", "employment", "2026년 6월"],
  ["2026-07-31", "industrial", "2026년 6월"],
  ["2026-08-04", "cpi", "2026년 7월"],
  ["2026-08-12", "employment", "2026년 7월"],
  ["2026-08-31", "industrial", "2026년 7월"],
  ["2026-09-02", "cpi", "2026년 8월"],
  ["2026-09-09", "employment", "2026년 8월"],
  ["2026-09-30", "industrial", "2026년 8월"],
  ["2026-10-02", "cpi", "2026년 9월"],
  ["2026-10-16", "employment", "2026년 9월"],
  ["2026-10-30", "industrial", "2026년 9월"],
  ["2026-11-03", "cpi", "2026년 10월"],
  ["2026-11-11", "employment", "2026년 10월"],
  ["2026-11-30", "industrial", "2026년 10월"],
  ["2026-12-02", "cpi", "2026년 11월"],
  ["2026-12-16", "employment", "2026년 11월"],
  ["2026-12-30", "industrial", "2026년 11월"],
  ["2026-12-31", "cpi", "2026년 12월 및 연간"],
];
const KOSTAT_TITLE = { cpi: "소비자물가동향", employment: "고용동향", industrial: "산업활동동향" } as const;
const KOSTAT_IMPORTANCE = { cpi: 5, employment: 4, industrial: 3 } as const;
const KOSTAT_YEARS = new Set(KOSTAT_PLAN.map(([d]) => d.slice(0, 4)));
const KOSTAT_REF_MONTHS = new Set(KOSTAT_PLAN.map(([, category, refMonth]) => `${category}:${refMonth.match(/^\d{4}년 \d{1,2}월/)![0]}`));
// 같은 캐시에 미국 CPI·고용보고서도 들어온다(category가 cpi·employment일 수 있음) — 카테고리가 아니라 이름으로 시리즈를 가린다.
const FOREIGN_RE = /미국|美|\bUS\b|중국|일본|유로|ECB|BLS/i;

function kostatSeries(name: string): "cpi" | "employment" | "industrial" | null {
  if (FOREIGN_RE.test(name)) return null;
  if (/소비자물가|CPI/i.test(name)) return "cpi";
  if (/고용동향/.test(name)) return "employment";
  if (/산업활동|산업생산/.test(name)) return "industrial";
  return null;
}

/** 공식표가 이 검색 결과를 덮는가 — 이름의 대상 월이 표에 있거나, 대상 월이 없으면 발표 연도가 표에 있을 때. */
function coveredByKostatPlan(e: KrMacroEvent): boolean {
  const series = kostatSeries(e.name);
  if (!series) return false;
  const ref = e.name.match(/(\d{4})년\s*(\d{1,2})월/);
  if (ref) return KOSTAT_REF_MONTHS.has(`${series}:${ref[1]}년 ${Number(ref[2])}월`);
  return KOSTAT_YEARS.has(e.date.slice(0, 4));
}

/**
 * 웹 검색 결과에서 국가데이터처 3대 지표(CPI·고용·산업활동)를 공식 보도계획으로 교체한다.
 * 공식표가 덮는 검색 결과는 버리고 [start, end] 안의 공식 일정을 넣는다.
 * 덮지 않는 대상 월(새해 계획 미등록)은 검색 결과를 그대로 둔다.
 */
export function applyKostatOfficialPlan(events: KrMacroEvent[], start: string, end: string): KrMacroEvent[] {
  const kept = events.filter((e) => !coveredByKostatPlan(e));
  const official: KrMacroEvent[] = KOSTAT_PLAN
    .filter(([date]) => date >= start && date <= end)
    .map(([date, category, refMonth]) => ({
      date,
      category,
      name: `${KOSTAT_TITLE[category]} 발표 — ${refMonth}`,
      importance: KOSTAT_IMPORTANCE[category],
      description: "국가데이터처 공식 보도계획에 명시된 공표일.",
      source: KOSTAT_SOURCE,
      confirmed: true,
      time: "08:00",
    }));
  return [...kept, ...official].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * 한은 금통위(통화정책방향 결정회의)를 공식 일정표(lib/policy-rate.ts BOK_MPB_MEETINGS)로 교체한다.
 * 웹 검색 캐시는 시각을 회의 시작(09:00)으로 가져온 적이 있다(11-22 갱신 → 11-25·26 마켓 "09:00 결정 발표").
 * 결정 발표는 10:00 전후다. 일정표가 덮지 않는 날짜(coverageStart 이전·미등록 연도)는 검색 결과를 그대로 둔다.
 */
const BOK_YEARS = new Set(BOK_MPB_MEETINGS.dates.map((d) => d.slice(0, 4)));
function coveredByBokTable(e: KrMacroEvent): boolean {
  const isMpb = e.category === "bok_mpb" || (/금융통화위원회|금통위|통화정책방향/.test(e.name) && !FOREIGN_RE.test(e.name));
  return isMpb && e.date >= BOK_MPB_MEETINGS.coverageStart && BOK_YEARS.has(e.date.slice(0, 4));
}

export function applyBokOfficialSchedule(events: KrMacroEvent[], start: string, end: string): KrMacroEvent[] {
  const kept = events.filter((e) => !coveredByBokTable(e));
  const official: KrMacroEvent[] = BOK_MPB_MEETINGS.dates
    .filter((d) => d >= start && d <= end)
    .map((date) => ({
      date,
      category: "bok_mpb" as const,
      name: "한국은행 금융통화위원회 통화정책방향 결정(기준금리 발표)",
      importance: 5 as const,
      description: "회의는 09:00 시작, 기준금리 결정은 10:00 전후 발표 — 09:00을 결정 발표 시각으로 쓰지 말 것.",
      source: BOK_MPB_MEETINGS.source,
      confirmed: true,
      time: "10:00",
    }));
  return [...kept, ...official].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * 한국은행이 06:00에 공표하는 월간 통계의 발표 시각을 채운다(날짜는 검색 결과 그대로, 시각만 덮는다).
 * 웹 검색 캐시는 이 통계들의 시각을 빠뜨린다 — 12-15 마켓이 06:00에 이미 나온 11월 수출입물가를
 * 06:41 생성분에서 "오늘 발표합니다"로 실었다.
 * 근거: 한국은행 「월간통계 공표일정」(bok.or.kr 통계공표일정)의 공표 시각 6:00,
 *       수출입물가 보도자료 머리말 "통신/방송/인터넷 매체는 12월 15일 06:00 이후부터 취급 가능"(공보 2026-12-06호).
 * 다른 한은 통계(국제수지·GDP·통화 등)는 시각이 달라 넣지 않는다 — 공표일정에서 확인한 계열만 추가할 것.
 */
const BOK_0600_SERIES = /수출입물가|수입물가|수출물가|생산자물가|소비자동향조사|소비자심리지수|기업경기조사|기업경기실사|경제심리지수/;
// 이름만으로는 한은 본부 통계인지 모른다(Codex 지적): 영국 PPI(16:00), 한은 지역본부 기업경기조사(12:00),
// 한국경제인협회 BSI도 같은 낱말을 쓴다. 그래서
//   - 한국은행 출처가 이름·설명·출처에 적혀 있고
//   - 다른 나라·지역본부·다른 기관 통계가 아니며
//   - 캐시에 시각이 없을 때만 채운다(검색이 가져온 시각은 덮지 않는다).
const BOK_ORIGIN_RE = /한국은행|한은|bok\.or\.kr/i;
const NOT_BOK_HQ_STATS_RE = /영국|독일|프랑스|유럽|대만|호주|캐나다|인도|미시간|컨퍼런스보드|Conference Board|Michigan|지역|본부|한국경제인협회|한경협|전경련|상공회의소|대한상의|중소기업/i;
export function applyBokStatsReleaseTime(events: KrMacroEvent[]): KrMacroEvent[] {
  return events.map((e) => {
    if (e.time || !BOK_0600_SERIES.test(e.name)) return e;
    if (FOREIGN_RE.test(e.name) || NOT_BOK_HQ_STATS_RE.test(e.name)) return e;
    if (!BOK_ORIGIN_RE.test(`${e.name} ${e.description ?? ""} ${e.source ?? ""}`)) return e;
    return { ...e, time: "06:00" };
  });
}

/**
 * 같은 지표·같은 대상 월이 서로 다른 날짜에 두 번 들어 있으면 둘 다 추정으로 내린다(2026-12-24).
 * 12-20 갱신 캐시에 '2026년 12월 소비자동향조사'가 12-21과 12-24 둘 다 confirmed:true로 들어와,
 * 12-21 리포트가 사흘 뒤 발표될 지표를 "오늘 발표합니다"로 실었다(한은 공표일정은 12-24 06:00).
 * 어느 쪽이 맞는지 코드는 모른다 — 틀린 날을 '오늘'로 올리느니 둘 다 [발표일 추정]으로 낮춘다.
 * 대상 월("YYYY년 M월")이 이름에 있는 일정만 본다. 공식 일정표가 덮은 일정(국가데이터처·금통위)은 이미 하나뿐이다.
 */
export function krSeriesKey(name: string): string | null {
  const ref = name.match(/(\d{4})년\s*(\d{1,2})월/);
  if (!ref) return null;
  const body = name
    .replace(/\([^)]*\)/g, "")
    .replace(/\d{4}년\s*\d{1,2}월(\s*및\s*연간)?/g, "")
    .replace(/한국은행|한은|통계청|국가데이터처|관세청|결과|발표|공표|잠정치|현황|[—\-·:\s]/g, "");
  return body ? `${ref[1]}-${String(Number(ref[2])).padStart(2, "0")}:${body}` : null;
}

export function demoteConflictingDuplicates(events: KrMacroEvent[], log: (msg: string) => void = () => {}): KrMacroEvent[] {
  const datesByKey = new Map<string, Set<string>>();
  for (const e of events) {
    const key = krSeriesKey(e.name);
    if (!key) continue;
    if (!datesByKey.has(key)) datesByKey.set(key, new Set());
    datesByKey.get(key)!.add(e.date);
  }
  return events.map((e) => {
    const key = krSeriesKey(e.name);
    const dates = key ? [...(datesByKey.get(key) ?? [])].sort() : [];
    if (dates.length < 2) return e;
    const list = dates.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`).join("·");
    if (e.date === dates[0]) log(`  ⚠️ 한국 일정 캐시: '${e.name}'이 두 날짜(${list})로 들어 있음 — 둘 다 추정으로 낮춤`);
    return { ...e, confirmed: false, description: `같은 지표가 일정 캐시에 두 날짜(${list})로 들어 있어 발표일 미확정.${e.description ? ` ${e.description}` : ""}` };
  });
}

/** 공식 일정표(국가데이터처 3대 지표·한은 금통위)와 한은 06:00 통계 시각을 검색 결과에 덮어쓰고, 날짜가 엇갈린 중복 일정을 추정으로 내린다. */
export function applyOfficialSchedules(events: KrMacroEvent[], start: string, end: string, log?: (msg: string) => void): KrMacroEvent[] {
  return demoteConflictingDuplicates(applyBokStatsReleaseTime(applyBokOfficialSchedule(applyKostatOfficialPlan(events, start, end), start, end)), log);
}

/**
 * 생성 시각(now)보다 먼저 나온 확정 발표인가 — 시각이 있는 확정 일정만 판정한다.
 * 시각이 없으면 모른다(false). 추정 일정은 날짜부터 확실하지 않아 판정하지 않는다.
 */
export function isReleasedBefore(e: KrMacroEvent, now: Date): boolean {
  if (!e.time || !/^\d{2}:\d{2}$/.test(e.time) || isEstimatedKrMacroEvent(e)) return false;
  const ts = Date.parse(`${e.date}T${e.time}:00+09:00`);
  return Number.isFinite(ts) && ts <= now.getTime();
}

export interface KrMacroCalendarCache {
  generatedAt: string;     // ISO 8601, refresh 시각
  weekRangeStart: string;  // YYYY-MM-DD
  weekRangeEnd: string;    // YYYY-MM-DD
  events: KrMacroEvent[];
}

const CACHE_PATH = path.join(process.cwd(), "data", "kr-macro-calendar.json");

/**
 * 캐시 파일을 안전하게 읽음. 파일 없음/parse 실패 시 null 반환.
 */
export function loadKrMacroCache(): KrMacroCalendarCache | null {
  try {
    if (!fs.existsSync(CACHE_PATH)) return null;
    const raw = fs.readFileSync(CACHE_PATH, "utf-8");
    const parsed = JSON.parse(raw) as KrMacroCalendarCache;
    // 최소 schema 검증
    if (!parsed || typeof parsed !== "object") return null;
    if (!Array.isArray(parsed.events)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 오늘 기준 ±daysAhead 일 윈도우 안의 이벤트를 반환.
 * (오늘 포함, 과거 1일은 포함하여 어제 발표된 지표도 포함 가능)
 */
export function getUpcomingKrMacroEvents(
  today: string,
  daysAhead = 7,
): KrMacroEvent[] {
  const cache = loadKrMacroCache();
  if (!cache) return [];

  const todayTs = Date.parse(today + "T00:00:00+09:00");
  const yesterdayTs = todayTs - 24 * 3600 * 1000;
  const futureTs = todayTs + daysAhead * 24 * 3600 * 1000;
  const iso = (ts: number) => new Date(ts + 9 * 3600 * 1000).toISOString().slice(0, 10);
  // 읽을 때도 공식 일정표를 덮는다 — 주간 갱신 전에 들어온 캐시 오류(금통위 09:00 등)가 그대로 나가지 않게.
  const events = applyOfficialSchedules(
    cache.events.filter((e) => e && typeof e === "object" && typeof e.date === "string" && typeof e.name === "string"),
    iso(yesterdayTs),
    iso(futureTs),
  );

  return events
    .filter((e) => {
      try {
        // event 형식 검증
        if (!e || typeof e !== "object") return false;
        if (typeof e.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) return false;
        if (typeof e.name !== "string" || !e.name.trim()) return false;
        const ts = Date.parse(e.date + "T00:00:00+09:00");
        if (!Number.isFinite(ts)) return false;
        return ts >= yesterdayTs && ts <= futureTs;
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * 프롬프트용 한 줄 포맷.
 * 예: "5/30(금) ★★★★★ 한국은행 금융통화위원회"
 */
export function formatKrMacroEventLine(e: KrMacroEvent, todayDate?: string, now?: Date): string {
  const stars = "★".repeat(e.importance) + "☆".repeat(5 - e.importance);
  const md = e.date.slice(5).replace("-", "/"); // 05-30 → 05/30
  const dow = koreanWeekday(e.date);
  const estimated = isEstimatedKrMacroEvent(e);
  // 추정 일정에는 '(오늘)'을 붙이지 않는다 — 확정 당일 변수로 승격되는 것을 막는다.
  // 2026-12-02: 어제·내일·모레도 코드가 붙인다(12-01 마켓이 전날 발표된 산업활동동향을 "오늘 오전 8시 발표", 12/2 CPI를 "모레"로 썼다).
  const days = todayDate ? calendarDaysBetween(todayDate, e.date) : null;
  // 2026-12-15: 오늘 일정이라도 생성 시각(now) 전에 나왔으면 예정이 아니다(06:00 수출입물가를 06:41에 "오늘 발표합니다").
  // now는 운영 호출부만 넘긴다 — 없으면 시각을 비교하지 않는다.
  const releasedToday = days === 0 && !!now && isReleasedBefore(e, now);
  const todayMarker =
    days === null ? ""
    // 추정 일정은 날짜부터 확실하지 않다 — 지난 날짜여도 '이미 발표됨'을 붙이지 않는다(Codex 지적: 12-22에 12/21 중복 일정이 '이미 발표됨'으로 나갔다).
    : estimated ? ""
    : days < 0 ? " (어제 — 이미 발표됨)"
    : releasedToday ? ` (오늘 ${e.time} — 이미 발표됨)`
    : days === 0 ? " (오늘)" : days === 1 ? " (내일)" : days === 2 ? " (모레)" : "";
  const status = estimated ? " [발표일 추정 — 확정 아님]" : releasedToday ? "" : e.time ? ` ${e.time} KST` : "";
  const desc = e.description ? ` — ${e.description}` : "";
  return `${md}(${dow}) ${stars} ${e.name}${todayMarker}${status}${desc}`;
}

/**
 * 캐시의 신선도를 사람이 읽기 좋게.
 */
export function describeCacheFreshness(cache: KrMacroCalendarCache | null): string {
  if (!cache) return "캐시 없음";
  try {
    const ts = Date.parse(cache.generatedAt);
    if (!Number.isFinite(ts)) return "생성 시각 불명";
    const hoursAgo = Math.round((Date.now() - ts) / 3_600_000);
    return `${hoursAgo}시간 전 갱신 (${cache.events.length}개 이벤트)`;
  } catch {
    return "캐시 정보 불명";
  }
}
