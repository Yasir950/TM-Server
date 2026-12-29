// The product's own name and mark (public/asset/AppIcon.svg, also the tab icon via app/icon.svg)
export const APP_NAME = "Workchime";

// The desktop-latest GitHub release that .github/workflows/desktop.yml uploads the installers to
// (also where the app updates itself from: desktop/package.json build.publish)
export const DESKTOP_RELEASE = "https://github.com/Yasir950/TM-Server/releases/download/desktop-latest";

// Desktop app installers, offered on /download. Trimmed, since a value pasted
// into the hosting dashboard can carry a trailing newline.
export const DESKTOP_WIN_URL = process.env.NEXT_PUBLIC_DESKTOP_WIN_URL?.trim() || `${DESKTOP_RELEASE}/Workchime-Setup.exe`;
export const DESKTOP_MAC_URL = process.env.NEXT_PUBLIC_DESKTOP_MAC_URL?.trim() || `${DESKTOP_RELEASE}/Workchime.dmg`;

// Mobile app store listings (mobile/, bundle id app.workchime.mobile). Leave unset until the app is live in that
// store: the download page then shows the badge as "Coming soon" instead of linking to a listing that doesn't exist.
// Google Play: https://play.google.com/store/apps/details?id=app.workchime.mobile
// App Store: https://apps.apple.com/app/id<numeric App Store id from App Store Connect>
export const PLAY_STORE_URL = process.env.NEXT_PUBLIC_PLAY_STORE_URL || "";
export const APP_STORE_URL = process.env.NEXT_PUBLIC_APP_STORE_URL || "";

// Pro support on WhatsApp: +1 (315) 277-3691. The mobile app has its own copy (mobile/app/support.tsx).
export const SUPPORT_WHATSAPP_URL = "https://wa.me/13152773691";
// The status page (status/), hosted apart from this app. Not linked until it is set.
export const STATUS_URL = process.env.NEXT_PUBLIC_STATUS_URL?.trim() || "";

// Desktop builds before this one have no auto-updater, so the web app asks them to install the new version once.
// Its links go to DESKTOP_RELEASE, off-site on purpose: old builds open those in the browser, but same-site links inside the app window.
export const DESKTOP_AUTO_UPDATE_SINCE = [1, 5, 0];

// Dark app chrome shared by the rail and the top bar
export const RAIL = "#0b105f"; // Midnight

// Live voice/video/screen-share sessions, named like Google Meet / Teams "Meet now"
export const CALL = "Meet";
export const call = CALL.toLowerCase();
