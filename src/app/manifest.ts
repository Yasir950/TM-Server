import type { MetadataRoute } from "next";
import { APP_NAME, RAIL } from "@/lib/brand";
import { appPath } from "@/lib/domains";

// Makes the app installable; iOS only delivers Web Push to apps added to the home screen
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: APP_NAME,
    short_name: APP_NAME,
    description: `${APP_NAME} team messaging`,
    start_url: appPath("/"),
    display: "standalone",
    background_color: RAIL,
    theme_color: RAIL,
    icons: [
      { src: "/asset/AppIcon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "/asset/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/asset/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
