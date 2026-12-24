// lib/release-results.ts
//
// 발표 일정과 실제 결과를 대조한다(2026-12-24).
//   12-21~23 리포트: 12/17에 이미 나온 주택착공을 "12/23 발표"로 예고 — 일정만 보고 실제 데이터는 보지 않았다.
//   12-24 리포트: 전날 밤 나온 미국 3분기 GDP·11월 PCE, 그날 06:00에 나온 한국 12월 소비자심리지수 결과가 없었다.
// 두 방향을 본다.
//   ① 이미 발표됨으로 표시된 일정 → FRED '실제로 데이터가 나온 발표일' 목록에 그 날짜가 있는지 확인하고, 있으면 발표치를 채운다.
//      없으면 발표치를 채우지 않는다(리포트는 수치를 추정하지 않는다).
//   ② 아직 예정인 월간 지표 → 그 발표가 다룰 대상 월의 값이 이미 나와 있으면 일정이 틀린 것이다. 그 줄을 뺀다.
// 조회 실패는 리포트를 막지 않는다 — 발표치 없이(①) 또는 일정 그대로(②) 진행한다.

import type { EconomicEvent } from "./types";

export type Fetcher = <T>(url: string, options: { timeoutMs: number }) => Promise<T>;

type Units = "lin" | "pch" | "pc1" | "chg";
interface Part {
  series: string;
  units: Units;
}
type Values = Record<string, number | undefined>;

interface ResultSpec {
  cadence: "monthly" | "quarterly";
  /** 대상 기간을 정하는 대표 계열(수준값). */
  primary: string;
  parts: Part[];
  /** 값은 `${series}:${units}` 키. 대표 계열과 대상 기간이 같은 값만 들어온다. 쓸 값이 없으면 null. */
  format: (v: Values, period: string) => string | null;
}

/** 부호 붙인 퍼센트. -0.04 → "0.0%"(반올림해 0이면 부호 없음). */
export function signedPct(n: number, digits = 1): string {
  const r = Number(n.toFixed(digits));
  return `${r > 0 ? "+" : ""}${r === 0 ? (0).toFixed(digits) : r.toFixed(digits)}%`;
}

function joinParts(parts: Array<string | null>): string | null {
  const kept = parts.filter((p): p is string => !!p);
  return kept.length > 0 ? kept.join(", ") : null;
}

const has = (n: number | undefined): n is number => typeof n === "number" && Number.isFinite(n);

// 계열 ID·단위는 FRED 계열 페이지(fred.stlouisfed.org/series/<ID>)에서 확인한 것만 쓴다.
// 전월 대비(pch)·전년 대비(pc1)는 FRED가 계산해 준 값을 쓴다. 물가의 전년 대비는 공식 발표와 같은 비계절조정 계열(CPIAUCNS·CPILFENS).
export const RESULT_SPECS: Record<number, ResultSpec> = {
  53: {
    cadence: "quarterly",
    primary: "A191RL1Q225SBEA",
    parts: [{ series: "A191RL1Q225SBEA", units: "lin" }],
    format: (v, p) => (has(v["A191RL1Q225SBEA:lin"]) ? `${p} 실질 GDP 전기 대비 연율 ${signedPct(v["A191RL1Q225SBEA:lin"]!)}` : null),
  },
  54: {
    cadence: "monthly",
    primary: "PCEPI",
    parts: [
      { series: "PCEPI", units: "pch" },
      { series: "PCEPI", units: "pc1" },
      { series: "PCEPILFE", units: "pch" },
      { series: "PCEPILFE", units: "pc1" },
    ],
    format: (v, p) => {
      const head = joinParts([has(v["PCEPI:pch"]) ? `전월 대비 ${signedPct(v["PCEPI:pch"]!)}` : null, has(v["PCEPI:pc1"]) ? `전년 대비 ${signedPct(v["PCEPI:pc1"]!)}` : null]);
      const core = joinParts([has(v["PCEPILFE:pch"]) ? `전월 대비 ${signedPct(v["PCEPILFE:pch"]!)}` : null, has(v["PCEPILFE:pc1"]) ? `전년 대비 ${signedPct(v["PCEPILFE:pc1"]!)}` : null]);
      if (!head && !core) return null;
      return [head ? `${p} PCE 물가 ${head}` : null, core ? `${head ? "" : `${p} `}근원 PCE 물가 ${core}` : null].filter(Boolean).join(" · ");
    },
  },
  10: {
    cadence: "monthly",
    primary: "CPIAUCSL",
    parts: [
      { series: "CPIAUCSL", units: "pch" },
      { series: "CPIAUCNS", units: "pc1" },
      { series: "CPILFESL", units: "pch" },
      { series: "CPILFENS", units: "pc1" },
    ],
    format: (v, p) => {
      const head = joinParts([has(v["CPIAUCSL:pch"]) ? `전월 대비 ${signedPct(v["CPIAUCSL:pch"]!)}` : null, has(v["CPIAUCNS:pc1"]) ? `전년 대비 ${signedPct(v["CPIAUCNS:pc1"]!)}` : null]);
      const core = joinParts([has(v["CPILFESL:pch"]) ? `전월 대비 ${signedPct(v["CPILFESL:pch"]!)}` : null, has(v["CPILFENS:pc1"]) ? `전년 대비 ${signedPct(v["CPILFENS:pc1"]!)}` : null]);
      if (!head && !core) return null;
      return [head ? `${p} 소비자물가(CPI) ${head}` : null, core ? `${head ? "" : `${p} `}근원 CPI ${core}` : null].filter(Boolean).join(" · ");
    },
  },
  50: {
    cadence: "monthly",
    primary: "PAYEMS",
    parts: [
      { series: "PAYEMS", units: "chg" },
      { series: "UNRATE", units: "lin" },
    ],
    format: (v, p) => {
      // PAYEMS 단위는 천 명 — 만 명으로 바꾼다.
      const jobs = has(v["PAYEMS:chg"]) ? `비농업 고용 전월 대비 ${v["PAYEMS:chg"]! > 0 ? "+" : ""}${(v["PAYEMS:chg"]! / 10).toFixed(1)}만 명` : null;
      const rate = has(v["UNRATE:lin"]) ? `실업률 ${v["UNRATE:lin"]!.toFixed(1)}%` : null;
      const body = joinParts([jobs, rate]);
      return body ? `${p} ${body}` : null;
    },
  },
  46: {
    cadence: "monthly",
    primary: "PPIFIS",
    parts: [{ series: "PPIFIS", units: "pch" }],
    format: (v, p) => (has(v["PPIFIS:pch"]) ? `${p} 생산자물가(최종수요) 전월 대비 ${signedPct(v["PPIFIS:pch"]!)}` : null),
  },
  9: {
    cadence: "monthly",
    primary: "RSAFS",
    parts: [{ series: "RSAFS", units: "pch" }],
    format: (v, p) => (has(v["RSAFS:pch"]) ? `${p} 소매판매 전월 대비 ${signedPct(v["RSAFS:pch"]!)}` : null),
  },
  13: {
    cadence: "monthly",
    primary: "INDPRO",
    parts: [{ series: "INDPRO", units: "pch" }],
    format: (v, p) => (has(v["INDPRO:pch"]) ? `${p} 산업생산 전월 대비 ${signedPct(v["INDPRO:pch"]!)}` : null),
  },
  27: {
    cadence: "monthly",
    primary: "HOUST",
    parts: [{ series: "HOUST", units: "lin" }],
    // HOUST 단위는 천 호(계절조정 연율) — 만 호로 바꾼다.
    format: (v, p) => (has(v["HOUST:lin"]) ? `${p} 주택착공 연율 ${(v["HOUST:lin"]! / 10).toFixed(1)}만 호` : null),
  },
};

/** 관측 기준일(YYYY-MM-01) → "11월" / "3분기". */
export function periodLabel(obsDate: string, cadence: "monthly" | "quarterly"): string {
  const month = Number(obsDate.slice(5, 7));
  return cadence === "quarterly" ? `${Math.floor((month - 1) / 3) + 1}분기` : `${month}월`;
}

/** 월간 지표가 release 날짜(미국 동부)에 다룰 대상 월의 1일 — 발표 달의 전달. */
export function expectedReferenceMonth(releaseDateEt: string): string {
  const y = Number(releaseDateEt.slice(0, 4));
  const m = Number(releaseDateEt.slice(5, 7));
  return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, "0")}-01`;
}

/**
 * 그 발표가 다룰 대상 기간의 시작일. 월간은 발표 달의 전달, 분기는 발표일이 속한 분기의 직전 분기.
 * 발표치를 붙일 때 최신 관측이 이 기간 이상이어야 한다 — FRED 발표일 목록에 날짜가 있어도 대표 계열이 그 발표에서
 * 갱신됐다는 뜻은 아니다(릴리스 27은 2026-01-27에도 날짜가 있지만 주택착공은 그날 나오지 않았다 — Codex 지적).
 * 밀린 발표(대상 기간이 더 이전)는 이 기준에 못 미쳐 발표치를 싣지 않는다(틀린 값을 '확인'으로 내느니 비운다).
 */
export function expectedReferencePeriod(releaseDateEt: string, cadence: "monthly" | "quarterly"): string {
  if (cadence === "monthly") return expectedReferenceMonth(releaseDateEt);
  const y = Number(releaseDateEt.slice(0, 4));
  const q = Math.floor((Number(releaseDateEt.slice(5, 7)) - 1) / 3); // 0~3: 발표일이 속한 분기
  return q === 0 ? `${y - 1}-10-01` : `${y}-${String((q - 1) * 3 + 1).padStart(2, "0")}-01`;
}

interface FredObservations {
  observations?: Array<{ date: string; value: string }>;
}
interface FredReleaseDates {
  release_dates?: Array<{ date: string }>;
}

const FRED = "https://api.stlouisfed.org/fred";

async function latestObservation(fetcher: Fetcher, apiKey: string, series: string, units: Units): Promise<{ date: string; value: number } | null> {
  const url = `${FRED}/series/observations?series_id=${series}&api_key=${apiKey}&file_type=json&units=${units}&sort_order=desc&limit=3`;
  const data = await fetcher<FredObservations>(url, { timeoutMs: 10000 });
  for (const o of data.observations ?? []) {
    const n = Number(o.value);
    if (o.value !== "." && o.value !== "" && Number.isFinite(n) && /^\d{4}-\d{2}-\d{2}$/.test(o.date)) return { date: o.date, value: n };
  }
  return null;
}

/** FRED가 그 릴리스에서 실제로 데이터를 낸 날짜(미국 동부), 최근 것부터. */
async function datesWithData(fetcher: Fetcher, apiKey: string, releaseId: number): Promise<string[]> {
  const url = `${FRED}/release/dates?release_id=${releaseId}&api_key=${apiKey}&file_type=json&include_release_dates_with_no_data=false&sort_order=desc&limit=12`;
  const data = await fetcher<FredReleaseDates>(url, { timeoutMs: 10000 });
  return (data.release_dates ?? []).map((d) => d.date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
}

export interface VerifyOutcome {
  events: EconomicEvent[];
  /** 일정과 실제가 어긋난 건(로그·운영자 확인용). */
  mismatches: string[];
}

/**
 * 일정(EconomicEvent[])을 FRED 실제 데이터와 대조한다.
 *  - released 일정: 실제 발표일 목록에 있으면 actual을 채운다. 없으면 그대로 둔다(수치 없음).
 *  - 예정인 월간 지표: 대상 월 값이 이미 있으면 일정에서 뺀다.
 * releaseId가 없는 일정(다른 출처)은 건드리지 않는다.
 */
export async function verifyReleaseSchedule(
  events: EconomicEvent[],
  apiKey: string,
  fetcher: Fetcher,
  log: (msg: string) => void = () => {},
): Promise<VerifyOutcome> {
  const mismatches: string[] = [];
  const checked = await Promise.all(
    events.map(async (e): Promise<EconomicEvent | null> => {
      const spec = e.releaseId !== undefined ? RESULT_SPECS[e.releaseId] : undefined;
      if (!spec || e.releaseId === undefined) return e;
      try {
        if (e.released) {
          const actualDates = await datesWithData(fetcher, apiKey, e.releaseId);
          if (!actualDates.includes(e.date)) {
            const msg = `${e.event}: 일정은 ${e.date} 발표인데 FRED 실제 발표일 목록에 없음(최근 ${actualDates.slice(0, 3).join(", ") || "없음"}) — 발표치를 싣지 않음`;
            mismatches.push(msg);
            log(`  ⚠️ 일정-결과 대조: ${msg}`);
            return e;
          }
          const primary = await latestObservation(fetcher, apiKey, spec.primary, "lin");
          if (!primary) return e;
          const expected = expectedReferencePeriod(e.date, spec.cadence);
          if (primary.date < expected) {
            const msg = `${e.event}: ${e.date} 발표인데 최신 관측이 ${primary.date.slice(0, 7)}(기대 ${expected.slice(0, 7)} 이상) — 이 발표의 값인지 확인할 수 없어 발표치를 싣지 않음`;
            mismatches.push(msg);
            log(`  ⚠️ 일정-결과 대조: ${msg}`);
            return e;
          }
          const settled = await Promise.allSettled(spec.parts.map((p) => latestObservation(fetcher, apiKey, p.series, p.units)));
          const values: Values = {};
          settled.forEach((r, i) => {
            // 대표 계열과 대상 기간이 같은 값만 쓴다(계열마다 갱신 시점이 다를 수 있다).
            if (r.status === "fulfilled" && r.value && r.value.date === primary.date) values[`${spec.parts[i].series}:${spec.parts[i].units}`] = r.value.value;
          });
          const text = spec.format(values, periodLabel(primary.date, spec.cadence));
          if (!text) return e;
          log(`  ✅ 일정-결과 대조: ${e.event} ${e.date} 발표 확인 → ${text}`);
          return { ...e, actual: `${text} (FRED 확인)` };
        }
        // 대상 월 값이 이미 나와 있는 '예정' 일정은 정기 발표가 아니다 — 섞여 온 날짜이거나 연례 수정(G.17 2026-11-24,
        // 소매판매 9/28)이다. 리포트의 일정은 새 대상 월이 나오는 정기 발표만 싣는다(연례 수정은 일정에 올리지 않는다).
        if (spec.cadence === "monthly") {
          const primary = await latestObservation(fetcher, apiKey, spec.primary, "lin");
          if (primary && primary.date >= expectedReferenceMonth(e.date)) {
            const msg = `${e.event}: 일정은 ${e.date} 발표 예정인데 ${periodLabel(primary.date, "monthly")} 값이 이미 나와 있음 — 일정에서 제외`;
            mismatches.push(msg);
            log(`  ⚠️ 일정-결과 대조: ${msg}`);
            return null;
          }
        }
        return e;
      } catch (err) {
        log(`  ⚠️ 일정-결과 대조: ${e.event} 조회 실패(${(err as Error).message}) — 대조 없이 진행`);
        return e;
      }
    }),
  );
  return { events: checked.filter((e): e is EconomicEvent => e !== null), mismatches };
}

// ── 한국: 소비자심리지수(CCSI) ──
// 한은 ECOS 통계표 511Y002(소비자동향조사) · 항목 FME(소비자심리지수) / 99988(전체).
// 응답의 항목 이름에 '소비자심리'가 없으면 코드가 바뀐 것으로 보고 버린다.

interface EcosRows {
  StatisticSearch?: { row?: Array<{ TIME: string; DATA_VALUE: string; ITEM_NAME1?: string; ITEM_NAME2?: string }> };
}

export interface KrScheduleRef {
  date: string;
  name: string;
}

/** "202612" → 이전 n개월 전 "YYYYMM". */
function shiftYm(ym: string, n: number): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(4, 6)) - 1 + n;
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * 일정에 있는 소비자동향조사의 대상 월 값이 ECOS에 이미 게시돼 있으면 결과 한 줄을 돌려준다.
 * 일정 캐시가 그 발표를 예정·추정으로 적고 있어도, 값이 게시돼 있으면 이미 나온 발표다.
 */
export async function collectKrCcsiResult(
  schedule: KrScheduleRef[],
  apiKey: string,
  fetcher: Fetcher,
  log: (msg: string) => void = () => {},
): Promise<string[]> {
  const refs = new Set<string>();
  for (const s of schedule) {
    if (!/소비자동향조사|소비자심리/.test(s.name)) continue;
    const m = s.name.match(/(\d{4})년\s*(\d{1,2})월/);
    if (m) refs.add(`${m[1]}${String(Number(m[2])).padStart(2, "0")}`);
  }
  const out: string[] = [];
  for (const ym of refs) {
    const url = `https://ecos.bok.or.kr/api/StatisticSearch/${apiKey}/json/kr/1/10/511Y002/M/${shiftYm(ym, -2)}/${ym}/FME/99988`;
    const data = await fetcher<EcosRows>(url, { timeoutMs: 10000 });
    const all = data.StatisticSearch?.row ?? [];
    // 행마다 본다 — 값이 비었거나(빈 문자열은 0으로 읽힌다) 항목 이름이 다른 행은 버린다(Codex 지적).
    const rows = all.filter(
      (r) => /^\d{6}$/.test(r.TIME) && typeof r.DATA_VALUE === "string" && r.DATA_VALUE.trim() !== "" && Number.isFinite(Number(r.DATA_VALUE)) && Number(r.DATA_VALUE) > 0
        && /소비자심리/.test(`${r.ITEM_NAME1 ?? ""} ${r.ITEM_NAME2 ?? ""}`),
    );
    if (rows.length === 0) {
      log(all.length > 0
        ? `  ⚠️ 소비자심리지수: ECOS 항목 이름·값이 예상과 다름(${all[0].ITEM_NAME1 ?? "-"} / ${all[0].ITEM_NAME2 ?? "-"}) — 쓰지 않음`
        : `  ℹ️ 소비자심리지수: ECOS 응답에 값 없음(${ym})`);
      continue;
    }
    const byTime = new Map(rows.map((r) => [r.TIME, Number(r.DATA_VALUE)]));
    const cur = byTime.get(ym);
    if (cur === undefined) {
      log(`  ℹ️ 소비자심리지수: ${ym} 값이 아직 ECOS에 없음(최신 ${[...byTime.keys()].sort().at(-1)}) — 아직 발표 전으로 봄`);
      continue;
    }
    const prev = byTime.get(shiftYm(ym, -1));
    const diff = prev !== undefined ? Number((cur - prev).toFixed(1)) : null;
    const change = diff === null ? "" : `, 전월 대비 ${diff > 0 ? "+" : ""}${diff.toFixed(1)}p`;
    const line = `${ym.slice(0, 4)}년 ${Number(ym.slice(4, 6))}월 소비자심리지수(CCSI) ${cur.toFixed(1)}${change} — 한국은행 ECOS에 게시됨(이미 발표된 지표)`;
    log(`  ✅ 일정-결과 대조: ${line}`);
    out.push(line);
  }
  return out;
}
