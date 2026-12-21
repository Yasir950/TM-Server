import type { Metadata } from "next";
import Link from "next/link";
import { APP_NAME } from "@/lib/brand";
import { Header, Footer, Eyebrow, btnPrimary, btnOutline } from "@/components/site/Site";

// Every unknown URL: the site's own header and footer instead of the bare framework page
export const metadata: Metadata = { title: `Page not found | ${APP_NAME}` };

export default function NotFound() {
  return (
    <div className="flex min-h-full flex-col bg-tm-card text-zinc-900">
      <Header />
      <main className="flex flex-1 items-center justify-center bg-gradient-to-b from-tm-blue-light/60 to-tm-card px-4 py-24">
        <div className="max-w-lg text-center">
          <Eyebrow>404</Eyebrow>
          <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">Page not found</h1>
          <p className="mt-4 text-lg leading-8 text-zinc-600">The page you&apos;re looking for doesn&apos;t exist or has moved.</p>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
            <Link href="/" className={btnPrimary}>
              Go to the home page
            </Link>
            <Link href="/contact" className={btnOutline}>
              Contact us
            </Link>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}
