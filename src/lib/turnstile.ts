"use client";

import { useCallback, useEffect, useRef } from "react";

// Cloudflare Turnstile, the bot check before an email code is sent (sign-in and sign-up, on the web and in the
// desktop/mobile sign-in page, which is the same page). Supabase enforces it: with captcha protection on
// (Authentication > Attack Protection), signInWithOtp without a valid token is refused, so a bot can't skip it by calling
// Supabase directly. Off when NEXT_PUBLIC_TURNSTILE_SITE_KEY is unset (local development).
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
export const captchaEnabled = !!SITE_KEY;

type Turnstile = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

// Why a check failed: Cloudflare's error code (developers.cloudflare.com/turnstile/troubleshooting/client-side-errors),
// or one of ours ("load", "timeout", "expired"). The form shows it, since it's the only clue from someone's phone.
export class CaptchaError extends Error {
  constructor(readonly code: string) {
    super(`captcha failed: ${code}`);
  }
}

// A check often fails once and passes the next time, mostly on phones, so a failure is retried before the person sees it
const TRIES = 3;
// For a check that never answers. Doesn't apply while the person has a box to tick.
const TRY_MS = 20_000;

let script: Promise<Turnstile> | null = null;
function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  script ??= new Promise<Turnstile>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    const failed = () => {
      script = null;
      reject(new CaptchaError("load"));
    };
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : failed());
    s.onerror = failed;
    document.head.appendChild(s);
  });
  return script;
}

// The widget lives in `box` (put it somewhere that stays mounted). It stays invisible unless Cloudflare wants the
// person to tick a box ("interaction-only"). token() runs a fresh check and resolves with its single-use token, or
// undefined when captcha is off; it rejects with a CaptchaError when every try failed.
export function useCaptcha() {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);

  const clear = useCallback(() => {
    if (widget.current) window.turnstile?.remove(widget.current);
    widget.current = null;
  }, []);

  useEffect(() => {
    if (!SITE_KEY) return;
    // Loaded with the form, so the first check doesn't wait for the script
    loadTurnstile().catch(() => {});
    return clear;
  }, [clear]);

  const token = useCallback(async (): Promise<string | undefined> => {
    if (!SITE_KEY) return undefined;
    // One check in a widget of its own: tokens are single use, and a failed widget isn't reused
    const check = async () => {
      const ts = await loadTurnstile();
      clear();
      const el = box.current;
      if (!el) throw new CaptchaError("closed");
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await new Promise<string>((resolve, reject) => {
          const fail = (code: string) => reject(new CaptchaError(code));
          timer = setTimeout(() => fail("timeout"), TRY_MS);
          widget.current = ts.render(el, {
            sitekey: SITE_KEY,
            appearance: "interaction-only",
            // Retried below instead
            retry: "never",
            callback: resolve,
            "before-interactive-callback": () => clearTimeout(timer),
            // true: handled here, so Cloudflare doesn't log it too
            "error-callback": (code?: string) => (fail(String(code ?? "unknown")), true),
            "expired-callback": () => fail("expired"),
            "timeout-callback": () => fail("expired"),
          });
        });
      } finally {
        clearTimeout(timer);
      }
    };
    for (let tried = 1; ; tried++) {
      try {
        return await check();
      } catch (e) {
        if (tried >= TRIES || !box.current) throw e;
        await new Promise((r) => setTimeout(r, 500 * tried));
      }
    }
  }, [clear]);

  return { box, token };
}
