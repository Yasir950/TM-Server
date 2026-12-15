import type { Metadata, Viewport } from "next";
import { Inter, Geist_Mono } from "next/font/google";
import { APP_NAME } from "@/lib/brand";
import "./globals.css";

// Inter is the brand typeface (docs/04_Brand_Guidelines)
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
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

// Phones: draw under the notch (padded via safe-area insets) and shrink the layout when the keyboard opens
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: "#0b105f",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="h-full font-sans">{children}</body>
    </html>
  );
}
