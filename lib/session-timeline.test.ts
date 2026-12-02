import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSessionTimeline, describeSessionOrder } from "./session-timeline";

test("12-01: 직전 미국 장(11/27) 수치를 주고, 간밤 세션이 시장 데이터의 미국 지수임을 밝힌다", () => {
  const out = describeSessionOrder(buildSessionTimeline("2026-12-01"), [{ nameKo: "필라델피아 반도체지수", changePercent: 4.69 }]);
  assert.match(out, /국내 전일 등락\(ETF·코스피\) = 11\/30\(월\)/);
  assert.match(out, /11\/27\(금\) 미국 장.*필라델피아 반도체지수 \+4\.69%/);
  assert.match(out, /간밤 미국 장 = 11\/30\(월\).*시장 데이터의 미국 지수 등락은 모두 이 세션 값/);
});
