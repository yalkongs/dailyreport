/**
 * 정책금리(연준 목표범위·한은 기준금리) 수집·요약·프롬프트 블록.
 * 마켓 리포트가 금리 국면을 추론하지 않고 입력에서 읽게 하기 위한 사실 블록.
 * 설계: docs/superpowers/specs/2026-10-05-policy-rate-block-design.md
 */

import { fetchWithTimeout } from "./fetch-utils";
import type { ContextError, PolicyRateChange, PolicyRateSummary, PolicyRates } from "./types";

export interface RatePoint {
  date: string;
  value: number;
}

const EPS = 1e-9;
const STALE_DAYS = 7;
const START_SLACK_DAYS = 30;
const GAP_DAYS = 7;
const PHASE_DAYS = 365;

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}

const dirWord = (delta: number) => (delta > 0 ? "인상" : "인하");

/**
 * 통화정책 결정회의 일정(결정일). 금리 이력에는 '동결'이 찍히지 않으므로, 마지막 변경 뒤 열린 회의를 세어 동결을 안다.
 * (2026-11-26 마켓 리포트: 한은 10/22 동결이 블록에 없어 "세 번째 연속 인상 여부"라고 썼다.)
 * coverageStart 이후로는 빠진 회의가 없어야 한다 — 마지막 변경이 그 이전이면 동결을 세지 않는다.
 * 새해 일정이 나오면 행을 추가할 것.
 */
export interface MeetingTable {
  source: string;
  coverageStart: string;
  dates: string[];
  /** 결정일 → 효력일 간격(일). 연준은 다음 날 효력이라 1 — 효력일 관측이 들어오기 전엔 동결로 세지 않는다. */
  effectiveLagDays: number;
}

export const FOMC_MEETINGS: MeetingTable = {
  // federalreserve.gov/monetarypolicy/fomccalendars.htm — 회의 둘째 날(결정 발표일, 미국 날짜)
  source: "federalreserve.gov FOMC 일정",
  coverageStart: "2026-01-01",
  effectiveLagDays: 1,
  // 2027: 2026-11-12 개정 잠정 일정(monetary20261112a). 10/26~27은 통화정책 전략 논의 전용 회의로 정책 결정을 발표하지 않아
  // 이 표(결정일)에 넣지 않는다 — 넣으면 동결 1회로 잘못 센다. 12월 회의는 11/16~17로 당겨졌고 다음은 2028-01-26.
  dates: [
    "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17", "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09",
    "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09", "2027-07-28", "2027-09-15", "2027-11-17",
  ],
};

export const BOK_MPB_MEETINGS: MeetingTable = {
  // 2026: 8/27(제16차 정기 의사록)·10/22(동결)·11/26 확인. 2027: 한은 2026-10-29 의결 일정(SBS Biz 보도).
  source: "한국은행 통화정책방향 결정회의 일정",
  coverageStart: "2026-08-01",
  effectiveLagDays: 0,
  dates: [
    "2026-08-27", "2026-10-22", "2026-11-26",
    "2027-01-14", "2027-02-25", "2027-04-09", "2027-05-27", "2027-07-15", "2027-08-26", "2027-10-15", "2027-11-25",
  ],
};

/**
 * 마지막 변경(효력일) 뒤 열린 회의 = 동결 결정. 오늘 열리는 회의는 아직 결과가 없으므로 제외하고,
 * 그 회의의 효력일까지 관측이 들어와 있을 때만 센다(연준 결정 다음 날 아침, FRED가 결정일까지만 있으면 변경을 동결로 잘못 센다).
 */
export function holdsSince(lastChangeDate: string, asOf: string, today: string, table: MeetingTable): string[] {
  if (lastChangeDate < table.coverageStart) return [];
  const effective = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + table.effectiveLagDays * 86400000).toISOString().slice(0, 10);
  return table.dates.filter((d) => d > lastChangeDate && effective(d) <= asOf && d < today);
}

/**
 * 두 변경(효력일) 사이에 열린 회의 = 동결 결정. 일정표가 덮지 않는 구간이면 모른다(빈 배열 — 예전처럼 연속으로 본다).
 * (2026-12-01 점검: 한은 8/27 인상 → 10/22 동결 → 11/26 인상을 "3회 연속 인상"으로 줬다.)
 */
export function meetingsBetween(fromChange: string, toChange: string, table: MeetingTable): string[] {
  if (fromChange < table.coverageStart) return [];
  const effective = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + table.effectiveLagDays * 86400000).toISOString().slice(0, 10);
  return table.dates.filter((d) => effective(d) > fromChange && effective(d) < toChange);
}

export function summarizePolicyRate(
  points: RatePoint[],
  opts: { label: string; today: string; windowStart: string; currentText?: string; meetings?: MeetingTable },
): PolicyRateSummary | null {
  const valid = points
    .filter((p) => Number.isFinite(p.value))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (valid.length === 0) return null;

  const last = valid[valid.length - 1];
  if (daysBetween(last.date, opts.today) > STALE_DAYS) return null;
  if (daysBetween(opts.windowStart, valid[0].date) > START_SLACK_DAYS) return null;

  const changes: PolicyRateChange[] = [];
  for (let i = 1; i < valid.length; i++) {
    const prev = valid[i - 1];
    const cur = valid[i];
    if (Math.abs(cur.value - prev.value) <= EPS) continue;
    if (daysBetween(prev.date, cur.date) > GAP_DAYS) return null;
    changes.push({ date: cur.date, delta: Math.round((cur.value - prev.value) * 10000) / 10000 });
  }

  const lastChange = changes.at(-1) ?? null;
  const prevChange = changes.at(-2) ?? null;
  const base: Omit<PolicyRateSummary, "stance" | "stanceDirection"> = {
    label: opts.label,
    currentText: opts.currentText ?? `${last.value.toFixed(2)}%`,
    current: last.value,
    lastChange,
    prevChange,
    asOf: last.date,
  };

  if (!lastChange) {
    return { ...base, stance: "동결 지속(최근 3년 변경 없음)", stanceDirection: "hold", streak: 0 };
  }
  if (daysBetween(lastChange.date, opts.today) > PHASE_DAYS) {
    return {
      ...base,
      stance: `동결 지속(마지막 변경: ${dirWord(lastChange.delta)} ${lastChange.date})`,
      stanceDirection: "hold",
      streak: 0,
    };
  }

  const dir = dirWord(lastChange.delta);
  const direction = lastChange.delta > 0 ? "hike" : "cut";
  let streak = 1;
  for (let j = changes.length - 2; j >= 0; j--) {
    const sameSign = Math.sign(changes[j].delta) === Math.sign(lastChange.delta);
    const close = daysBetween(changes[j].date, changes[j + 1].date) <= PHASE_DAYS;
    // 두 변경 사이에 동결 회의가 있었으면 '연속'이 끊긴다.
    const heldBetween = opts.meetings ? meetingsBetween(changes[j].date, changes[j + 1].date, opts.meetings).length > 0 : false;
    if (sameSign && close && !heldBetween) streak++;
    else break;
  }
  const holdsBeforeLast = prevChange && opts.meetings ? meetingsBetween(prevChange.date, lastChange.date, opts.meetings) : [];
  if (holdsBeforeLast.length > 0) base.holdsBeforeLast = holdsBeforeLast;

  let stance = dir;
  if (streak >= 2) {
    stance = `${dir}(${streak}회 연속)`;
  } else if (prevChange && holdsBeforeLast.length > 0 && Math.sign(prevChange.delta) === Math.sign(lastChange.delta) && daysBetween(prevChange.date, lastChange.date) <= PHASE_DAYS) {
    stance = `${dir}(${prevChange.date} ${dir} 뒤 ${holdsBeforeLast.join("·")} 동결, 이번에 재${dir} — 연속 ${dir} 아님)`;
  } else if (prevChange) {
    if (daysBetween(prevChange.date, lastChange.date) > PHASE_DAYS) {
      stance = `${dir}(장기 동결 후 첫 변경)`;
    } else if (Math.sign(prevChange.delta) !== Math.sign(lastChange.delta)) {
      stance = `${dir}(${dirWord(prevChange.delta)}→${dir} 전환)`;
    }
  }
  // 마지막 변경 뒤 동결 결정이 있었으면 '연속 인상' 중이 아니다. 방향(stanceDirection)은 마지막 변경 쪽으로 둔다 —
  // 인상 뒤 동결 국면에서 '인하 기대'를 전제로 쓰는 오류를 계속 기록하기 위해서다.
  const holds = opts.meetings ? holdsSince(lastChange.date, last.date, opts.today, opts.meetings) : [];
  if (holds.length > 0) {
    const before = streak >= 2 ? `${streak}회 연속 ${dir}` : dir;
    stance = `동결(${before} 뒤 ${holds.length}회 연속 동결, 마지막 결정 ${holds.at(-1)} 동결)`;
    return { ...base, stance, stanceDirection: direction, holds, streak };
  }
  return { ...base, stance, stanceDirection: direction, streak };
}

export type JsonFetcher = (url: string) => Promise<unknown>;

const defaultFetcher: JsonFetcher = (url) => fetchWithTimeout<unknown>(url, { timeoutMs: 10000 });

const ECOS_PAGE = 1000;
const ECOS_MAX_PAGES = 5;

function kstToday(): string {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function minusYears(date: string, years: number): string {
  const t = new Date(date + "T00:00:00Z");
  t.setUTCFullYear(t.getUTCFullYear() - years); // 2028-02-29 → 2025-03-01 (존재하는 날짜로 보정)
  return t.toISOString().slice(0, 10);
}

interface FredResp {
  observations?: { date: string; value: string }[];
}

async function fetchFredSeries(fetcher: JsonFetcher, id: string, key: string, start: string): Promise<RatePoint[]> {
  const url =
    `https://api.stlouisfed.org/fred/series/observations?series_id=${id}&api_key=${key}` +
    `&file_type=json&observation_start=${start}&sort_order=asc`;
  const data = (await fetcher(url)) as FredResp;
  return (data.observations ?? []).map((o) => ({ date: o.date, value: o.value === "." ? NaN : parseFloat(o.value) }));
}

interface EcosResp {
  StatisticSearch?: { list_total_count?: number; row?: { TIME: string; DATA_VALUE: string }[] };
  RESULT?: { CODE?: string; MESSAGE?: string };
}

async function fetchEcosBaseRate(fetcher: JsonFetcher, key: string, start: string, end: string): Promise<RatePoint[]> {
  const from = start.replaceAll("-", "");
  const to = end.replaceAll("-", "");
  const out: RatePoint[] = [];
  for (let page = 0; page < ECOS_MAX_PAGES; page++) {
    const s = page * ECOS_PAGE + 1;
    const e = (page + 1) * ECOS_PAGE;
    const url = `https://ecos.bok.or.kr/api/StatisticSearch/${key}/json/kr/${s}/${e}/722Y001/D/${from}/${to}/0101000`;
    const data = (await fetcher(url)) as EcosResp;
    if (!data.StatisticSearch) {
      throw new Error(`ECOS ${data.RESULT?.CODE ?? "응답 없음"}: ${data.RESULT?.MESSAGE ?? ""}`.trim());
    }
    const rows = data.StatisticSearch.row ?? [];
    for (const r of rows) {
      const t = r.TIME;
      out.push({ date: `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`, value: parseFloat(r.DATA_VALUE) });
    }
    const total = data.StatisticSearch.list_total_count ?? rows.length;
    if (out.length >= total || rows.length === 0) break;
  }
  return out;
}

export async function collectPolicyRates(
  opts: { today?: string; fetcher?: JsonFetcher; fredKey?: string; ecosKey?: string } = {},
): Promise<{ rates: PolicyRates; errors: ContextError[] }> {
  const today = opts.today ?? kstToday();
  const fetcher = opts.fetcher ?? defaultFetcher;
  const fredKey = opts.fredKey ?? process.env.FRED_API_KEY ?? "";
  const ecosKey = opts.ecosKey ?? process.env.ECOS_API_KEY ?? "";
  const windowStart = minusYears(today, 3);
  const errors: ContextError[] = [];

  const fedTask = async (): Promise<PolicyRateSummary | null> => {
    if (!fredKey) return null;
    const [upper, lower] = await Promise.all([
      fetchFredSeries(fetcher, "DFEDTARU", fredKey, windowStart),
      fetchFredSeries(fetcher, "DFEDTARL", fredKey, windowStart),
    ]);
    const lowerLatest = [...lower].reverse().find((p) => Number.isFinite(p.value));
    const upperLatest = [...upper].reverse().find((p) => Number.isFinite(p.value));
    if (!lowerLatest || !upperLatest) throw new Error("요약 불가: FRED 목표범위 관측 없음");
    if (lowerLatest.date !== upperLatest.date) {
      throw new Error(`요약 불가: 목표범위 상·하단 관측일 불일치(${lowerLatest.date} vs ${upperLatest.date})`);
    }
    const s = summarizePolicyRate(upper, {
      label: "미 연준 목표범위",
      today,
      windowStart,
      currentText: `${lowerLatest.value.toFixed(2)}~${upperLatest.value.toFixed(2)}%`,
      meetings: FOMC_MEETINGS,
    });
    if (!s) throw new Error("요약 불가: 이력 불완전 또는 오래됨");
    return s;
  };

  const bokTask = async (): Promise<PolicyRateSummary | null> => {
    if (!ecosKey) return null;
    const pts = await fetchEcosBaseRate(fetcher, ecosKey, windowStart, today);
    const s = summarizePolicyRate(pts, { label: "한국은행 기준금리", today, windowStart, meetings: BOK_MPB_MEETINGS });
    if (!s) throw new Error("요약 불가: 이력 불완전 또는 오래됨");
    return s;
  };

  const [fed, bok] = await Promise.allSettled([fedTask(), bokTask()]);
  const pick = (r: PromiseSettledResult<PolicyRateSummary | null>, source: string) => {
    if (r.status === "fulfilled") return r.value;
    errors.push({ source, status: "error", message: r.reason instanceof Error ? r.reason.message : String(r.reason) });
    return null;
  };
  return {
    rates: { fed: pick(fed, "policy-rate-fed"), bok: pick(bok, "policy-rate-bok") },
    errors,
  };
}

const BLOCK_HEAD = "### 정책금리 (확정 사실 — 데이터 기준일까지 중앙은행의 국면·지난 결정 서술의 유일한 근거)";

function fmtDelta(delta: number): string {
  return `${delta > 0 ? "+" : "−"}${Math.abs(delta).toFixed(2)}%p`;
}

function renderLine(label: string, s: PolicyRateSummary | null): string {
  if (!s) return `- ${label}: 오늘 확인 불가 — 국면·지난 결정 언급 금지\n`;
  let facts: string;
  if (!s.lastChange) {
    facts = "최근 3년 변경 없음";
  } else {
    facts = `최근 변경 ${s.lastChange.date}(효력일) ${fmtDelta(s.lastChange.delta)}`;
    if (s.prevChange) facts += `, 직전 변경 ${s.prevChange.date} ${fmtDelta(s.prevChange.delta)}`;
    if (s.holdsBeforeLast && s.holdsBeforeLast.length > 0) facts += `, 두 변경 사이 회의 ${s.holdsBeforeLast.join("·")} 동결`;
    if (s.holds && s.holds.length > 0) facts += `, 그 뒤 회의 ${s.holds.join("·")} 동결`;
  }
  return `- ${s.label}: ${s.currentText} — ${facts}\n  → 현재 국면: ${s.stance} (데이터 기준일 ${s.asOf})\n`;
}

export function renderPolicyRateBlock(rates: PolicyRates): string {
  return `\n${BLOCK_HEAD}\n` + renderLine("미 연준 목표범위", rates.fed) + renderLine("한국은행 기준금리", rates.bok);
}

export function formatPolicyRateLog(rates: PolicyRates): string {
  const one = (s: PolicyRateSummary | null) =>
    s
      ? `${s.currentText}(${s.stance}, ${s.lastChange ? `최근 변경 ${s.lastChange.date}` : "최근 변경 없음"}, 기준일 ${s.asOf})`
      : "없음";
  return `🏛️ 정책금리: 연준 ${one(rates.fed)} / 한은 ${one(rates.bok)}`;
}

export const POLICY_RATE_RULE =
  "- ❌ **중앙은행 금리 국면 추정 금지**: 연준·한은의 **현재 국면과 지난 결정**(인상·인하·동결, 언제 얼마나)은 [정책금리] 블록에 적힌 대로만 쓸 것. " +
  "단, 블록의 데이터 기준일 **이후에 발표된** 연준·한은 결정이 오늘 뉴스에 출처와 함께 있으면 그 결정이 블록보다 우선한다 — \"○○에 따르면 연준이 기준금리를 0.25%p 인상했다\"처럼 출처를 밝혀 쓰고, 블록의 국면 라벨은 그 결정을 반영해 읽을 것. " +
  "블록에서 '오늘 확인 불가'인 연준·한은은 국면·지난 결정을 언급하지 말 것(FRED 연방기금금리 월평균 값으로 대신 추정하지 말 것). " +
  "블록에 없는 중앙은행(ECB·일본은행 등)의 국면·결정은 추정하지 말고, 뉴스에 출처가 있을 때만 출처를 밝혀 인용할 것. " +
  "**앞으로의 방향**(추가 인상·인하 전망)은 뉴스에 출처가 있을 때만 출처를 밝혀 인용할 것 — 현재 국면과 반대되는 전망이면 " +
  "\"인상 국면 속에서도 ○○는 인하 가능성을 제기했다\"처럼 국면을 함께 밝힐 것.";

const FED_CUE = /연준|Fed|FOMC|워시|미국 (기준)?금리/;
const BOK_CUE = /한국은행|한은|금통위|국내 기준금리/;
const EASE_RE = /금리 인하 기대|인하 기대|추가 (금리 )?인하|금리 인하 (시점|속도|여력|여지|국면)|인하 방향|인하 사이클|금리를 (내렸|내린|인하했)|인하를 준비/;
const TIGHT_RE = /금리 인상 기대|인상 기대|추가 (금리 )?인상|금리 인상 (시점|속도|여력|여지|국면)|인상 방향|인상 사이클|금리를 (올렸|올린|인상했)|인상을 준비/;

/** 리포트 콘텐츠 객체의 모든 문자열 값을 줄 단위로 모은다(JSON 구조 기호가 문장을 합치지 않게). */
export function extractReportText(value: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(value);
  return out.join("\n") + "\n";
}

const OTHER_CB = /ECB|유럽중앙은행|일본은행|BOJ|영란은행|BOE|인민은행|캐나다|호주|중앙은행들/;
const KOR_NUM: Record<string, number> = { 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6 };
const STREAK_RE = /(\d+|두|세|네|다섯|여섯)\s?(?:회|차례|번)\s?연속\s?(?:(?:기준)?금리(?:를)?\s?)?(인상|인하|올[리린렸려]|내[리린렸려])/g;

/**
 * "N회 연속 인상" 같은 연속 횟수 서술이 블록의 연속 횟수(streak)보다 크면 위반(2026-12-01 점검: "한은 3회 연속 인상" — 10/22 동결로 끊김).
 * 한 중앙은행 단서만 있는 문장만 본다. "세 번째 연속 인상 여부" 같은 앞으로의 서술(서수)은 보지 않는다.
 */
export function findPolicyStreakMismatches(text: string, rates: PolicyRates): string[] {
  const plain = text.replace(/<[^>]+>/g, "");
  const hits: string[] = [];
  for (const sent of plain.split(/(?<=[.!?])\s+|\n/).map((x) => x.trim()).filter(Boolean)) {
    const fed = FED_CUE.test(sent);
    const bok = BOK_CUE.test(sent);
    if (fed === bok) continue;
    // 다른 중앙은행이 같이 나오거나("한은과 달리 ECB는 3회 연속 인하") 연도를 밝힌 회고("2022년 3회 연속 인상")는 판단하지 않는다(Codex 지적).
    if (OTHER_CB.test(sent) || /(?:19|20)\d{2}년/.test(sent)) continue;
    const s = fed ? rates.fed : rates.bok;
    if (!s || typeof s.streak !== "number") continue;
    // "7월과 8월 두 차례 연속 인상"처럼 연속 구간의 달을 밝힌 과거 서술은 맞는 말이다(재인상 뒤에도) — 판단하지 않는다.
    if (/\d{1,2}월\s?(?:과|와|·|,|및)\s?\d{1,2}월/.test(sent)) continue;
    for (const m of sent.matchAll(STREAK_RE)) {
      const n = /\d/.test(m[1]) ? Number(m[1]) : KOR_NUM[m[1]];
      const up = m[2] === "인상" || m[2].startsWith("올");
      const sameDir = up === (s.stanceDirection === "hike");
      // 동결 뒤에도 "두 차례 연속 인상한 뒤 동결"은 맞는 말 — 마지막 변경까지의 연속 횟수가 상한이다.
      const allowed = sameDir && s.stanceDirection !== "hold" ? s.streak : 0;
      if (n >= 2 && n > allowed) hits.push(`${s.label} ${m[0]}(블록: ${s.stance}): ${sent.slice(0, 70)}`);
    }
  }
  return hits;
}

/** 국면 라벨과 반대 방향 전제 문장 발췌(기록 전용). hold·null 은 검사하지 않는다. */
export function findPolicyDirectionMismatches(text: string, rates: PolicyRates): string[] {
  const plain = text.replace(/<[^>]+>/g, "");
  const sentences = plain.split(/(?<=[.!?])\s+|\n/).map((s) => s.trim()).filter(Boolean);
  const hits: string[] = [];
  for (const sent of sentences) {
    const fedCue = FED_CUE.test(sent);
    const bokCue = BOK_CUE.test(sent);
    const targets = fedCue || bokCue
      ? [fedCue ? rates.fed : null, bokCue ? rates.bok : null].filter((s): s is PolicyRateSummary => !!s)
      : rates.fed && rates.bok ? [rates.fed, rates.bok] : [];
    const dirs = new Set(targets.map((s) => s.stanceDirection));
    if (dirs.size !== 1) continue;
    const dir = [...dirs][0];
    const re = dir === "hike" ? EASE_RE : dir === "cut" ? TIGHT_RE : null;
    if (re && re.test(sent)) hits.push(sent.slice(0, 80));
  }
  return hits;
}
