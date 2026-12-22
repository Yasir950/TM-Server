"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { EmailOtpType, Session } from "@supabase/supabase-js";
import { supabase, openedFromRecoveryLink } from "@/lib/supabase";
import Auth, { DesktopSignIn } from "@/components/Auth";
import { LoadingScreen } from "@/components/ui";
import { ChatProvider } from "@/components/chat/store";
import Chat from "@/components/chat/Chat";
import { getDomainSection, getDomainUrls, isAdminLocation } from "@/lib/domains";
import { useApplyTheme } from "@/lib/theme";

// The app's production URL is the app-domain root, rewritten internally to /app; locally it stays at /app.
// Signed-out visitors who just typed /app on an unconfigured/local host get the public site.
// Anything with a query or hash (sign-in/sign-up buttons, invites, message links, email callbacks),
// the desktop app and the installed home-screen app go straight to sign-in.
const showPublicSite = (hasQuery: boolean) => {
  const section = getDomainSection(window.location.host);
  return section !== "app" && section !== "admin" && !isAdminLocation(window.location) && !hasQuery && !window.location.hash && !window.workchime && !window.matchMedia("(display-mode: standalone)").matches;
};

// Cache Components keeps this page alive (hidden) after it sends a signed-out visitor to the site, so the query
// has to come from useSearchParams: coming back via a Sign in button (/?signin) then re-renders with the new
// query instead of replaying the old "no query, back to the site" redirect.
export default function Page() {
  return (
    <Suspense fallback={<LoadingScreen />}>
      <Home />
    </Suspense>
  );
}

function Home() {
  const router = useRouter();
  const params = useSearchParams();
  // Applied here, not in <Chat>: Chat unmounts while the app reloads (switching company, the access check after
  // sign-in), and its cleanup used to drop the dark theme, so the full-screen loader flashed white each time.
  // Leaving for the public site hides this page (Cache Components), which runs the cleanup and puts the site back
  // in light mode.
  useApplyTheme();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  // Opened from a reset email: ask for a new password before entering the app
  const [recovering, setRecovering] = useState(openedFromRecoveryLink);
  // Keyed by user, not access token: token refreshes and other session events don't re-run the check
  const [accessResult, setAccessResult] = useState<{ userId: string; error: string | null; transient?: boolean } | null>(null);
  // Failed checks (usually a network blip) retry on their own; this counts attempts and lets "Try again" force one
  const [accessAttempt, setAccessAttempt] = useState(0);

  // Confirmation and reset emails (supabase/templates) link straight here with ?token_hash=…&type=…, so the email
  // carries only the app's own domain; the app verifies the token itself instead of bouncing through supabase.co
  const [verifying, setVerifying] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).has("token_hash"));
  useEffect(() => {
    if (!verifying) return;
    const url = new URL(window.location.href);
    const tokenHash = url.searchParams.get("token_hash")!;
    const type = (url.searchParams.get("type") || "email") as EmailOtpType;
    url.searchParams.delete("token_hash");
    url.searchParams.delete("type");
    supabase.auth.verifyOtp({ token_hash: tokenHash, type }).then(({ error }) => {
      if (error) url.hash = `error_description=${encodeURIComponent(error.message)}`;
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
      // A reset first sets the new password here; finishRecovery then goes back to the desktop sign-in page if it started there
      if (!error && type === "recovery") {
        setRecovering(true);
        return setVerifying(false);
      }
      // Sign-up from the desktop app's browser page (app/desktop-auth) goes back there once confirmed
      const back = localStorage.getItem("tm-after-confirm");
      localStorage.removeItem("tm-after-confirm");
      if (!error && back && new URL(back, window.location.href).origin === window.location.origin) return window.location.replace(back);
      setVerifying(false);
    });
  }, [verifying]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((e, s) => {
      if (e === "PASSWORD_RECOVERY") setRecovering(true);
      if (e === "SIGNED_OUT") setRecovering(false);
      // The hourly token refresh (and the SIGNED_IN that tabs fire when they regain focus) is the same person: keep
      // the session object, so the app below doesn't re-render from the top or reset anything. The app reads
      // fresh tokens from supabase.auth.getSession() when it calls the API.
      setSession((prev) => (s && prev && prev.user.id === s.user.id && (e === "TOKEN_REFRESHED" || e === "SIGNED_IN") ? prev : s));
    });
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id ?? null;
  useEffect(() => {
    if (!userId) return;

    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const fail = (message: string, transient: boolean) => {
      if (!active) return;
      setAccessResult((prev) => (prev?.userId === userId && !prev.error && transient ? prev : { userId, error: message, transient }));
      if (!transient) return;
      // Back off 1s, 2s, 4s … up to 30s; coming back online retries at once
      retry = setTimeout(() => setAccessAttempt((n) => n + 1), Math.min(30_000, 1000 * 2 ** Math.min(accessAttempt, 5)));
    };
    supabase.rpc("is_super_admin").then(({ data, error }) => {
      if (!active) return;
      if (error) return fail(`Could not verify your account permissions: ${error.message}`, true);
      if (typeof data !== "boolean") return fail("Could not verify your account permissions: the server returned an invalid role.", true);

      const isSuperAdmin = data;
      const section = getDomainSection(window.location.host);
      const urls = getDomainUrls();
      const localAdmin = isAdminLocation(window.location);
      const isLocalhost = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname.toLowerCase());
      const destination = isSuperAdmin
        ? (urls.admin ?? (isLocalhost ? new URL("/admin", window.location.origin).toString() : null))
        : (urls.app ?? (isLocalhost ? new URL("/app", window.location.origin).toString() : null));
      const shouldMove = (isSuperAdmin && (section === "app" || (isLocalhost && !localAdmin)))
        || (!isSuperAdmin && (section === "admin" || localAdmin));
      if (shouldMove && destination) {
        const current = new URL(window.location.href);
        const target = new URL(destination);
        target.search = current.search;
        target.hash = current.hash;
        window.location.replace(target.toString());
        return;
      }
      if (shouldMove && !destination) return fail("This account belongs on another Workchime domain, but that domain is not configured.", false);
      setAccessResult({ userId, error: null });
    }, (error: unknown) => {
      const message = error instanceof Error ? error.message : "The permission check failed.";
      fail(`Could not verify your account permissions: ${message}`, true);
    });
    const onOnline = () => setAccessAttempt((n) => n + 1);
    window.addEventListener("online", onOnline);
    return () => {
      active = false;
      clearTimeout(retry);
      window.removeEventListener("online", onOnline);
    };
    // accessAttempt is read only to size the backoff; a change re-runs the check, which is what a retry is
  }, [userId, accessAttempt]);

  const accessChecked = !session || accessResult?.userId === session.user.id;
  const accessError = session && accessChecked ? accessResult?.error : null;
  const accessRetrying = !!accessResult?.transient;
  const toSite = session === null && !recovering && showPublicSite(params.size > 0);
  useEffect(() => {
    if (toSite) router.replace("/");
  }, [toSite, router]);

  // The ?signin / ?signup flags only pick the auth screen; drop them once signed in
  const signedIn = !!session;
  useEffect(() => {
    if (!signedIn) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("signin") && !url.searchParams.has("signup") && !url.searchParams.has("plan")) return;
    // "Start on Pro" on the pricing page: remembered until the company exists, then Admin > Plan picks it up
    if (url.searchParams.get("plan") === "pro") localStorage.setItem("tm-plan-intent", "pro");
    url.searchParams.delete("signin");
    url.searchParams.delete("signup");
    url.searchParams.delete("plan");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [signedIn]);

  if (verifying || session === undefined || toSite || !accessChecked) return <LoadingScreen />;
  if (session && accessError) {
    return (
      <div className="tm-screen flex flex-col items-center justify-center-safe bg-tm-card px-4 text-center">
        <p className="max-w-md text-sm text-red-600" role="alert">{accessError}</p>
        {accessRetrying && (
          <>
            <p className="mt-1 max-w-md text-xs text-zinc-500">Retrying automatically…</p>
            <button className="mt-4 text-sm font-semibold text-tm-blue hover:underline" onClick={() => setAccessAttempt((n) => n + 1)}>
              Try again
            </button>
          </>
        )}
        <button className="mt-4 text-sm font-semibold text-tm-blue hover:underline" onClick={() => supabase.auth.signOut()}>
          Sign out
        </button>
      </div>
    );
  }
  // New password saved: back to the desktop app's browser sign-in page if the reset started there, else into the app
  function finishRecovery() {
    let back: string | null = null;
    try {
      back = localStorage.getItem("tm-after-reset");
      localStorage.removeItem("tm-after-reset");
    } catch {}
    if (back && new URL(back, window.location.href).origin === window.location.origin) return window.location.replace(back);
    setRecovering(false);
  }
  // Desktop builds with browser sign-in show only a sign-in button; older ones keep the form
  if (!session) return window.workchime?.signIn ? <DesktopSignIn /> : <Auth key={params.has("signup") ? "signup" : "signin"} signup={params.has("signup")} />;
  if (recovering) return <Auth recovery onDone={finishRecovery} />;
  return (
    <ChatProvider key={session.user.id} session={session}>
      <Chat />
    </ChatProvider>
  );
}
