"use client";

import { useState } from "react";
import Link from "next/link";
import { COMPANY_SIZES } from "@/lib/reviews";
import { Star } from "@/components/site/Stars";

const field =
  "w-full rounded-xl border border-zinc-300 bg-tm-card px-3.5 py-2.5 text-[15px] outline-none transition focus:border-tm-blue focus:ring-4 focus:ring-tm-blue/10";
const label = "mb-1.5 block text-sm font-medium text-zinc-800";
const optional = <span className="font-normal text-zinc-400">(optional)</span>;

const RATING_WORDS = ["", "Poor", "Fair", "Good", "Very good", "Excellent"];

// Posts to /api/reviews; the review is published on the site right away.
// `countries` comes from the server so the option list renders the same on both sides.
export default function ReviewForm({ countries }: { countries: string[] }) {
  const [f, setF] = useState({ rating: 0, name: "", company: "", company_size: "", country: "", description: "", website: "" });
  const [hover, setHover] = useState(0);
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!f.rating) return setError("Please choose a star rating.");
    setState("sending");
    setError("");
    try {
      const res = await fetch("/api/reviews", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(f) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Something went wrong. Please try again.");
      setState("sent");
    } catch (err) {
      setError((err as Error).message);
      setState("idle");
    }
  }

  if (state === "sent")
    return (
      <div className="flex flex-col items-center justify-center rounded-3xl border border-zinc-200 bg-tm-card p-10 text-center shadow-sm">
        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-tm-green/15 text-2xl text-tm-green">✓</span>
        <h3 className="mt-5 text-2xl font-bold">Thanks for your review, {f.name.split(" ")[0]}!</h3>
        <p className="mt-2 max-w-sm text-zinc-600">It&apos;s now live on our site.</p>
        <Link href="/#reviews" className="mt-5 text-sm font-semibold text-tm-blue hover:underline">See it on the home page →</Link>
      </div>
    );

  const shown = hover || f.rating;

  return (
    <form onSubmit={submit} className="space-y-5 rounded-3xl border border-zinc-200 bg-tm-card p-6 shadow-sm sm:p-8">
      <div>
        <span className={label}>Your rating</span>
        <div className="flex items-center gap-3">
          <div className="flex" role="radiogroup" aria-label="Rating" onMouseLeave={() => setHover(0)}>
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={f.rating === n}
                aria-label={`${n} star${n > 1 ? "s" : ""}`}
                onClick={() => setF({ ...f, rating: n })}
                onMouseEnter={() => setHover(n)}
                className="p-0.5 transition hover:scale-110"
              >
                <Star filled={n <= shown} size={30} />
              </button>
            ))}
          </div>
          <span className="text-sm font-medium text-zinc-500">{RATING_WORDS[shown]}</span>
        </div>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="r-name">Your name</label>
          <input id="r-name" className={field} value={f.name} onChange={set("name")} autoComplete="name" required maxLength={120} />
        </div>
        <div>
          <label className={label} htmlFor="r-country">Country</label>
          <select id="r-country" className={field} value={f.country} onChange={set("country")} required>
            <option value="">Select…</option>
            {countries.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="r-company">Company name {optional}</label>
          <input id="r-company" className={field} value={f.company} onChange={set("company")} autoComplete="organization" maxLength={200} />
        </div>
        <div>
          <label className={label} htmlFor="r-size">Company size {optional}</label>
          <select id="r-size" className={field} value={f.company_size} onChange={set("company_size")}>
            <option value="">Select…</option>
            {COMPANY_SIZES.map((s) => (
              <option key={s} value={s}>{s} people</option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label className={label} htmlFor="r-desc">Your review</label>
        <textarea
          id="r-desc"
          className={`${field} min-h-32 resize-y`}
          value={f.description}
          onChange={set("description")}
          required
          minLength={10}
          maxLength={2000}
          placeholder="What do you and your team like about it? What could be better?"
        />
      </div>
      {/* Honeypot: hidden from people, filled by bots */}
      <input className="hidden" tabIndex={-1} autoComplete="off" value={f.website} onChange={set("website")} aria-hidden />
      {error && <p className="text-sm text-red-600">{error}</p>}
      <button
        className="w-full rounded-xl bg-tm-blue px-5 py-3.5 text-base font-semibold text-tm-on-blue transition hover:bg-tm-blue-dark active:scale-[0.99] disabled:opacity-60"
        disabled={state === "sending"}
      >
        {state === "sending" ? "Sending…" : "Submit review"}
      </button>
    </form>
  );
}
