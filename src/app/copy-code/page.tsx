"use client";

import { useEffect, useState } from "react";
import { Mark } from "@/components/site/Site";
import { Icon } from "@/components/icons";

// Opened from the copy icon in the sign-in and sign-up code emails (supabase/templates), since mail apps can't run a
// copy button themselves. The code travels in the # part of the link, which browsers never send to a server, so it
// stays out of logs; it is single use and expires in 10 minutes anyway. Copies straight away where the browser
// allows it (Chrome, Edge), otherwise with one tap on Copy code (Safari and Firefox want a tap first).
export default function CopyCode() {
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const copy = (c: string) =>
    navigator.clipboard?.writeText(c).then(
      () => setCopied(true),
      () => setCopied(false),
    );

  useEffect(() => {
    // Digits only, so the page can't be used to show arbitrary text
    const c = decodeURIComponent(window.location.hash.slice(1)).replace(/\D/g, "").slice(0, 10);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from the URL after mount
    setCode(c || "");
    if (c) copy(c);
  }, []);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-tm-surface px-4">
      <div className="w-full max-w-sm rounded-2xl border border-zinc-200 bg-tm-card p-8 text-center shadow-sm">
        <Mark size={44} className="mx-auto" />
        {code === null ? null : code ? (
          <>
            <h1 className="mt-5 text-xl font-bold text-zinc-900">{copied ? "Code copied" : "Your code"}</h1>
            <p className="mt-2 text-sm text-zinc-600">
              {copied ? "Go back to Workchime and paste it where you started signing in." : "Tap Copy code, then paste it where you started signing in."}
            </p>
            <p className="mt-6 rounded-xl border border-[#c9dcfb] bg-[#e7f0fe] py-4 font-mono text-3xl font-bold tracking-[0.3em] text-[#0b105f] select-all">{code}</p>
            <button
              onClick={() => copy(code)}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-tm-blue px-5 py-3 text-sm font-semibold text-tm-on-blue transition hover:brightness-110"
            >
              <Icon name={copied ? "check" : "checkSquare"} size={16} />
              {copied ? "Copied" : "Copy code"}
            </button>
            <p className="mt-5 text-xs text-zinc-500">The code works once and expires 10 minutes after it was sent.</p>
          </>
        ) : (
          <>
            <h1 className="mt-5 text-xl font-bold text-zinc-900">No code here</h1>
            <p className="mt-2 text-sm text-zinc-600">Open this page from the copy button in your Workchime sign-in email.</p>
          </>
        )}
      </div>
    </main>
  );
}
