import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getDomainSection, getDomainUrls } from "@/lib/domains";

const publicPaths = new Set(["/features", "/pricing", "/contact", "/download", "/privacy", "/delete-account", "/reviews"]);
const appPaths = new Set(["/app", "/desktop-auth", "/call", "/manifest.webmanifest", "/sw.js"]);

export function proxy(request: NextRequest) {
  const section = getDomainSection(request.headers.get("host") ?? request.nextUrl.host);
  if (!section) {
    const pathname = request.nextUrl.pathname.endsWith("/") ? request.nextUrl.pathname.slice(0, -1) : request.nextUrl.pathname;
    const hostname = request.nextUrl.hostname.toLowerCase();
    if ((hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]") && pathname === "/admin") {
      const url = request.nextUrl.clone();
      url.pathname = "/app";
      return NextResponse.rewrite(url);
    }
  }
  if (!section) return NextResponse.next();

  const urls = getDomainUrls();
  const url = request.nextUrl.clone();

  if (section === "site") {
    const isAppPath = [...appPaths].some((path) => url.pathname === path || url.pathname.startsWith(`${path}/`));
    if (isAppPath && urls.app) {
      if (url.pathname === "/app" || url.pathname === "/app/") url.pathname = "/";
      return NextResponse.redirect(new URL(`${url.pathname}${url.search}`, urls.app));
    }

    if (url.pathname === "/" && url.search && urls.app) {
      return NextResponse.redirect(new URL(`/${url.search}`, urls.app));
    }
    return NextResponse.next();
  }

  if (url.pathname === "/app" || url.pathname === "/app/") {
    const origin = urls[section];
    if (origin) {
      url.pathname = "/";
      return NextResponse.redirect(new URL(`${url.pathname}${url.search}`, origin));
    }
  }

  const publicPath = url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;
  if (publicPaths.has(publicPath) && urls.site) {
    return NextResponse.redirect(new URL(`${url.pathname}${url.search}`, urls.site));
  }

  if (url.pathname === "/") {
    url.pathname = "/app";
    return NextResponse.rewrite(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
