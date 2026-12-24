/**
 * 경제 캘린더 수집기
 * Primary: FRED releases API (안정적, API키 재사용)
 * 중요 지표 발표 일정 수집
 */

import { fetchWithTimeout } from "./fetch-utils";
import type { EconomicEvent } from "./types";
import { etToKst, describeKrSession } from "./release-time";
import { getMarketCalendarInfo, getNextTradingDay, getPrevTradingDay, isYearCovered, koreanWeekday } from "./market-calendar";

// 2026-10-16: 예전 구현은 전체 릴리스 일정(releases/dates)을 한 번에 받았는데, GitHub 러너에서 30초에도
// 응답이 없어 매일 타임아웃으로 비었다(응답 필드도 release_dates가 아닌 releases를 읽었다). 또 ID 표의 절반이
// 다른 지표였다(21=H.6 통화량, 19=H.3, 18=H.15 일간 금리, 83=없음). 운영 러너에서 ID·이름·다음 발표일을
// 확인한 주요 지표만 릴리스별(release/dates)로 병렬 조회한다. 진단: scripts/dev/fred-calendar-probe.ts
export interface ImportantRelease {
  id: number;
  name: string;
  importance: number;
  timeEt: string; // 공식 발표 시각(미국 동부 현지)
  /**
   * FRED가 이 릴리스 일정에 다른 릴리스의 발표일을 섞어 줄 때, 그 다른 릴리스 ID.
   * 그 릴리스의 발표일은 이 릴리스 일정에서 뺀다. 그 릴리스 조회가 실패하면 가릴 수 없으므로 이 릴리스 일정을 통째로 뺀다.
   */
  excludeDatesOf?: number;
}

export const IMPORTANT_RELEASES: ImportantRelease[] = [
  { id: 10, name: "Consumer Price Index", importance: 5, timeEt: "08:30" },
  { id: 50, name: "Employment Situation", importance: 5, timeEt: "08:30" },
  { id: 46, name: "Producer Price Index", importance: 4, timeEt: "08:30" },
  { id: 53, name: "Gross Domestic Product", importance: 4, timeEt: "08:30" },
  // 2026-12-24: PCE 물가(개인소득·지출)가 빠져 있었다 — 12/23 GDP와 같은 시각에 나온 11월 PCE가 일정에도 결과에도 없었다.
  { id: 54, name: "PCE Price Index (Personal Income and Outlays)", importance: 4, timeEt: "08:30" },
  { id: 9, name: "Retail Sales", importance: 3, timeEt: "08:30" },
  { id: 13, name: "Industrial Production (G.17)", importance: 3, timeEt: "09:15" },
  // 2026-12-24: FRED 릴리스 27(New Residential Construction) 일정에는 신규주택판매(릴리스 97, 10:00 ET) 발표일이 섞여 있다
  // (2026년 10/27·11/25·12/23 — fred.stlouisfed.org/releases/calendar?rid=27 과 rid=97, Census 일정표로 확인).
  // 12/17에 이미 나온 11월 주택착공을 12-21~23 리포트가 "12/23 22:30 발표"로 실었다.
  { id: 27, name: "Housing Starts", importance: 3, timeEt: "08:30", excludeDatesOf: 97 },
];

/**
 * 한 달에 한 번 나오는 릴리스다 — FRED 일정에 같은 달 날짜가 둘 이상이면 뒤의 것은 정기 발표가 아니다
 * (릴리스 13 G.17: 2026-11-17 정기 발표 뒤 11-24가 한 번 더 실려 있으나 연준 공식 일정표에는 없다).
 * 같은 달에서는 가장 이른 날짜만 남긴다. 버린 날짜는 로그로 남긴다.
 */
export function keepFirstDatePerMonth(dates: string[]): { kept: string[]; dropped: string[] } {
  const kept: string[] = [];
  const dropped: string[] = [];
  const seen = new Set<string>();
  for (const d of [...new Set(dates)].sort()) {
    const month = d.slice(0, 7);
    if (seen.has(month)) dropped.push(d);
    else {
      seen.add(month);
      kept.push(d);
    }
  }
  return { kept, dropped };
}

/**
 * 릴리스별 FRED 발표일을 정리한다: 섞여 들어온 다른 릴리스의 날짜를 빼고, 같은 달 두 번째 날짜를 버린다.
 * datesById에는 조회에 성공한 릴리스만 들어 있다(실패한 릴리스는 키가 없다).
 */
export function cleanReleaseDates(
  releases: ImportantRelease[],
  datesById: Map<number, string[]>,
  log: (msg: string) => void = () => {},
): Array<{ release: ImportantRelease; dates: string[] }> {
  const out: Array<{ release: ImportantRelease; dates: string[] }> = [];
  for (const release of releases) {
    let dates = datesById.get(release.id);
    if (!dates) continue;
    if (release.excludeDatesOf !== undefined) {
      const other = datesById.get(release.excludeDatesOf);
      if (!other) {
        log(`  ⚠️ 경제 캘린더: ${release.name} — 섞인 날짜를 가릴 릴리스 ${release.excludeDatesOf} 조회 실패, 이 지표 일정을 싣지 않음`);
        continue;
      }
      const mixed = new Set(other);
      const removed = dates.filter((d) => mixed.has(d));
      if (removed.length > 0) log(`  ℹ️ 경제 캘린더: ${release.name} — 릴리스 ${release.excludeDatesOf}의 발표일 제외: ${removed.join(", ")}`);
      dates = dates.filter((d) => !mixed.has(d));
    }
    const { kept, dropped } = keepFirstDatePerMonth(dates);
    if (dropped.length > 0) log(`  ⚠️ 경제 캘린더: ${release.name} — 같은 달 두 번째 날짜 제외(정기 발표 아님): ${dropped.join(", ")}`);
    out.push({ release, dates: kept });
  }
  return out;
}

interface FredReleaseDatesResponse {
  release_dates?: Array<{ release_id?: number; date: string }>;
}

/**
 * 릴리스별 발표일 → 기간 안의 일정(한국시간 환산).
 * 기간은 한국시간 발표일 기준 [fromKstDate, toKstDate]. now를 주면 그 시각까지 나온 발표에 released를 붙인다.
 */
export function buildReleaseEvents(
  results: Array<{ release: ImportantRelease; dates: string[] }>,
  fromKstDate: string,
  toKstDate: string,
  now?: Date,
): EconomicEvent[] {
  const events: EconomicEvent[] = [];
  for (const { release, dates } of results) {
    for (const date of dates) {
      const kst = etToKst(date, release.timeEt);
      if (kst.date < fromKstDate || kst.date > toKstDate) continue;
      const released = !!now && Date.parse(`${kst.date}T${kst.time}:00+09:00`) <= now.getTime();
      events.push({ date, country: "US", event: release.name, importance: release.importance, time: kst.time, kstDate: kst.date, ...(released ? { released: true } : {}) });
    }
  }
  return events.sort((a, b) => (a.kstDate ?? a.date).localeCompare(b.kstDate ?? b.date) || b.importance - a.importance).slice(0, 12);
}

function monthDay(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

function monthDayWeekday(date: string): string {
  return `${monthDay(date)}(${koreanWeekday(date)})`;
}

export function calendarDaysBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000);
}

function isKrTradingDay(date: string): boolean {
  const info = getMarketCalendarInfo(date);
  return !info.isKrClosedOnly && !info.isDualClosed;
}

/** 리포트 날짜 기준 그날의 이름 — 오늘 / 내일(M/D 요일) / 모레(M/D 요일) / M/D(요일). */
export function relativeDayLabel(date: string, reportDate: string): string {
  const days = calendarDaysBetween(reportDate, date);
  if (days === 0) return "오늘";
  if (days === 1) return `내일(${monthDay(date)} ${koreanWeekday(date)})`;
  if (days === 2) return `모레(${monthDay(date)} ${koreanWeekday(date)})`;
  return monthDayWeekday(date);
}

/**
 * 2026-10-28: 발표 시점과 국내 반영일을 리포트 날짜 기준으로 계산한다 — 프롬프트가 '오늘 밤 → 다음 거래일' 고정 문구를 주던 때
 * 10/29(목) 21:30 미 GDP를 '오늘 밤 발표'·'목요일 국내 시장'으로 썼다. 반영일은 한국 휴장을 건너뛴 실제 거래일이다.
 *  - 한국 개장 전(09:00 전): 그날이 한국 거래일이면 그날, 아니면 다음 거래일에 반영
 *  - 한국 장중: 그날 장중(휴장이면 다음 거래일)
 *  - 장 마감 후: 다음 한국 거래일
 * 반영일이 휴장 일정이 등록되지 않은 해로 넘어가면 날짜를 지어내지 않고 "다음 거래일"로 쓴다(연말 → 신정).
 */
export function describeEventTiming(kstDate: string, timeKst: string, reportDate: string, released = false): string {
  const [hh, mm] = timeKst.split(":").map(Number);
  const minutes = hh * 60 + mm;
  const day = relativeDayLabel(kstDate, reportDate);
  const reflect = (date: string) =>
    !isYearCovered(Number(date.slice(0, 4)), "kr") ? "다음 거래일" : date === reportDate ? "오늘" : monthDayWeekday(date);
  // 2026-12-24: 이 리포트를 쓰는 시각에 이미 나온 발표 — 12-24 리포트는 전날 밤 22:30에 나온 GDP·PCE를 입력에서 아예 잃었고,
  // 12-10 리포트는 04:00에 끝난 FOMC를 "오늘 밤 대기"로 썼다. 예정 표현을 쓰지 못하게 줄 자체에 적는다.
  if (released) {
    const part = minutes < 9 * 60 ? "새벽" : minutes <= 15 * 60 + 30 ? "낮" : "밤";
    const on =
      minutes < 9 * 60 ? (isKrTradingDay(kstDate) ? kstDate : getNextTradingDay(kstDate, "kr"))
      : minutes <= 15 * 60 + 30 && isKrTradingDay(kstDate) ? kstDate
      : getNextTradingDay(kstDate, "kr");
    const onLabel = on < reportDate ? `${monthDayWeekday(on)} 장에 이미 반영` : `국내 반영은 ${reflect(on)}`;
    const when = calendarDaysBetween(reportDate, kstDate) === -1 ? `어제(${monthDay(kstDate)} ${koreanWeekday(kstDate)})` : day;
    return `${when} ${part} 이미 발표됨(예정 아님) → ${onLabel}`;
  }
  if (minutes < 9 * 60) {
    const on = isKrTradingDay(kstDate) ? kstDate : getNextTradingDay(kstDate, "kr");
    return `${day} 새벽 발표(한국 개장 전) → 국내 반영은 ${reflect(on)}`;
  }
  if (minutes <= 15 * 60 + 30) {
    return isKrTradingDay(kstDate)
      ? `${day} 한국 장중 발표`
      : `${day} 발표(한국 휴장) → 국내 반영은 ${reflect(getNextTradingDay(kstDate, "kr"))}`;
  }
  return `${day} 밤 발표(한국 장 마감 후) → 국내 반영은 ${reflect(getNextTradingDay(kstDate, "kr"))}`;
}

/**
 * 프롬프트용 한 줄 — 한국시간 날짜·시각과 한국 정규장과의 관계.
 * reportDate를 주면 리포트 날짜 기준 발표 시점·국내 반영일(describeEventTiming)을, 안 주면 예전 표기(describeKrSession)를 붙인다.
 */
export function formatEconomicEventLine(e: EconomicEvent, reportDate?: string): string {
  if (!e.time) return `[${e.country}] ${e.event} — ${e.date.slice(5).replace("-", "/")} (시각 미상)`;
  const kstDate = e.kstDate ?? e.date;
  const timing = reportDate ? describeEventTiming(kstDate, e.time, reportDate, e.released === true) : describeKrSession(e.time);
  return `[${e.country}] ${e.event} — ${kstDate.slice(5).replace("-", "/")} ${e.time} KST · ${timing}`;
}

type Fetcher = <T>(url: string, options: { timeoutMs: number }) => Promise<T>;

export async function collectEconomicCalendar(fetcher: Fetcher = fetchWithTimeout): Promise<EconomicEvent[]> {
  const apiKey = process.env.FRED_API_KEY;
  if (!apiKey) {
    console.log("  ⏭️ FRED_API_KEY 없음 — 경제 캘린더 건너뜀");
    return [];
  }

  // 한국시간 기준 [직전 한국 거래일, 오늘+7일]. 직전 거래일부터 보는 이유: 지난 리포트 뒤에 나온 발표(전날 밤 미국 지표,
  // 월요일·연휴 뒤에는 그 사이 전부)를 '이미 발표됨'으로 알려 주기 위해서다 — 오늘부터만 보면 간밤 발표가 입력에서 사라진다.
  const now = new Date();
  const todayKst = new Date(now.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  const fromKst = getPrevTradingDay(todayKst, "kr");
  const toKst = addDaysIso(todayKst, 7);
  // FRED 조회는 fromKst가 속한 달의 전달 1일부터 — 같은 달 두 번째 날짜(정기 발표 아님)를 가리려면 그 달의 첫 날짜가 보여야 한다.
  const fetchFrom = addDaysIso(`${fromKst.slice(0, 7)}-01`, -31).slice(0, 7) + "-01";

  const ids = [...new Set(IMPORTANT_RELEASES.flatMap((r) => (r.excludeDatesOf !== undefined ? [r.id, r.excludeDatesOf] : [r.id])))];
  const settled = await Promise.allSettled(
    ids.map(async (id) => {
      const url = `https://api.stlouisfed.org/fred/release/dates?release_id=${id}&api_key=${apiKey}&file_type=json&realtime_start=${fetchFrom}&realtime_end=9999-12-31&include_release_dates_with_no_data=true&sort_order=asc&limit=20`;
      const data = await fetcher<FredReleaseDatesResponse>(url, { timeoutMs: 12000 });
      // 조회 시작일 이전 날짜가 섞여 와도 버린다(realtime 조건의 해석에 기대지 않는다).
      return { id, dates: (data.release_dates ?? []).map((d) => d.date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= fetchFrom) };
    }),
  );
  const datesById = new Map<number, string[]>();
  for (const r of settled) if (r.status === "fulfilled") datesById.set(r.value.id, r.value.dates);
  const failed = IMPORTANT_RELEASES.filter((r) => !datesById.has(r.id)).length;
  if (failed > 0) console.log(`  ⚠️ 경제 캘린더: 릴리스 ${failed}/${IMPORTANT_RELEASES.length}건 조회 실패(나머지로 진행)`);
  const events = buildReleaseEvents(cleanReleaseDates(IMPORTANT_RELEASES, datesById, (m) => console.log(m)), fromKst, toKst, now);
  const released = events.filter((e) => e.released);
  if (released.length > 0) console.log(`  📅 지난 리포트 뒤 이미 나온 발표: ${released.map((e) => `${e.event}(${e.kstDate} ${e.time})`).join(", ")}`);
  return events;
}

function addDaysIso(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

