import Link from "next/link";
import { APP_NAME, APP_STORE_URL, PLAY_STORE_URL, STATUS_URL } from "@/lib/brand";
import { ForwardArrow, Icon, type IconName } from "@/components/icons";
import { appHref } from "@/lib/domains";
import { MobileMenu } from "./MobileMenu";

// Public website chrome (app/(site)): server components, so the marketing pages ship no app code (the phone menu's
// small MobileMenu wrapper is the one client piece)

// Sign-in and sign-up live in the app at "/"; these params open the form instead of bouncing back here
export const SIGN_IN = appHref("/?signin");
export const SIGN_UP = appHref("/?signup");

export const NAVY = "#0b105f"; // Midnight

// `animated` has a soft highlight sweep across the icon once a minute
export function Mark({ size = 32, className = "", animated }: { size?: number; className?: string; animated?: boolean }) {
  const src = animated ? "/asset/AppIconAnimated.svg" : "/asset/AppIcon.svg";
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" width={size} height={size} className={`shrink-0 rounded-[25%] ${className}`} />;
}

export function Wordmark({ light }: { light?: boolean }) {
  return (
    <Link href="/" className="inline-flex items-center" aria-label={`${APP_NAME} home`}>
      {/* The horizontal logo artwork: Midnight wordmark on light backgrounds, the reverse (white) one on dark */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={light ? "/asset/LogoReverse.svg" : "/asset/Logo.svg"} alt={APP_NAME} width={144} height={36} className="h-9 w-auto" />
    </Link>
  );
}

const nav: [string, string][] = [
  ["Features", "/features"],
  ["Pricing", "/pricing"],
  ["Reviews", "/reviews"],
  ["Download", "/download"],
];

export const btnPrimary =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-tm-blue px-5 py-3 text-sm font-semibold text-tm-on-blue shadow-sm transition hover:bg-tm-blue-dark active:scale-[0.98]";
// The brand gradient (Cyan -> Electric blue), for the main call to action on dark Midnight sections
export const btnAccent =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-tm-cyan to-tm-blue px-6 py-3.5 text-base font-semibold text-white shadow-lg shadow-black/10 transition hover:brightness-110 active:scale-[0.98]";
export const btnOutlineLight =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-white/30 px-6 py-3.5 text-base font-semibold text-white transition hover:bg-white/10 active:scale-[0.98]";
export const btnOutline =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-300 bg-tm-card px-5 py-3 text-sm font-semibold text-zinc-800 transition hover:border-zinc-400 hover:bg-zinc-50 active:scale-[0.98]";

export function Header() {
  return (
    <header className="sticky top-0 z-40 border-b border-zinc-200/70 bg-white/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-8 px-4 sm:px-6 lg:px-8">
        <Wordmark />
        <nav className="hidden items-center gap-7 text-[15px] font-medium text-zinc-700 md:flex">
          {nav.map(([label, href]) => (
            <Link key={label} href={href} className="transition hover:text-tm-blue">
              {label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto hidden items-center gap-3 md:flex">
          <Link href={SIGN_IN} className="px-3 py-2 text-[15px] font-semibold text-zinc-800 transition hover:text-tm-blue">
            Sign in
          </Link>
          <Link href={SIGN_UP} className={`group ${btnPrimary}`}>
            Get started <ForwardArrow />
          </Link>
        </div>
        {/* Phones: a disclosure menu that closes itself once a link is tapped */}
        <MobileMenu className="group relative ml-auto md:hidden">
          <summary className="flex h-10 w-10 list-none items-center justify-center rounded-lg text-zinc-700 hover:bg-zinc-100 [&::-webkit-details-marker]:hidden" aria-label="Menu">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <path d="M4 7h16M4 12h16M4 17h16" className="group-open:hidden" />
              <path d="M6 6l12 12M18 6 6 18" className="hidden group-open:block" />
            </svg>
          </summary>
          <div className="fixed inset-x-0 top-16 border-b border-zinc-200 bg-tm-card px-4 pt-2 pb-5 shadow-lg">
            {nav.map(([label, href]) => (
              <Link key={label} href={href} className="block rounded-lg px-3 py-3 text-base font-medium text-zinc-800 hover:bg-zinc-50">
                {label}
              </Link>
            ))}
            <div className="mt-3 grid grid-cols-2 gap-3">
              <Link href={SIGN_IN} className={btnOutline}>
                Sign in
              </Link>
              <Link href={SIGN_UP} className={`group ${btnPrimary}`}>
                Get started <ForwardArrow />
              </Link>
            </div>
          </div>
        </MobileMenu>
      </div>
    </header>
  );
}

const footer: [string, [string, string][]][] = [
  [
    "Product",
    [
      ["Features", "/features"],
      ["Task management", "/features#tasks"],
      ["Channels & threads", "/features#messaging"],
      ["Meet", "/features#meet"],
      ["Canvas & clips", "/features#collaborate"],
      ["Employee tracking", "/features#tracking"],
      ["Customer reviews", "/reviews"],
    ],
  ],
  [
    "Platform",
    [
      ["Workflows", "/features#automate"],
      ["Webhooks & Events API", "/features#automate"],
      ["Web, desktop & mobile", "/features#platforms"],
      ["Admin & security", "/features#admin"],
      ["Pricing", "/pricing"],
      ["Contact sales", "/contact?topic=sales"],
    ],
  ],
  [
    "Get the app",
    [
      ["Windows", "/download"],
      ["macOS", "/download"],
      ["Web & mobile", "/download#web"],
      ["Sign in", SIGN_IN],
    ],
  ],
];

// Store badges: black buttons in the stores' own style. Without a URL (app not live in that store yet) the badge
// is shown dimmed with "Coming soon", never as a link to a listing that doesn't exist.
function StoreBadge({ href, store, small, logo, compact }: { href: string; store: string; small: string; logo: React.ReactNode; compact?: boolean }) {
  const body = (
    <>
      {logo}
      <span className="flex flex-col text-left leading-tight">
        <span className="text-[10px] tracking-wide uppercase opacity-80">{href ? small : "Coming soon to"}</span>
        <span className={compact ? "text-sm font-semibold" : "text-lg font-semibold"}>{store}</span>
      </span>
    </>
  );
  const cls = `inline-flex items-center rounded-xl bg-black text-white ${compact ? "h-11 min-w-[140px] gap-2 px-3" : "h-14 min-w-[180px] gap-3 px-4"}`;
  return href ? (
    <a href={href} target="_blank" rel="noopener" className={`${cls} transition hover:bg-zinc-800`} aria-label={`${small} ${store}`}>
      {body}
    </a>
  ) : (
    <span className={`${cls} cursor-default opacity-60`} aria-label={`${APP_NAME} is coming soon to ${store}`}>
      {body}
    </span>
  );
}

function PlayLogo() {
  return (
    <svg width="26" height="28" viewBox="0 0 26 28" aria-hidden>
      <path d="M1 1.2 14.6 14 1 26.8a2 2 0 0 1-.6-1.5V2.7A2 2 0 0 1 1 1.2Z" fill="#00d7fe" />
      <path d="m19.2 9.6-4.6 4.4L1 1.2c.4-.4 1.1-.5 1.8-.1l16.4 8.5Z" fill="#00f076" />
      <path d="M19.2 18.4 2.8 26.9c-.7.4-1.4.3-1.8-.1L14.6 14l4.6 4.4Z" fill="#ff3a44" />
      <path d="m24.4 15.7-5.2 2.7-4.6-4.4 4.6-4.4 5.2 2.7c1.3.7 1.3 2.7 0 3.4Z" fill="#ffd400" />
    </svg>
  );
}

function AppleMark() {
  return (
    <svg width="24" height="28" viewBox="0 0 384 512" fill="currentColor" aria-hidden>
      <path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z" />
    </svg>
  );
}

// Google Play and App Store badges, on /download and in the footer
export function StoreBadges({ compact }: { compact?: boolean }) {
  return (
    <div className={`flex flex-wrap ${compact ? "gap-2" : "gap-3"}`}>
      <StoreBadge href={PLAY_STORE_URL} small="Get it on" store="Google Play" logo={<PlayLogo />} compact={compact} />
      <StoreBadge href={APP_STORE_URL} small="Download on the" store="App Store" logo={<AppleMark />} compact={compact} />
    </div>
  );
}

export function Footer() {
  return (
    <footer className="border-t border-zinc-200 bg-tm-card">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1.4fr_repeat(3,1fr)] lg:px-8">
        <div>
          <Wordmark />
          <p className="mt-4 max-w-xs text-sm leading-6 text-zinc-500">
            Channels, messages, meetings and shared canvases for teams that want to move faster together.
          </p>
          <div className="mt-5">
            <StoreBadges compact />
          </div>
        </div>
        {footer.map(([title, links]) => (
          <div key={title}>
            <h3 className="text-sm font-semibold text-zinc-900">{title}</h3>
            <ul className="mt-4 space-y-3 text-sm text-zinc-600">
              {links.map(([label, href]) => (
                <li key={label}>
                  <Link href={href} className="transition hover:text-tm-blue">
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-zinc-100">
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-6 text-xs text-zinc-500 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <span>© 2026 WorkChime LLC. All rights reserved.</span>
          <nav className="flex gap-5">
            <Link href="/privacy" className="transition hover:text-tm-blue">Privacy</Link>
            <Link href="/terms" className="transition hover:text-tm-blue">Terms</Link>
            <Link href="/delete-account" className="transition hover:text-tm-blue">Delete account</Link>
            <Link href="/contact" className="transition hover:text-tm-blue">Contact</Link>
            {STATUS_URL && <a href={STATUS_URL} className="transition hover:text-tm-blue">Status</a>}
          </nav>
        </div>
      </div>
    </footer>
  );
}

// Section heading used across the site
export function Eyebrow({ children, light }: { children: React.ReactNode; light?: boolean }) {
  return <p className={`text-sm font-semibold tracking-wide uppercase ${light ? "text-tm-green" : "text-tm-blue"}`}>{children}</p>;
}

export function FeatureIcon({ name, tone = "blue" }: { name: IconName; tone?: "blue" | "green" | "navy" }) {
  const tones = { blue: "bg-tm-blue-light text-tm-blue", green: "bg-tm-indigo/10 text-tm-indigo", navy: "bg-white/10 text-white" };
  return (
    <span className={`inline-flex h-11 w-11 items-center justify-center rounded-xl ${tones[tone]}`}>
      <Icon name={name} size={22} />
    </span>
  );
}

export function Check({ children, light }: { children: React.ReactNode; light?: boolean }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-tm-green/15 text-tm-green">
        <Icon name="check" size={13} />
      </span>
      <span className={light ? "text-white/80" : "text-zinc-600"}>{children}</span>
    </li>
  );
}

// Closing call to action shared by every page
export function CtaBand() {
  return (
    <section className="px-4 py-20 sm:px-6 lg:px-8">
      <div className="relative mx-auto max-w-7xl overflow-hidden rounded-3xl px-6 py-16 text-center sm:px-12" style={{ background: NAVY }}>
        <div className="pointer-events-none absolute -top-24 -left-24 h-72 w-72 rounded-full bg-tm-blue/40 blur-3xl" />
        <div className="pointer-events-none absolute -right-20 -bottom-28 h-72 w-72 rounded-full bg-tm-green/30 blur-3xl" />
        <div className="relative">
          <h2 className="mx-auto max-w-2xl text-3xl font-bold tracking-tight text-white sm:text-5xl">Bring your team together on {APP_NAME}</h2>
          <p className="mx-auto mt-5 max-w-xl text-lg text-white/70">Create a company workspace in a minute, invite your teammates with a link, and start talking.</p>
          <div className="mt-9 flex flex-col justify-center gap-3 sm:flex-row">
            <Link href={SIGN_UP} className={`group ${btnAccent}`}>
              Get started <ForwardArrow />
            </Link>
            <Link href="/download" className={btnOutlineLight}>
              <Icon name="download" size={18} />
              Download the app
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
