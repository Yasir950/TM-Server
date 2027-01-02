import type { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { APP_NAME } from "@/lib/brand";
import { revalidatePath, revalidateTag } from "next/cache";
import { sendMail } from "@/lib/mailer";
import { REVIEWS_TAG } from "@/lib/reviews";
import { renderEmail, renderText, ADMIN_ORIGIN, SITE_ORIGIN, type EmailContent } from "@/lib/email-layout";

// Review form (/reviews). The review is saved to public.reviews, published right away (the table's insert trigger
// stamps approved_at), and the team gets an email. Super admins can hide or delete it in Super admin > Reviews.

const TO = process.env.CONTACT_EMAIL || "368yasir@gmail.com";

// Drop the cached review list and the pages that show it, so the next visit is fresh rather than served stale once
function refreshPages() {
  revalidateTag(REVIEWS_TAG, { expire: 0 });
  revalidatePath("/");
  revalidatePath("/reviews");
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return Response.json({ error: "Invalid request" }, { status: 400 });
  // Bots fill every field; people never see this one
  if (str(body.website, 200)) return Response.json({ ok: true });

  const rating = Number(body.rating);
  const row = {
    rating,
    name: str(body.name, 120),
    company: str(body.company, 200),
    company_size: str(body.company_size, 40),
    country: str(body.country, 80),
    description: str(body.description, 2000),
  };
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return Response.json({ error: "Please choose a star rating." }, { status: 400 });
  if (!row.name) return Response.json({ error: "Please enter your name." }, { status: 400 });
  if (!row.country) return Response.json({ error: "Please choose your country." }, { status: 400 });
  if (row.description.length < 10) return Response.json({ error: "Please write a few words about your experience (at least 10 characters)." }, { status: 400 });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    console.error("reviews: NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are not set (add them to .env.local)");
    return Response.json({ error: "Reviews aren't available right now. Please try again later." }, { status: 503 });
  }
  const anon = createClient(url, key, { auth: { persistSession: false } });
  const { error } = await anon.from("reviews").insert(row);
  if (error) {
    if (/too many/i.test(error.message)) return Response.json({ error: error.message }, { status: 429 });
    console.error("reviews: could not save review", error.message);
    return Response.json({ error: "Your review couldn't be saved. Please try again later." }, { status: 503 });
  }
  // The next visit to the home page or /reviews loads the list fresh, so the new card shows straight away
  refreshPages();

  const stars = `${"★".repeat(rating)}${"☆".repeat(5 - rating)}`;
  const content: EmailContent = {
    icon: "message",
    eyebrow: "New review",
    title: `${row.name} left a ${rating}-star review`,
    extraHtml: `<p style="margin:0;color:#f5a524;font-size:24px;letter-spacing:2px;">${stars}</p>`,
    rows: [
      ["Name", row.name],
      ["Company", row.company],
      ["Company size", row.company_size && `${row.company_size} people`],
      ["Country", row.country],
    ],
    quote: row.description,
    button: { label: "See it on the site", url: `${SITE_ORIGIN}/#reviews` },
    footer: `It's live on the site now. Hide or delete it in Super admin > Reviews: ${ADMIN_ORIGIN}`,
  };
  await sendMail({
    to: TO,
    subject: `[${APP_NAME}] New ${rating}-star review from ${row.name}`,
    text: `Rating: ${stars}\n\n${renderText(content)}`,
    html: renderEmail(content),
  });
  return Response.json({ ok: true });
}

// Super admin > Reviews calls this after hiding, restoring or deleting a review. It only drops the cached list
// (the page reloads from the database), so it needs no sign-in.
export async function PUT() {
  refreshPages();
  return Response.json({ ok: true });
}
