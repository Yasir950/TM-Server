type DomainSection = "site" | "app" | "admin";

type DomainUrls = Record<DomainSection, string | null>;

const domainEnvironmentVariables: Record<DomainSection, string> = {
  site: "NEXT_PUBLIC_SITE_URL",
  app: "NEXT_PUBLIC_APP_URL",
  admin: "NEXT_PUBLIC_ADMIN_URL",
};

const domainEnvironmentValues: Record<DomainSection, string | undefined> = {
  site: process.env.NEXT_PUBLIC_SITE_URL,
  app: process.env.NEXT_PUBLIC_APP_URL,
  admin: process.env.NEXT_PUBLIC_ADMIN_URL,
};

function getOrigin(section: DomainSection): string | null {
  const configured = domainEnvironmentValues[section];
  if (!configured) return null;

  const url = new URL(configured);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`${domainEnvironmentVariables[section]} must use HTTP or HTTPS`);
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`${domainEnvironmentVariables[section]} must be an origin without a path, query, or fragment`);
  }
  return url.origin;
}

export function getDomainUrls(): DomainUrls {
  return {
    site: getOrigin("site"),
    app: getOrigin("app"),
    admin: getOrigin("admin"),
  };
}

export function getDomainSection(host: string): DomainSection | null {
  const normalizedHost = host.toLowerCase();
  const urls = getDomainUrls();
  for (const section of ["site", "app", "admin"] as const) {
    const origin = urls[section];
    if (origin && new URL(origin).host.toLowerCase() === normalizedHost) return section;
  }
  return null;
}

export function isAdminLocation(location: { host: string; pathname: string }): boolean {
  const section = getDomainSection(location.host);
  if (section) return section === "admin";

  if (getDomainUrls().admin) return false;
  const hostname = location.host.toLowerCase().split(":")[0];
  const isLocalhost = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  const pathname = location.pathname.endsWith("/") ? location.pathname.slice(0, -1) : location.pathname;
  return isLocalhost && pathname === "/admin";
}

export function domainHref(section: DomainSection, path: string): string {
  const origin = getOrigin(section);
  return origin ? new URL(path, origin).toString() : path;
}

// Production apps use the app-domain root; local development keeps the existing /app route.
export function appPath(path: string): string {
  const url = new URL(path, "https://workchime.invalid");
  const prefix = getOrigin("app") ? "" : "/app";
  const pathname = `${prefix}${url.pathname === "/" ? "" : url.pathname}` || "/";
  return `${pathname}${url.search}${url.hash}`;
}

export function appHref(path: string): string {
  return domainHref("app", appPath(path));
}

export function getAuthCookieDomain(): string | null {
  const domain = process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN;
  if (!domain) return null;
  if (!/^\.[a-z\d.-]+$/i.test(domain) || domain.includes("..")) {
    throw new Error("NEXT_PUBLIC_AUTH_COOKIE_DOMAIN must be a parent domain, such as .workchime.app");
  }
  return domain;
}
