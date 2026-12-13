import { test } from "node:test";
import assert from "node:assert/strict";
import { isLateScheduledRun } from "./schedule-cutoff";

test("백업 schedule: 06:30~08:50 KST 밖이면 생성하지 않는다 · dispatch는 시각 무관", () => {
  const at = (hhmm: string) => new Date(`2026-11-27T${hhmm}:00+09:00`);
  assert.equal(isLateScheduledRun("schedule", at("07:30")), false);
  assert.equal(isLateScheduledRun("schedule", at("08:49")), false);
  assert.equal(isLateScheduledRun("schedule", at("08:50")), true);
  assert.equal(isLateScheduledRun("schedule", at("13:12")), true);
  // 2026-12-03: 19시간 늦은 02:39 발화가 미국 장중 시세로 리포트를 만들었다
  assert.equal(isLateScheduledRun("schedule", at("02:39")), true);
  assert.equal(isLateScheduledRun("schedule", at("00:00")), true);
  assert.equal(isLateScheduledRun("schedule", at("06:29")), true);
  assert.equal(isLateScheduledRun("schedule", at("06:30")), false);
  assert.equal(isLateScheduledRun("workflow_dispatch", at("02:39")), false);
  assert.equal(isLateScheduledRun("workflow_dispatch", at("13:12")), false);
  assert.equal(isLateScheduledRun(undefined, at("13:12")), false);
});
