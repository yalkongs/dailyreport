// 사이트 전체 비밀번호 잠금(2026-12-28). 개별 리포트 URL·정적 파일(public/)·API까지 모든 요청이 여기를 먼저 지난다.
// 비밀번호는 Vercel 환경변수 SITE_PASSWORD. 한 번 통과하면 쿠키로 유지된다. 잠금을 풀려면 이 파일을 지운다.
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  SITE_AUTH_COOKIE,
  SITE_AUTH_LOGIN_PATH,
  SITE_AUTH_MAX_AGE_SECONDS,
  renderSiteAuthPage,
  safeEqual,
  safeNextPath,
  siteAuthToken,
} from "../lib/site-auth";

const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
};

function page(nextPath: string, failed: boolean): NextResponse {
  return new NextResponse(renderSiteAuthPage(nextPath, failed), { status: 401, headers: HTML_HEADERS });
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const password = process.env.SITE_PASSWORD?.trim();
  if (!password) {
    // 설정이 빠졌으면 열어 두지 않는다(배포 환경). 로컬 개발만 통과.
    if (process.env.NODE_ENV !== "production") return NextResponse.next();
    return new NextResponse("접속이 차단돼 있습니다(SITE_PASSWORD 미설정).", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const expected = siteAuthToken(password);
  const { pathname, search } = request.nextUrl;

  if (pathname === SITE_AUTH_LOGIN_PATH) {
    if (request.method !== "POST") return NextResponse.redirect(new URL("/", request.url), 303);
    let submitted = "";
    let next = "/";
    try {
      const form = await request.formData();
      submitted = String(form.get("password") ?? "").trim();
      next = safeNextPath(String(form.get("next") ?? ""));
    } catch {
      return page("/", true);
    }
    if (!safeEqual(submitted, password)) return page(next, true);
    const res = NextResponse.redirect(new URL(next, request.url), 303);
    res.headers.set("cache-control", "no-store");
    res.cookies.set(SITE_AUTH_COOKIE, expected, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: SITE_AUTH_MAX_AGE_SECONDS,
    });
    return res;
  }

  const cookie = request.cookies.get(SITE_AUTH_COOKIE)?.value;
  if (cookie && safeEqual(cookie, expected)) return NextResponse.next();
  return page(safeNextPath(`${pathname}${search}`), false);
}

export const config = {
  // 빌드 산출 정적 자산(_next/static)만 빼고 전부. 리포트 HTML·PNG(public/)와 API도 포함된다.
  matcher: ["/((?!_next/static/).*)"],
};
