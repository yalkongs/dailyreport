import { test } from "node:test";
import assert from "node:assert/strict";
import { renderSiteAuthPage, safeEqual, safeNextPath, siteAuthToken, SITE_AUTH_LOGIN_PATH } from "./site-auth";

test("siteAuthToken: 비밀번호가 그대로 들어가지 않고, 같은 비밀번호면 같은 토큰", () => {
  const t = siteAuthToken("abc123");
  assert.match(t, /^[0-9a-f]{64}$/);
  assert.ok(!t.includes("abc123"));
  assert.equal(t, siteAuthToken("abc123"));
  assert.notEqual(t, siteAuthToken("abc124"));
});

test("safeEqual: 길이가 달라도 예외 없이 비교", () => {
  assert.equal(safeEqual("a", "a"), true);
  assert.equal(safeEqual("a", "ab"), false);
  assert.equal(safeEqual("", "a"), false);
});

test("safeNextPath: 사이트 안 경로만 허용", () => {
  assert.equal(safeNextPath("/reports/2026-12-28?utm_source=x"), "/reports/2026-12-28?utm_source=x");
  assert.equal(safeNextPath("//evil.example"), "/");
  assert.equal(safeNextPath("https://evil.example"), "/");
  assert.equal(safeNextPath("/\\evil.example"), "/");
  assert.equal(safeNextPath(""), "/");
  assert.equal(safeNextPath(null), "/");
  assert.equal(safeNextPath(SITE_AUTH_LOGIN_PATH), "/");
});

test("renderSiteAuthPage: 돌아갈 경로를 이스케이프하고 실패 문구는 실패 때만", () => {
  const html = renderSiteAuthPage('/a?x="><script>', false);
  assert.ok(!html.includes('"><script>'));
  assert.ok(html.includes("&quot;&gt;&lt;script&gt;"));
  assert.ok(!html.includes("맞지 않습니다"));
  assert.ok(renderSiteAuthPage("/", true).includes("맞지 않습니다"));
});
