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
  execute: (id: string) => void;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let script: Promise<Turnstile> | null = null;
function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  script ??= new Promise<Turnstile>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile didn't load")));
    s.onerror = () => {
      script = null;
      reject(new Error("Turnstile didn't load"));
    };
    document.head.appendChild(s);
  });
  return script;
}

// The widget lives in `box` (put it somewhere that stays mounted). It stays invisible unless Cloudflare wants the
// person to tick a box ("interaction-only"). token() runs a fresh check and resolves with its single-use token, or
// undefined when captcha is off; it rejects when the check fails or the script can't load.
export function useCaptcha() {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const pending = useRef<{ resolve: (t: string) => void; reject: (e: Error) => void } | null>(null);

  useEffect(() => {
    if (!SITE_KEY) return;
    // Loaded with the form, so the first check doesn't wait for the script
    loadTurnstile().catch(() => {});
    return () => {
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, []);

  const token = useCallback(async (): Promise<string | undefined> => {
    if (!SITE_KEY) return undefined;
    const ts = await loadTurnstile();
    if (!box.current) throw new Error("Captcha isn't ready");
    widget.current ??= ts.render(box.current, {
      sitekey: SITE_KEY,
      execution: "execute",
      appearance: "interaction-only",
      callback: (t: string) => pending.current?.resolve(t),
      "error-callback": () => pending.current?.reject(new Error("captcha failed")),
      "expired-callback": () => pending.current?.reject(new Error("captcha expired")),
      "timeout-callback": () => pending.current?.reject(new Error("captcha expired")),
    });
    const id = widget.current;
    pending.current?.reject(new Error("captcha replaced"));
    const result = new Promise<string>((resolve, reject) => (pending.current = { resolve, reject }));
    // Tokens are single use: every code request gets a fresh check
    ts.reset(id);
    ts.execute(id);
    try {
      return await result;
    } finally {
      pending.current = null;
    }
  }, []);

  return { box, token };
}
