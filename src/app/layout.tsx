import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { APP_NAME } from "@/lib/brand";
import { THEME_SCRIPT } from "@/lib/theme-script";
import { VIEWPORT_SCRIPT } from "@/lib/viewport-script";
import "./globals.css";

// Inter everywhere (UI, messages, marketing), JetBrains Mono for task IDs and code (docs/DESIGN-PROPOSAL.md section 3).
// Both are variable fonts, so every weight the type scale uses (Inter 400-800, Mono 500) comes from one file each.
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
});

// The tab icon comes from app/icon.svg, the iOS home-screen icon from app/apple-icon.png
// The share preview image comes from app/opengraph-image.tsx; metadataBase makes its URL absolute, which link previews need
export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://workchime.app"),
  title: APP_NAME,
  applicationName: APP_NAME,
  description: `${APP_NAME} team messaging`,
  appleWebApp: { title: APP_NAME },
};

// Phones: draw under the notch (padded via safe-area insets) and shrink the layout when the keyboard opens.
// maximumScale 1: iOS zoomed the page into a focused field and left it zoomed and pannable sideways. iOS still allows
// pinch-zoom with it; the keyboard shrink on iOS comes from VIEWPORT_SCRIPT, which Safari needs (it ignores interactiveWidget).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: "#0b105f",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // suppressHydrationWarning: THEME_SCRIPT may set data-theme on <html> before React hydrates
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: VIEWPORT_SCRIPT }} />
      </head>
      <body className="h-full font-sans">{children}</body>
    </html>
  );
}
