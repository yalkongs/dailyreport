// lib/relative-day-claims.ts
//
// 본문의 "오늘·내일·모레·어제 + 지표 이름"을 일정과 대조한다(2026-12-02, 마켓 본문 오류 대책 ②).
//   12-01 마켓 "오늘 오전 8시 10월 산업활동동향 발표"(실제 11/30 발표) · "모레 오전 8시 11월 소비자물가"(12/2 = 내일)
// 오탐이 재생성으로 이어지므로 보수적으로 판정한다:
//   - 시점어와 지표 이름이 한 문장 안에서 30자 이내로 붙어 있고, 그 사이에 다른 시점어·날짜 표현이 없을 때만 본다
//     ("오늘 개장 시 … 이번 주 목요일 금통위", "오늘 오전 8시 산업활동동향, 수요일 소비자물가"는 지표의 날이 따로 적혀 있다)
//   - 확정 일정만 쓴다(추정 일정은 호출자가 뺀다) — 역검증 63건(9~12월)으로 다듬음
//   - 그 지표가 일정(어제~7일 뒤)에 있을 때만 판단한다 — 일정에 없으면 모른다
//   - 같은 계열 일정이 여럿이면 하나라도 그 날이면 통과

import { calendarDaysBetween } from "./economic-calendar";

export interface ScheduledRelease {
  country: "KR" | "US";
  /** 한국시간 발표 날짜 YYYY-MM-DD */
  date: string;
  name: string;
}

interface Series {
  key: string;
  /** 본문의 지표 이름 */
  text: RegExp;
  /** 일정 이름 */
  name: RegExp;
}

const SERIES: Series[] = [
  { key: "cpi", text: /소비자물가|CPI/, name: /소비자물가|Consumer Price|CPI/ },
  { key: "ppi", text: /생산자물가|PPI/, name: /생산자물가|Producer Price|PPI/ },
  { key: "industrial", text: /산업활동|산업생산/, name: /산업활동|Industrial Production/ },
  { key: "employment", text: /고용동향|고용지표|고용 지표|고용보고서|비농업/, name: /고용동향|Employment Situation/ },
  { key: "trade", text: /수출입동향|수출입 동향|수출 실적/, name: /수출입/ },
  { key: "gdp", text: /GDP|국내총생산/, name: /GDP|Gross Domestic|국내총생산/ },
  { key: "retail", text: /소매판매/, name: /소매판매|Retail Sales/ },
  { key: "bok", text: /금통위|금융통화위원회/, name: /금융통화위원회|금통위/ },
  { key: "fomc", text: /FOMC/, name: /FOMC/ },
];

const REL: Record<string, number> = { 어제: -1, 오늘: 0, 내일: 1, 모레: 2 };
const REL_RE = /(어제|오늘|내일|모레)/g;
const US_CUE = /미국|미\s|美/;
const OTHER_TIME = /이번\s?주|다음\s?주|주말|주 후반|[월화수목금토일]요일|\d{1,2}월\s?\d{1,2}일|\d{1,2}\/\d{1,2}|오는|다음 달|이달|이후/;
const US_ONLY = /비농업|고용보고서|FOMC/;
const OTHER_COUNTRY = /중국|일본|유로존|유럽|독일|영국|대만|호주|캐나다/;
const WINDOW = 30;

function sentences(text: string): string[] {
  return text
    .replace(/<[^>]+>/g, "")
    .split(/(?<=[.!?。])\s+|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function dayWord(days: number): string {
  return days === -1 ? "어제" : days === 0 ? "오늘" : days === 1 ? "내일" : days === 2 ? "모레" : `${days}일 뒤`;
}

export function findRelativeDayMismatches(text: string, releases: ScheduledRelease[], reportDate: string): string[] {
  const hits: string[] = [];
  for (const s of sentences(text)) {
    const rels = [...s.matchAll(REL_RE)].map((m) => ({ word: m[1], at: m.index ?? 0, end: (m.index ?? 0) + m[1].length }));
    if (rels.length === 0) continue;
    for (const series of SERIES) {
      const re = new RegExp(series.text.source, "g");
      for (const k of s.matchAll(re)) {
        const at = k.index ?? 0;
        // 지표 이름 바로 앞의 시점어(사이에 다른 시점어 없음, 30자 이내)
        const rel = rels.filter((r) => r.end <= at && at - r.end <= WINDOW).at(-1);
        if (!rel) continue;
        const between = s.slice(rel.end, at);
        if (OTHER_TIME.test(between)) continue;
        // "오늘 시장은 소비자물가 발표를 기다립니다"·"오늘 증시는 산업활동동향 부진을 소화" — 시점어가 지표가 아니라 시장을 꾸민다(Codex 지적).
        if (/[가-힣](?:은|는)\s/.test(between)) continue;
        // 한국·미국 말고 다른 나라 지표는 일정이 없다 — 판단하지 않는다.
        if (OTHER_COUNTRY.test(between) || OTHER_COUNTRY.test(s.slice(Math.max(0, at - 6), at))) continue;
        // "오늘 밤 고용보고서"(11-06)처럼 밤 발표·미국 용어면 미국 지표다(한국 고용동향과 섞지 않는다).
        const usSide = US_CUE.test(between) || US_CUE.test(s.slice(Math.max(0, at - 6), at)) || /밤/.test(between) || US_ONLY.test(k[0]);
        // 문장 앞쪽에만 미국 단서가 있으면("미국에서는 오늘 22:30에 CPI") 어느 나라인지 모호하다 — 두 나라 일정 중 하나라도 맞으면 통과.
        const ambiguous = !usSide && US_CUE.test(s.slice(0, at));
        const countries: Array<"KR" | "US"> = usSide ? ["US"] : ambiguous ? ["KR", "US"] : ["KR"];
        const candidates = releases.filter((r) => countries.includes(r.country) && series.name.test(r.name));
        if (candidates.length === 0) continue;
        const want = REL[rel.word];
        const days = candidates.map((c) => calendarDaysBetween(reportDate, c.date));
        if (days.includes(want)) continue;
        const nearest = days.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
        hits.push(`"${rel.word}" ${k[0]} — 일정상 ${dayWord(nearest)}(${candidates[days.indexOf(nearest)].date}): ${s.slice(0, 60)}`);
      }
    }
  }
  return hits;
}
