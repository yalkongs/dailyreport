/**
 * 사이트 전체 비밀번호 잠금(2026-12-28). 비밀번호는 환경변수 SITE_PASSWORD로만 둔다 — 저장소가 공개라 코드에 적지 않는다.
 * 쿠키에는 비밀번호가 아니라 여기서 만든 토큰을 넣는다. src/proxy.ts(검사)와 scripts/check-published.ts(감시 접속)가 같이 쓴다.
 */
import { createHash, timingSafeEqual } from "node:crypto";

export const SITE_AUTH_COOKIE = "site_auth";
/** 한 번 통과하면 유지 — 브라우저가 허용하는 최대치에 가까운 400일. */
export const SITE_AUTH_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;
export const SITE_AUTH_LOGIN_PATH = "/__site-auth";

export function siteAuthToken(password: string): string {
  return createHash("sha256").update(`dailyreport-site-auth:v1:${password}`).digest("hex");
}

/** 길이가 달라도 시간 차이로 새지 않게 해시끼리 비교한다. */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** 로그인 뒤 돌아갈 경로 — 같은 사이트 안의 경로만 허용한다(외부 주소로 튕기는 열린 리다이렉트 방지). */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || /[\u0000-\u001f]/.test(raw)) return "/";
  if (raw === SITE_AUTH_LOGIN_PATH || raw.startsWith(`${SITE_AUTH_LOGIN_PATH}?`)) return "/";
  return raw;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 비밀번호 입력 화면 — 외부 자산 없이 한 장으로 끝난다(자산 경로도 잠겨 있으므로). */
export function renderSiteAuthPage(nextPath: string, failed: boolean): string {
  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>비밀번호 확인</title>
<style>
  html, body { height: 100%; margin: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif; background: rgba(17, 24, 39, 0.72); display: flex; align-items: center; justify-content: center; }
  form { background: #fff; border-radius: 12px; padding: 28px 24px 24px; width: min(320px, calc(100vw - 48px)); box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35); }
  h1 { font-size: 17px; margin: 0 0 6px; color: #111827; }
  p { font-size: 13px; margin: 0 0 16px; color: #6b7280; }
  p.err { color: #b91c1c; margin: -6px 0 14px; }
  input { box-sizing: border-box; width: 100%; font-size: 16px; padding: 11px 12px; border: 1px solid #d1d5db; border-radius: 8px; }
  input:focus { outline: 2px solid #2563eb; outline-offset: 1px; }
  button { margin-top: 12px; width: 100%; font-size: 15px; padding: 11px 12px; border: 0; border-radius: 8px; background: #111827; color: #fff; cursor: pointer; }
</style>
</head>
<body>
<form method="post" action="${SITE_AUTH_LOGIN_PATH}" autocomplete="off">
  <h1>비밀번호를 입력하십시오</h1>
  <p>이 페이지는 비밀번호가 있어야 볼 수 있습니다.</p>
  ${failed ? '<p class="err" role="alert">비밀번호가 맞지 않습니다.</p>' : ""}
  <input type="hidden" name="next" value="${escapeHtml(nextPath)}">
  <input type="password" name="password" inputmode="numeric" aria-label="비밀번호" autofocus required>
  <button type="submit">확인</button>
</form>
</body>
</html>`;
}
