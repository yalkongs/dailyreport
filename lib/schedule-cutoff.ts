// 백업 schedule 시각 가드(2026-11-27). workflow의 gate job이 1차로 막고, 생성 스크립트가 수집 직전에 다시 본다 —
// gate를 08:49에 통과한 실행이 러너 대기·동시성 대기로 개장 뒤에 수집을 시작하는 경우(Codex 지적).
// 2026-12-13: 하한 추가. 12-03 백업 schedule이 19시간 늦은 02:39 KST에 발화해 미국 장중 시세로 리포트를 만들고 02:47에 보냈다.
// 06:30 = 미국 정규장 마감(겨울 06:00 KST) 뒤, 맥미니 정시 트리거(06:40) 직전.
export const SCHEDULE_WINDOW_START_HHMM = 630;
export const SCHEDULE_CUTOFF_HHMM = 850;

/** 백업 schedule 실행이 허용 창(06:30~08:50 KST) 밖인가. dispatch는 시각과 무관하게 false. */
export function isLateScheduledRun(eventName: string | undefined, now: Date = new Date()): boolean {
  if (eventName !== "schedule") return false;
  const kst = new Date(now.getTime() + 9 * 3600 * 1000);
  const hhmm = kst.getUTCHours() * 100 + kst.getUTCMinutes();
  return hhmm < SCHEDULE_WINDOW_START_HHMM || hhmm >= SCHEDULE_CUTOFF_HHMM;
}
