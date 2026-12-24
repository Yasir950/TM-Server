import type { Metadata } from "next";
import { APP_NAME } from "@/lib/brand";
import { Header, Footer } from "@/components/site/Site";
import AppOnly from "@/components/site/AppOnly";

// The public website (/, /features, /download, …). On production app domains, / rewrites internally to /app.
const title = `${APP_NAME}: where your team talks, meets and gets work done`;
const description = `${APP_NAME} brings channels, direct messages, video meetings, task tracking, employee activity tracking and workflows together in one place for your whole company, on web, desktop and mobile.`;

export const metadata: Metadata = {
  title: { default: title, template: `%s | ${APP_NAME}` },
  description,
  openGraph: { siteName: APP_NAME, type: "website", title, description },
  twitter: { card: "summary_large_image", title, description },
};

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-col bg-tm-card text-zinc-900">
      <AppOnly />
      <Header />
      <main className="flex-1">{children}</main>
      <Footer />
    </div>
  );
}
