"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { supabase, forgetWorkspaceChoice } from "@/lib/supabase";
import { Logo, btn, input } from "./ui";
import { ForwardArrow } from "./icons";
import { useCaptcha } from "@/lib/turnstile";
import { APP_NAME } from "@/lib/brand";
import { appHref, domainHref } from "@/lib/domains";

type Mode = "signin" | "signup";

const copy: Record<Mode, { title: string; subtitle: string; submit: string }> = {
  signin: { title: "Sign in to your workspace", subtitle: "We'll email you a code to sign in. No password needed.", submit: "Continue" },
  signup: { title: "Create your account", subtitle: "We suggest using the email address you use at work.", submit: "Continue" },
};

// Digits in the emailed code. Must match the Supabase Email provider's OTP length (supabase/config.toml otp_length
// locally; Authentication > Providers > Email on the hosted project), or no code can be entered. 6 to 10.
const CODE_LENGTH = Math.min(10, Math.max(6, Number(process.env.NEXT_PUBLIC_AUTH_CODE_LENGTH) || 6));

// How long before another code can be requested; Supabase refuses sooner sends anyway (Auth > Rate limits)
const RESEND_SECONDS = 60;

// An old confirmation or reset link (sent before sign-in moved to codes) that failed comes back with the reason in the URL hash
function linkError() {
  if (typeof window === "undefined") return null;
  const text = new URLSearchParams(window.location.hash.slice(1)).get("error_description");
  return text ? { error: true, text: `${text.replace(/\+/g, " ")}. Sign in with a code instead.` } : null;
}

// Supabase's wording for the two failures people actually hit, in plain words
function codeError(message: string) {
  if (/expired|invalid|otp/i.test(message)) return "That code is wrong or has expired. Check the latest email, or send a new code.";
  if (/rate|too many|security purposes/i.test(message)) return "Too many attempts. Wait a minute, then try again.";
  if (/captcha/i.test(message)) return "We couldn't check that you're human. Try again.";
  return message;
}

// Desktop app: signing in (or up) happens in the browser at app/desktop-auth, which sends back a one-time token
// through a workchime:// link that desktop/main.js holds for takeAuth()
export function DesktopSignIn() {
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const take = async () => {
      const tokenHash = await window.workchime?.takeAuth?.();
      if (!tokenHash) return;
      setWaiting(true);
      forgetWorkspaceChoice();
      const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "magiclink" });
      if (!error) return;
      setError(`${error.message}. Try signing in again.`);
      setWaiting(false);
    };
    take();
    return window.workchime?.onAuth?.(take);
  }, []);

  return (
    <div className="tm-screen flex flex-col items-center justify-center-safe bg-tm-card px-4 py-12 text-center">
      <Logo height={60} />
      <h1 className="mt-8 text-3xl font-bold">Welcome to {APP_NAME}</h1>
      <p className="mt-2 max-w-sm text-sm text-zinc-500">
        {waiting ? "Finish signing in in your browser, then come back here." : "We'll open your browser so you can sign in or create an account."}
      </p>
      <button
        className={`${btn} mt-8 w-full max-w-sm py-2.5`}
        onClick={() => {
          setError("");
          setWaiting(true);
          window.workchime?.signIn?.();
        }}
      >
        {waiting ? "Open the browser again" : "Sign in with your browser"}
      </button>
      {error && <p className="mt-3 max-w-sm text-sm text-red-600">{error}</p>}
    </div>
  );
}

// Passwordless: an email address, then the 6-digit code Supabase emails to it (supabase/templates). Signing up is the
// same, except that it may create the account; signing in never does.
// redirectTo: the page the form is on when it isn't the app (app/desktop-auth); it hides "Back to home"
// signup: open on "Create an account" (the public site's Get started buttons)
export default function Auth({ redirectTo, signup }: { redirectTo?: string; signup?: boolean }) {
  const [mode, setMode] = useState<Mode>(signup ? "signup" : "signin");
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ error?: boolean; text: string; toSignup?: boolean } | null>(linkError);
  // The bot check before each code is sent (lib/turnstile)
  const { box: captchaBox, token: checkHuman } = useCaptcha();
  // Seconds until "Send a new code" works again
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  function switchMode(m: Mode) {
    setMode(m);
    setStep("email");
    setCode("");
    setMsg(null);
  }

  async function sendCode(m: Mode = mode) {
    setMsg(null);
    setBusy(true);
    const address = email.trim().toLowerCase();
    let captchaToken: string | undefined;
    try {
      captchaToken = await checkHuman();
    } catch {
      setBusy(false);
      return setMsg({ error: true, text: codeError("captcha") });
    }
    const { error } = await supabase.auth.signInWithOtp({
      email: address,
      options: { shouldCreateUser: m === "signup", emailRedirectTo: redirectTo ?? appHref("/"), captchaToken },
    });
    setBusy(false);
    if (error) {
      // Signing in with an address that has no account: offer to create one with it, the address kept
      if (m === "signin" && /signups? not allowed|not found/i.test(error.message))
        return setMsg({ error: true, text: `There's no ${APP_NAME} account for ${address} yet.`, toSignup: true });
      return setMsg({ error: true, text: codeError(error.message) });
    }
    setEmail(address);
    // A second code on the code screen: say so, since the screen itself doesn't change
    if (step === "code") setMsg({ text: "We sent you a new code." });
    setStep("code");
    setCode("");
    setWait(RESEND_SECONDS);
  }

  // Runs as soon as the last digit is in (typed or pasted); a wrong code empties the boxes for another try
  async function verify(token: string) {
    if (busy) return;
    setMsg(null);
    setBusy(true);
    // A fresh sign-in starts at the workspace picker (when there are several)
    forgetWorkspaceChoice();
    const { error } = await supabase.auth.verifyOtp({ email, token, type: "email" });
    // On success the session arrives through onAuthStateChange and the page moves on
    setBusy(false);
    if (error) {
      setMsg({ error: true, text: codeError(error.message) });
      setCode("");
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!busy) sendCode();
  }

  // A way back to the public site, for browsers only: the desktop app and the installed home-screen app are just the app,
  // and the desktop/mobile sign-in page (app/desktop-auth, the only caller with redirectTo) shouldn't be left halfway
  const siteUrl = domainHref("site", "/");
  const toSite = !redirectTo && !window.workchime && !window.matchMedia("(display-mode: standalone)").matches;

  return (
    <div className="tm-screen relative flex flex-col items-center justify-center-safe bg-tm-card px-4 pt-[max(4.5rem,calc(env(safe-area-inset-top)+3.5rem))] pb-[max(3rem,env(safe-area-inset-bottom))] sm:pt-20 sm:pb-12">
      {toSite && (
        <Link href={siteUrl} className="absolute top-[max(1rem,env(safe-area-inset-top))] left-4 flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-zinc-500 transition hover:bg-tm-surface hover:text-zinc-900 sm:top-6 sm:left-6">
          <span aria-hidden>←</span> Back to home
        </Link>
      )}
      {toSite ? (
        <Link href={siteUrl} aria-label={`${APP_NAME} home`} className="rounded-xl transition hover:opacity-80">
          <Logo height={60} />
        </Link>
      ) : (
        <Logo height={60} />
      )}
      {step === "code" ? (
        <div className="mt-8 flex w-full max-w-xl flex-col items-center text-center">
          <h1 className="text-3xl font-bold sm:text-4xl">We emailed you a code</h1>
          <p className="mt-3 max-w-lg text-zinc-600">
            We&apos;ve sent an email to <b className="text-zinc-900">{email}</b>. Enter the code here to continue. If you can&apos;t see the email, check your spam or junk folder.
          </p>
          <CodeBoxes value={code} onChange={(v) => (setCode(v), setMsg(null))} onComplete={verify} disabled={busy} invalid={!!msg?.error && !code} />
          <p className="mt-3 h-5 text-sm" role={msg?.error ? "alert" : "status"}>
            {busy ? <span className="text-zinc-500">Checking…</span> : msg && <span className={msg.error ? "text-red-600" : "text-tm-green"}>{msg.text}</span>}
          </p>
          <div className="mt-4 flex items-center gap-8 text-sm text-zinc-600">
            <a href="https://mail.google.com/mail/u/0/#search/Workchime+code" target="_blank" rel="noreferrer" className="flex items-center gap-2 hover:text-zinc-900 hover:underline">
              <GmailMark /> Open Gmail
            </a>
            <a href="https://outlook.office.com/mail/" target="_blank" rel="noreferrer" className="flex items-center gap-2 hover:text-zinc-900 hover:underline">
              <OutlookMark /> Open Outlook
            </a>
          </div>
          <p className="mt-10 text-sm text-zinc-700">
            Can&apos;t find your code?{" "}
            <button type="button" className="text-tm-blue hover:underline disabled:text-zinc-400 disabled:no-underline" disabled={busy || wait > 0} onClick={() => sendCode()}>
              {wait > 0 ? `Request a new code in ${wait}s` : "Request a new code."}
            </button>
          </p>
          <p className="mt-3 text-sm text-zinc-700">
            Wrong email?{" "}
            <button type="button" className="text-tm-blue hover:underline" onClick={() => (setStep("email"), setCode(""), setMsg(null))}>
              Use a different one
            </button>
          </p>
        </div>
      ) : (
        <>
          <h1 className="mt-8 text-center text-3xl font-bold">{copy[mode].title}</h1>
          <p className="mt-2 max-w-sm text-center text-sm text-zinc-500">{copy[mode].subtitle}</p>
          <form onSubmit={submit} className="mt-8 w-full max-w-sm space-y-3">
            <input
              className={input}
              type="email"
              placeholder="name@work-email.com"
              autoComplete="email"
              autoFocus
              value={email}
              onChange={(e) => (setEmail(e.target.value), setMsg(null))}
              required
            />
            <button className={`${btn} $group inline-flex items-center justify-center gap-2 w-full py-2.5`} disabled={busy}>
              {busy ? "Please wait…" : <>{copy[mode].submit} <ForwardArrow /></>}
            </button>
            {msg && <p className={`text-sm ${msg.error ? "text-red-600" : "text-tm-green"}`} role={msg.error ? "alert" : "status"}>{msg.text}</p>}
            {msg?.toSignup && (
              <button type="button" className="text-sm font-semibold text-tm-blue hover:underline disabled:opacity-50" disabled={busy} onClick={() => (setMode("signup"), sendCode("signup"))}>
                Create an account with this email
              </button>
            )}
          </form>
        </>
      )}
      {/* Turnstile's widget: invisible unless Cloudflare asks for a tick. Outside the steps, so it survives the move to
          the code screen, where "Request a new code" needs a fresh check too */}
      <div ref={captchaBox} className="mt-4 empty:hidden" />
      {step === "email" && (
      <p className="mt-6 text-sm text-zinc-500">
        {mode === "signin" ? `New to ${APP_NAME}? ` : "Already have an account? "}
        <button className="font-semibold text-tm-blue hover:underline" onClick={() => switchMode(mode === "signin" ? "signup" : "signin")}>
          {mode === "signin" ? "Create an account" : "Sign in"}
        </button>
      </p>
      )}
    </div>
  );
}

// One box per digit, in two halves. Typing moves on, Backspace moves back, arrows move between boxes, and pasting the
// whole code (or the phone's one-time-code autofill into the first box) fills them all. Styled like the app's fields:
// rounded tiles on the muted surface, a blue ring on the focused one, a blue tint once filled, red after a wrong code.
// The tiles share the row's width (up to 3.5rem each), so 8 of them fit a phone.
function CodeBoxes({ value, onChange, onComplete, disabled, invalid }: { value: string; onChange: (v: string) => void; onComplete: (v: string) => void; disabled?: boolean; invalid?: boolean }) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = Array.from({ length: CODE_LENGTH }, (_, i) => value[i] ?? "");
  const focus = (i: number) => refs.current[Math.max(0, Math.min(CODE_LENGTH - 1, i))]?.focus();
  // Back to the first box when the code is cleared (a wrong code, or a new one requested)
  useEffect(() => {
    if (!value) focus(0);
  }, [value]);

  // Puts `text` in from box i on; the code is complete when every box has a digit
  const fill = (i: number, text: string) => {
    const typed = text.replace(/\D/g, "");
    if (!typed) return;
    const next = (value.slice(0, i).padEnd(i, " ") + typed).slice(0, CODE_LENGTH).replace(/ /g, "");
    onChange(next);
    if (next.length === CODE_LENGTH) {
      refs.current[CODE_LENGTH - 1]?.blur();
      onComplete(next);
    } else focus(i + typed.length);
  };

  const box = (i: number) => (
    <input
      key={i}
      ref={(el) => {
        refs.current[i] = el;
      }}
      value={digits[i]}
      disabled={disabled}
      inputMode="numeric"
      autoComplete={i === 0 ? "one-time-code" : "off"}
      autoFocus={i === 0}
      aria-label={`Digit ${i + 1} of ${CODE_LENGTH}`}
      // Wide enough for an autofilled or pasted code to land in the first box before it's spread out
      maxLength={i === 0 ? CODE_LENGTH : 1}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        const v = e.target.value;
        if (!v) return onChange(value.slice(0, i) + value.slice(i + 1));
        fill(i, v.length > 1 ? (v.length >= CODE_LENGTH ? v : v.replace(digits[i], "")) : v);
      }}
      onPaste={(e) => {
        e.preventDefault();
        fill(i, e.clipboardData.getData("text"));
      }}
      onKeyDown={(e) => {
        if (e.key === "Backspace" && !digits[i] && i > 0) {
          e.preventDefault();
          onChange(value.slice(0, i - 1));
          focus(i - 1);
        } else if (e.key === "ArrowLeft") focus(i - 1);
        else if (e.key === "ArrowRight") focus(i + 1);
      }}
      className={`aspect-[4/5] w-full max-w-14 min-w-0 flex-1 rounded-xl border-2 text-center text-2xl font-bold text-tm-ink caret-tm-blue outline-none transition focus:border-tm-blue focus:bg-tm-card focus:ring-4 focus:ring-tm-blue/15 disabled:opacity-60 sm:text-3xl ${
        invalid ? "border-red-400 bg-red-500/10" : digits[i] ? "border-tm-blue/40 bg-tm-blue-light" : "border-tm-line-strong bg-tm-surface"
      }`}
    />
  );
  const half = Math.ceil(CODE_LENGTH / 2);
  return (
    <div className="mt-8 flex w-full max-w-lg items-center justify-center gap-2 sm:gap-3">
      <div className="flex min-w-0 flex-1 justify-end gap-1.5 sm:gap-2">{digits.slice(0, half).map((_, i) => box(i))}</div>
      <span className="h-1 w-3 shrink-0 rounded-full bg-tm-line-strong" aria-hidden />
      <div className="flex min-w-0 flex-1 justify-start gap-1.5 sm:gap-2">{digits.slice(half).map((_, i) => box(i + half))}</div>
    </div>
  );
}

// Small stand-ins for the two mail services' marks, beside their links
const GmailMark = () => (
  <svg width="22" height="16" viewBox="0 0 22 16" aria-hidden>
    <path d="M1.5 2.5v12h4V7l5.5 4 5.5-4v7.5h4v-12l-2-1.5L11 7 3.5 1z" fill="#EA4335" />
  </svg>
);
const OutlookMark = () => (
  <svg width="22" height="20" viewBox="0 0 22 20" aria-hidden>
    <rect x="8" y="4" width="13" height="11" rx="1" fill="#28A8EA" />
    <path d="M8 5l6.5 5L21 5" fill="none" stroke="#fff" strokeWidth="1.4" />
    <rect x="1" y="2" width="11" height="15" rx="1.5" fill="#0364B8" />
    <ellipse cx="6.5" cy="9.5" rx="2.6" ry="3.4" fill="none" stroke="#fff" strokeWidth="1.6" />
  </svg>
);
