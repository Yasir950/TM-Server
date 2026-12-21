import { createClient } from "@supabase/supabase-js";
import { cacheLife, cacheTag } from "next/cache";
import { countryNames, REVIEWS_TAG, type Review } from "@/lib/reviews";
import Link from "next/link";
import { Eyebrow, btnPrimary, btnOutline } from "@/components/site/Site";
import { Stars } from "@/components/site/Stars";
import ReviewForm from "@/components/site/ReviewForm";

// Published reviews (public.reviews rows with approved_at set; readable by anyone). Cached so the home page stays
// prerendered; /api/reviews drops the cache when a review is added, hidden or deleted.
async function getApprovedReviews(): Promise<Review[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag(REVIEWS_TAG);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return [];
  const anon = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await anon
    .from("reviews")
    .select("id, rating, name, company, company_size, country, description, approved_at, created_at")
    .not("approved_at", "is", null)
    .order("approved_at", { ascending: false })
    .limit(60);
  // A missing table (migration not applied yet) or an outage just hides the list; the form still shows
  if (error) console.error("reviews: could not load", error.message);
  return (data as Review[] | null) ?? [];
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

function ReviewCard({ r }: { r: Review }) {
  const meta = [r.company, r.company_size && `${r.company_size} people`, r.country].filter(Boolean).join(" · ");
  return (
    <figure className="flex h-full flex-col rounded-2xl border border-zinc-200 bg-tm-card p-7 shadow-sm">
      <Stars rating={r.rating} />
      <blockquote className="mt-4 flex-1 leading-7 whitespace-pre-line text-zinc-700">{r.description}</blockquote>
      <figcaption className="mt-6 flex items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-tm-blue-light text-sm font-semibold text-tm-blue">
          {initials(r.name)}
        </span>
        <span className="min-w-0">
          <span className="block truncate font-semibold text-zinc-900">{r.name}</span>
          <span className="block truncate text-sm text-zinc-500">{meta}</span>
        </span>
      </figcaption>
    </figure>
  );
}

function Summary({ reviews }: { reviews: Review[] }) {
  const avg = reviews.reduce((s, r) => s + r.rating, 0) / (reviews.length || 1);
  return reviews.length > 0 ? (
    <p className="mt-5 flex flex-wrap items-center justify-center gap-3 text-lg text-zinc-600">
      <Stars rating={avg} size={22} />
      <span>
        <strong className="text-zinc-900">{avg.toFixed(1)}</strong> out of 5 from {reviews.length} {reviews.length === 1 ? "review" : "reviews"}
      </span>
    </p>
  ) : (
    <p className="mt-5 text-lg text-zinc-600">Be the first to tell others how your team works together.</p>
  );
}

function Grid({ reviews }: { reviews: Review[] }) {
  return (
    <div className="mt-14 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
      {reviews.map((r) => (
        <ReviewCard key={r.id} r={r} />
      ))}
    </div>
  );
}

// Home page section: the latest approved reviews and a link to /reviews, where the form lives
export default async function Reviews() {
  const reviews = await getApprovedReviews();
  return (
    <section id="reviews" className="scroll-mt-24 bg-tm-surface py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-2xl text-center">
          <Eyebrow>Reviews</Eyebrow>
          <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-5xl">What teams are saying</h2>
          <Summary reviews={reviews} />
        </div>
        {reviews.length > 0 && <Grid reviews={reviews.slice(0, 6)} />}
        <div className="mt-12 flex flex-col justify-center gap-3 sm:flex-row">
          <Link href="/reviews#write-review" className={btnPrimary}>
            Write a review
          </Link>
          {reviews.length > 6 && (
            <Link href="/reviews" className={btnOutline}>
              See all {reviews.length} reviews
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}

// /reviews: every approved review, then the form
export async function ReviewsPage() {
  const reviews = await getApprovedReviews();
  return (
    <>
      <section className="bg-gradient-to-b from-tm-blue-light/70 to-tm-card">
        <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-24 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <Eyebrow>Reviews</Eyebrow>
            <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">What teams are saying</h1>
            <Summary reviews={reviews} />
            <Link href="#write-review" className={`${btnPrimary} mt-8`}>
              Write a review
            </Link>
          </div>
          {reviews.length > 0 && <Grid reviews={reviews} />}
        </div>
      </section>
      <section id="write-review" className="scroll-mt-16 bg-tm-surface py-20">
        <div className="mx-auto grid max-w-6xl items-start gap-10 px-4 sm:px-6 lg:grid-cols-[1fr_1.4fr] lg:px-8">
          <div className="lg:pt-6">
            <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Share your experience</h2>
            <p className="mt-4 text-lg leading-8 text-zinc-600">
              Using it with your team? Leave a review to help others decide. It will appear on the site right away.
            </p>
          </div>
          <ReviewForm countries={countryNames()} />
        </div>
      </section>
    </>
  );
}
