"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { supabase, forgetWorkspaceChoice } from "@/lib/supabase";
import { Logo, btn, input } from "./ui";
import { ForwardArrow } from "./icons";
import { CaptchaError, useCaptcha } from "@/lib/turnstile";
import { APP_NAME } from "@/lib/brand";
import { appHref, domainHref } from "@/lib/domains";
import { SSO, SSO_NAME, signInWith, type SsoProvider } from "@/lib/sso";

type Mode = "signin" | "signup";

const copy: Record<Mode, { title: string; subtitle: string; submit: string }> = {
  signin: { title: "Sign in to your workspace", subtitle: "We'll email you a code to sign in.", submit: "Continue" },
  signup: { title: "Create your account", subtitle: "We suggest using the email address you use at work.", submit: "Continue" },
};

// Digits in the emailed code. Must match the Supabase Email provider's OTP length (supabase/config.toml otp_length
// locally; Authentication > Providers > Email on the hosted project), or no code can be entered. 6 to 10.
const CODE_LENGTH = Math.min(10, Math.max(6, Number(process.env.NEXT_PUBLIC_AUTH_CODE_LENGTH) || 6));

// "Continue with Apple" shows once Apple is set up in Supabase (docs/authentication.md); before that it could only fail
const APPLE_SIGN_IN = process.env.NEXT_PUBLIC_APPLE_SIGN_IN === "1";

// The App Store and Google Play reviewers' demo account. They can't read its email, so this one address signs in with a
// password (Supabase checks it and limits the tries) instead of a code. Unset = no such account.
const REVIEW_EMAIL = process.env.NEXT_PUBLIC_REVIEW_EMAIL?.trim().toLowerCase();

// Set in this tab while the person is away at Apple. app/desktop-auth reads it to tell someone who just signed in from
// someone whose browser was signed in already.
const APPLE_KEY = "tm-apple-sign-in";
export function takeAppleReturn() {
  try {
    const was = sessionStorage.getItem(APPLE_KEY) === "1";
    sessionStorage.removeItem(APPLE_KEY);
    return was;
  } catch {
    return false;
  }
}

// How long before another code can be requested; Supabase refuses sooner sends anyway (Auth > Rate limits)
const RESEND_SECONDS = 60;

// An old confirmation or reset link (sent before sign-in moved to codes) or an Apple sign-in that failed comes back with
// the reason in the URL hash. When Supabase can't tell which sign-in it was (left open too long), it's in the query instead.
function linkError() {
  if (typeof window === "undefined") return null;
  const fromHash = new URLSearchParams(window.location.hash.slice(1));
  const hash = fromHash.has("error_description") ? fromHash : new URLSearchParams(window.location.search);
  // Cancelled on Apple's page: they know, so no error
  if (hash.get("error") === "user_cancelled_authorize") return null;
  if (hash.get("error") === "access_denied" && !hash.get("error_code")?.startsWith("otp")) return null;
  const text = hash.get("error_description");
  if (!text) return null;
  if (hash.get("error_code") === "bad_oauth_state") return { error: true, text: "That sign-in took too long and expired. Try again, or use your email." };
  if (/external code/i.test(text)) return { error: true, text: "That sign-in didn't work. Try again, or use your email." };
  return { error: true, text: `${text.replace(/\+/g, " ")}. Sign in with a code instead.` };
}

const captchaFailed = (code: string) => `We couldn't check that you're human. Try again. (Code: ${code})`;

// Supabase's wording for the two failures people actually hit, in plain words
function codeError(message: string) {
  // Supabase turned down a token the page did get. First, as its wording has "invalid" in it too
  if (/captcha/i.test(message)) return captchaFailed("refused");
  if (/expired|invalid|otp/i.test(message)) return "That code is wrong or has expired. Check the latest email, or send a new code.";
  if (/rate|too many|security purposes/i.test(message)) return "Too many attempts. Wait a minute, then try again.";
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
      // A Google or Microsoft sign-in in the browser counts for this app too (workspaces can require one)
      if (!error) return void supabase.rpc("claim_sign_in", { p_token: tokenHash }).then(() => window.dispatchEvent(new Event("focus")));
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
  const [step, setStep] = useState<"email" | "code" | "password">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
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
    } catch (e) {
      setBusy(false);
      return setMsg({ error: true, text: captchaFailed(e instanceof CaptchaError ? e.code : "unknown") });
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

  // Leaves for Apple's page and comes back to this one with a session. Unlike the emailed code, it creates the account
  // when there isn't one, in either mode: only Apple knows the address until then.
  async function continueWith(provider: "apple" | SsoProvider) {
    const name = provider === "apple" ? "Apple" : SSO_NAME[provider];
    setMsg(null);
    setBusy(true);
    forgetWorkspaceChoice();
    try {
      sessionStorage.setItem(APPLE_KEY, "1");
    } catch {}
    const back = redirectTo ?? appHref("/");
    const { error } = provider === "apple" ? await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: back } }) : await signInWith(provider, back);
    if (!error) return;
    takeAppleReturn();
    setBusy(false);
    setMsg({ error: true, text: `Couldn't open ${name} sign-in. Try again, or use your email.` });
  }
  // The browser's Back button can restore this page as it was left, still busy
  useEffect(() => {
    const back = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      takeAppleReturn();
      setBusy(false);
    };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, []);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (step === "password") signInWithPassword();
    else if (REVIEW_EMAIL && email.trim().toLowerCase() === REVIEW_EMAIL) {
      setMsg(null);
      setStep("password");
    } else sendCode();
  }

  // The reviewers' account only (REVIEW_EMAIL)
  async function signInWithPassword() {
    setMsg(null);
    setBusy(true);
    let captchaToken: string | undefined;
    try {
      captchaToken = await checkHuman();
    } catch (e) {
      setBusy(false);
      return setMsg({ error: true, text: captchaFailed(e instanceof CaptchaError ? e.code : "unknown") });
    }
    forgetWorkspaceChoice();
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password, options: { captchaToken } });
    setBusy(false);
    if (error) setMsg({ error: true, text: /credentials/i.test(error.message) ? "That password is wrong." : codeError(error.message) });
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
              onChange={(e) => (setEmail(e.target.value), setStep("email"), setMsg(null))}
              required
            />
            {step === "password" && (
              <input
                className={input}
                type="password"
                placeholder="Password"
                aria-label="Password"
                autoComplete="current-password"
                autoFocus
                value={password}
                onChange={(e) => (setPassword(e.target.value), setMsg(null))}
                required
              />
            )}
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
          {(APPLE_SIGN_IN || SSO.length > 0) && (
            <div className="mt-5 w-full max-w-sm">
              <div className="flex items-center gap-3 text-xs text-zinc-500">
                <span className="h-px flex-1 bg-tm-line" aria-hidden /> or <span className="h-px flex-1 bg-tm-line" aria-hidden />
              </div>
              {SSO.map((p) => (
                <button
                  key={p}
                  type="button"
                  className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl border border-tm-line bg-tm-card px-4 py-2.5 text-sm font-semibold transition hover:bg-tm-surface active:scale-[0.98] disabled:opacity-50 [&+button]:mt-3"
                  disabled={busy}
                  onClick={() => continueWith(p)}
                >
                  {p === "google" ? <GoogleMark /> : <MicrosoftMark />} Continue with {SSO_NAME[p]}
                </button>
              ))}
              {/* Apple allows its button in black or white only, so not the app's blue */}
              {APPLE_SIGN_IN && <button
                type="button"
                className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl border border-black bg-black px-4 py-2.5 text-sm font-semibold text-white transition hover:opacity-85 active:scale-[0.98] disabled:opacity-50"
                disabled={busy}
                onClick={() => continueWith("apple")}
              >
                <AppleMark /> Continue with Apple
              </button>}
            </div>
          )}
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

// One tile per digit, in two halves, drawn under a single see-through input that covers them all. One input, not one per
// digit: iOS Safari scrolls the page on every focus change, so moving focus from box to box made the whole screen jump
// with each digit typed. Typing adds at the end, Backspace removes the last digit, and pasting the whole code (or the
// phone's one-time-code autofill) fills every tile. Styled like the app's fields: rounded tiles on the muted surface, a
// blue ring on the next one to fill, a blue tint once filled, red after a wrong code.
// The tiles share the row's width (up to 3.5rem each), so 8 of them fit a phone.
function CodeBoxes({ value, onChange, onComplete, disabled, invalid }: { value: string; onChange: (v: string) => void; onComplete: (v: string) => void; disabled?: boolean; invalid?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const digits = Array.from({ length: CODE_LENGTH }, (_, i) => value[i] ?? "");
  // Ready for typing when the code is cleared (a wrong code, or a new one requested)
  useEffect(() => {
    if (!value) ref.current?.focus();
  }, [value]);

  const fill = (text: string) => {
    const next = text.replace(/\D/g, "").slice(0, CODE_LENGTH);
    if (next === value) return;
    onChange(next);
    if (next.length === CODE_LENGTH) {
      ref.current?.blur();
      onComplete(next);
    }
  };

  const active = Math.min(value.length, CODE_LENGTH - 1);
  const tile = (i: number) => (
    <div
      key={i}
      className={`flex aspect-[4/5] w-full max-w-14 min-w-0 flex-1 items-center justify-center rounded-xl border-2 text-2xl font-bold text-tm-ink transition sm:text-3xl ${disabled ? "opacity-60" : ""} ${
        invalid ? "border-red-400 bg-red-500/10" : digits[i] ? "border-tm-blue/40 bg-tm-blue-light" : "border-tm-line-strong bg-tm-surface"
      } ${i === active ? "group-focus-within:border-tm-blue group-focus-within:bg-tm-card group-focus-within:ring-4 group-focus-within:ring-tm-blue/15" : ""}`}
    >
      {digits[i] || (i === active && <span className="hidden h-[1em] w-0.5 rounded-full bg-tm-blue group-focus-within:block motion-safe:animate-pulse" />)}
    </div>
  );
  const half = Math.ceil(CODE_LENGTH / 2);
  return (
    <div className="group relative mt-8 w-full max-w-lg">
      <div className="flex items-center justify-center gap-2 sm:gap-3" aria-hidden>
        <div className="flex min-w-0 flex-1 justify-end gap-1.5 sm:gap-2">{digits.slice(0, half).map((_, i) => tile(i))}</div>
        <span className="h-1 w-3 shrink-0 rounded-full bg-tm-line-strong" />
        <div className="flex min-w-0 flex-1 justify-start gap-1.5 sm:gap-2">{digits.slice(half).map((_, i) => tile(i + half))}</div>
      </div>
      {/* See-through by color, not opacity: iOS offers no Paste on an input with opacity 0. No maxLength, which would cut
          a code pasted with spaces in it before they're taken out */}
      <input
        ref={ref}
        value={value}
        disabled={disabled}
        inputMode="numeric"
        autoComplete="one-time-code"
        autoFocus
        aria-label={`${CODE_LENGTH}-digit code`}
        aria-invalid={invalid}
        onChange={(e) => fill(e.target.value)}
        onPaste={(e) => {
          // A whole code replaces what was typed so far; part of one is added to it as usual
          const pasted = e.clipboardData.getData("text").replace(/\D/g, "");
          if (pasted.length < CODE_LENGTH) return;
          e.preventDefault();
          fill(pasted);
        }}
        // The caret can't be seen, so it stays after the last digit wherever the tiles are tapped
        onSelect={(e) => {
          const el = e.currentTarget;
          if (el.selectionStart === el.selectionEnd && el.selectionEnd !== el.value.length) el.setSelectionRange(el.value.length, el.value.length);
        }}
        className="absolute inset-0 h-full w-full cursor-text appearance-none border-0 bg-transparent p-0 text-base text-transparent caret-transparent outline-none selection:bg-transparent selection:text-transparent autofill:opacity-0"
      />
    </div>
  );
}

const GoogleMark = () => (
  <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden>
    <path fill="#EA4335" d="M24 9.5c3.5 0 6.7 1.2 9.2 3.6l6.9-6.9C35.9 2.4 30.5 0 24 0 14.6 0 6.5 5.4 2.6 13.2l8 6.2C12.5 13.7 17.7 9.5 24 9.5z" />
    <path fill="#4285F4" d="M47 24.6c0-1.6-.2-3.1-.4-4.6H24v9h12.9c-.6 3-2.3 5.5-4.8 7.2l7.7 6C44.4 38 47 32 47 24.6z" />
    <path fill="#FBBC05" d="M10.5 28.6a14.500 14.500 0 0 1 0-9.200l-8-6.200a24 24 0 0 0 0 21.600z" />
    <path fill="#34A853" d="M24 48c6.500 0 11.900-2.100 15.900-5.800l-7.700-6c-2.200 1.500-4.900 2.300-8.200 2.300-6.300 0-11.500-4.200-13.400-9.900l-8 6.200C6.500 42.600 14.600 48 24 48z" />
  </svg>
);
const MicrosoftMark = () => (
  <svg width="16" height="16" viewBox="0 0 21 21" aria-hidden>
    <path fill="#f25022" d="M0 0h10v10H0z" />
    <path fill="#7fba00" d="M11 0h10v10H11z" />
    <path fill="#00a4ef" d="M0 11h10v10H0z" />
    <path fill="#ffb900" d="M11 11h10v10H11z" />
  </svg>
);
const AppleMark = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
  </svg>
);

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
