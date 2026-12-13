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

export function domainHref(section: DomainSection, path: string): string {
  const origin = getOrigin(section);
  return origin ? new URL(path, origin).toString() : path;
}

export function getAuthCookieDomain(): string | null {
  const domain = process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN;
  if (!domain) return null;
  if (!/^\.[a-z\d.-]+$/i.test(domain) || domain.includes("..")) {
    throw new Error("NEXT_PUBLIC_AUTH_COOKIE_DOMAIN must be a parent domain, such as .workchime.app");
  }
  return domain;
}
