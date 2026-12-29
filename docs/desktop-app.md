# Desktop app (Electron)

Workchime Desktop is a thin Electron shell around the hosted web app. It does not bundle the web UI: it opens a
window on the deployed app origin and adds what a browser tab cannot do well. It keeps running in the system tray,
opens at login, shows an incoming-call window over other apps, has its own screen-share picker, shows an unread
badge on the taskbar or dock, signs in through the system browser, updates itself, and takes activity-tracking
screenshots. The source is in [`desktop/`](../desktop). Builds exist for Windows (NSIS installer) and macOS
(universal DMG and ZIP). There is no Linux build target, although parts of `main.js` handle Linux.

## What users can do

- **Install** `Workchime-Setup.exe` (Windows, one-click per-user install) or `Workchime.dmg` (macOS). The public
  `/download` page lists both.
- **Sign in through the browser.** A signed-out desktop window shows "Welcome to Workchime" with a **Sign in with your
  browser** button. The system browser opens `/desktop-auth`, the user signs in or signs up there, and the browser
  hands the session back to the app through a `workchime://` link (see [Sign-in handoff](#sign-in-handoff)).
- **Close to tray.** Closing the window hides it; the app keeps running in the tray (notification area / menu bar), so
  messages, notifications and calls still arrive. Clicking the tray icon reopens the window.
- **Windows title bar.** The app uses a frameless window with minimize, maximize/restore and close controls in the
  app header. Empty header space remains draggable; the close control hides the window to the tray.
- **Tray menu:** *Open Workchime*; a disabled line *Activity tracking on (every N min)* while tracking runs;
  *Open at login* (checkbox, only enabled in packaged builds); *Quit Workchime*.
- **Open at login.** On by default the first time a packaged build runs. The app then starts hidden in the tray.
- **Incoming calls** appear in a small always-on-top window in the middle of the screen, even while the main window is
  hidden in the tray, with **Answer** and **Decline** (Escape declines once the window has focus). It appears without
  taking focus, so typing in another app can't answer a call by accident.
- **Scheduled meetings** that start ring the same way, labelled "Scheduled call starting".
- **Calls open in their own window** (520 x 420, title "Workchime call"), like a Slack huddle window.
- **Screen sharing** in calls shows a "Choose what to share" picker with *Entire screen* and *Window* tabs and live
  thumbnails. macOS 15 and later use the system picker instead.
- **Unread badge** on the taskbar button (Windows overlay icon), dock (macOS) or launcher (Linux): a number for unread
  DMs and mentions, a dot for other unread channels.
- **Right-click menu** like a browser: spelling suggestions, add to dictionary, open or copy a link, copy or save an image,
  undo, redo, cut, copy, paste and select all.
- **External links** (http, https, mailto, tel) open in the default browser. Pages on the app origin stay in the app.
- **Updates install themselves** (see [Updates](#updates-app-and-web-deployment)).
- **Activity tracking.** If the company tracks this member, the app takes periodic screenshots. This is never silent:
  the user sees a notification, a tray menu line, a tooltip suffix and an in-app banner. See
  [Employee tracking](employee-tracking.md).

## How it works

### What it loads

[`main.js`](../desktop/main.js) resolves the URL to load in this order:

1. `appUrl` from `desktop/runtime-config.json`, if that file exists. Packaging writes it (see
   [Building and releasing](#building-and-releasing)).
2. The `WORKCHIME_URL` environment variable.
3. `http://localhost:3000/app` (development default).

`ORIGIN` (the URL's origin) is the trust boundary. Permission requests, IPC messages from the page, in-app navigation and
popups are allowed only for that origin. In production the app loads the app subdomain root (for example
`https://app.workchime.app/`), which the server rewrites to `/app` (see `src/proxy.ts` and
[Architecture](architecture.md)).

The session's user agent gets ` WorkchimeDesktop/<version>` appended. The web app reads it to hide the "Download
desktop app" button and to detect builds too old to update themselves.

### Process and window lifecycle

- **Single instance.** `app.requestSingleInstanceLock()`: a second launch quits and forwards its arguments to the first.
  On Windows and Linux a `workchime://` sign-in link arrives this way; otherwise the second launch just shows the window.
  macOS delivers links through the `open-url` event.
- **AppUserModelID** is `app.workchime.desktop`, matching the installer, so Windows notifications work.
- **Main window:** 1280 x 820 (min 480 x 400), background `#0b105f`, menu bar auto-hidden. `contextIsolation` and
  `sandbox` are on. `backgroundThrottling: false` keeps realtime and ring timers running at full speed while the window is
  hidden. `autoplayPolicy: "no-user-gesture-required"` lets ringtones play even if the app started hidden and was never clicked.
- **Start hidden** when any of these is true: launched with `--hidden` (the login item passes it), macOS reports
  `wasOpenedAsHidden`, or the `relaunch-hidden` marker file exists in userData (left by an update installed while hidden).
- **Close** hides the window unless the app is quitting (`before-quit`, tray *Quit*, update install).
- **Load failure** (offline, server down): the main frame reloads `APP_URL` after 5 seconds, for any error except
  `-3` (aborted).
- **Focus** clears the taskbar flash. **Show** reapplies the badge, because hiding to the tray removes the Windows taskbar
  button and its overlay.

### Permissions

`setPermissionRequestHandler` grants `media`, `notifications`, `display-capture`, `clipboard-sanitized-write` and
`fullscreen` only when the requesting frame is on `ORIGIN` (an embedded page from another origin is refused), and denies
everything else. On macOS the app also calls
`systemPreferences.askForMediaAccess` for microphone and camera at startup.

### Login item

On the first run of a packaged build (marker file `login-item-set` absent in userData) the app calls
`setLoginItemSettings({ openAtLogin: true, openAsHidden: true, args: ["--hidden"] })` and writes the marker, so this
happens only once. After that, the tray checkbox controls it. The tray context menu is rebuilt each time it opens, so
the checkbox reflects changes made in OS settings. On macOS and Linux it is also set again when the tracking line changes.

### Popups and the call window

`openHandler` handles `window.open` from the page:

- `frameName === "tm-call"` on the app origin: allowed as a 520 x 420 (min 360 x 300) window titled "Workchime call".
  [Huddle.tsx](../src/components/chat/Huddle.tsx) `openCallWindow()` opens `/call` (rewritten to `public/call.html` in
  `next.config.ts`) with that name. The web app uses the separate window only when `window.workchime` exists and the
  pointer is not coarse (`windowed` state).
- Any other URL on the app origin: allowed.
- Other http, https, mailto and tel URLs: opened in the default browser and denied in-app.

Child windows get the same open handler. A `will-navigate` away from the origin, in the main window or a child, is
cancelled; http, https, mailto and tel URLs then open in the default browser, and other schemes (`file:`, `ms-msdt:`, …)
are dropped rather than handed to the OS. The ring and picker windows are local pages that never navigate or open
windows, so a link dropped on them does nothing.

### Incoming-call ring window

```mermaid
sequenceDiagram
  participant Web as Web app (store.tsx)
  participant Main as main.js
  participant Ring as ring.html
  Web->>Main: workchime.ring({caller, where, avatar, meeting?})
  Main->>Main: flashFrame(true)
  alt window visible and focused
    Main-->>Web: (no window; the app shows its own dialog)
  else hidden or in background
    Main->>Ring: open 340x360 frameless, always on top
    Ring->>Main: ring.info()
    Ring->>Main: ring-action answer | decline
    Main->>Main: closeRing(); showWindow() on answer
    Main->>Web: "ring-action" event (onRingAction)
  end
  Web->>Main: workchime.ringEnd() when the ring stops
```

- Triggers in [store.tsx](../src/components/chat/store.tsx): a `ring` broadcast on the huddles realtime channel addressed
  to this user (skipped when the user is in Do Not Disturb), and a scheduled meeting reaching its start time (skipped when
  quiet). Meeting rings pass `meeting: true`, the meeting title as `caller` and "Organized by …" as `where`.
- `showRing` sanitises its input: caller up to 120 characters (default "Someone"), where up to 160, avatar only if it is
  an `https://` URL. The window is centred on the display under the cursor, frameless, not resizable, and set
  always-on-top at the `screen-saver` level. It is shown with `showInactive()` (and `acceptFirstMouse` on macOS), so it
  does not take focus from the app the user is typing in: Answer has autofocus, and a stray Enter or Space would otherwise
  answer the call. It closes itself after 45 seconds in case the web app never sends `ringEnd`
  (the web app rings for 30 seconds).
- [ring.html](../desktop/ring.html) has a strict CSP (`default-src 'none'`, images from https and data only) and shows
  the avatar or an initial, the caller name, the location, and Answer / Decline buttons. The whole window is draggable
  except the buttons.
- **Answer** closes the ring window, shows the main window and sends `ring-action` to the web app.
  [Huddle.tsx](../src/components/chat/Huddle.tsx) then joins the call (`setHuddle`) and opens the conversation.
  **Decline** calls `dismissRing(true)`.
- When the desktop bridge has `onRingAction` (1.3.0+), the web app does not also show an OS `Notification` for the call.
- Backward compatibility: if `ring` is called with no object (older web app), main just shows and flashes the window.

### Screen-share picker

`session.setDisplayMediaRequestHandler(handler, { useSystemPicker: true })` handles every `getDisplayMedia` call. On
macOS 15+ Electron uses the system picker. Elsewhere the handler:

1. Lists `desktopCapturer.getSources({ types: ["screen", "window"] })` with 400 x 225 thumbnails and window icons, and
   drops nameless sources.
2. Opens [picker.html](../desktop/picker.html) as a 780 x 600 child of the focused window (modal except on macOS), with
   the source list kept in main memory.
3. The page reads the list through `window.picker.sources()` (IPC `picker-sources`) and answers with
   `window.picker.choose(id | null)` (IPC `picker-choice`). Both IPC handlers only answer the picker's own webContents.
4. The chosen source is passed back as `{ video: source }`. Closing the window or Cancel shares nothing.

Only one picker can be open at a time; opening a new one cancels the previous one.

### Preload bridge (`window.workchime`)

[preload.js](../desktop/preload.js) exposes `window.workchime` through `contextBridge`. Every IPC handler in main checks
that the sender frame is on `ORIGIN`. The TypeScript declaration lives in [src/lib/push.ts](../src/lib/push.ts) and
records which desktop version added each member.

| Member | IPC | Added in | What it does | Used by |
| --- | --- | --- | --- | --- |
| `show()` | `show` (send) | 1.0 | Restores and focuses the main window, including from the tray | [push.ts](../src/lib/push.ts) `focusApp()` (notification clicks) |
| `ring(info)` | `ring` (send) | 1.0; details 1.3.0 | Flashes the window and, unless it is focused, opens the ring window | [store.tsx](../src/components/chat/store.tsx) on call rings and meeting starts |
| `ringEnd()` | `ring-end` (send) | 1.3.0 | Closes the ring window | [store.tsx](../src/components/chat/store.tsx) when the ring is dismissed |
| `onRingAction(cb)` | `ring-action` (event) | 1.3.0 | Answer or Decline from the ring window; returns an unsubscribe | [Huddle.tsx](../src/components/chat/Huddle.tsx); its presence also suppresses OS call notifications in store.tsx |
| `signIn()` | `sign-in` (send) | 1.1.0 | Starts browser sign-in (`beginSignIn`) | [Auth.tsx](../src/components/Auth.tsx) `DesktopSignIn` |
| `takeAuth()` | `take-auth` (invoke) | 1.1.0 | Returns and clears the pending one-time token | `DesktopSignIn` |
| `onAuth(cb)` | `auth` (event) | 1.1.0 | Fires when a token arrived; returns an unsubscribe | `DesktopSignIn` |
| `badge(count, dot)` | `badge` (send) | 1.2.0 | Sets the unread badge. Preload draws the Windows overlay PNG (red circle, "9+" above nine) on a canvas | [Chat.tsx](../src/components/chat/Chat.tsx) (cleared to 0 on unmount) |
| `tracker.configure(cfg)` | `tracker-config` (invoke) | 1.6.0 | Starts, changes or stops activity tracking; returns `{ on, permission }` | [Tracking.tsx](../src/components/chat/Tracking.tsx) |
| `tracker.onShot(cb)` | `tracker-shot` (event) | 1.6.0 | Delivers `{ images: JPEG bytes[], active, idle }`; returns an unsubscribe | Tracking.tsx |

Other places that just test for `window.workchime`:

- [src/app/app/page.tsx](../src/app/app/page.tsx): never redirects the desktop app to the public site, and renders
  `DesktopSignIn` instead of the normal `Auth` form when `window.workchime.signIn` exists.
- [Auth.tsx](../src/components/Auth.tsx): skips the "back to the site" behaviour.
- [AppOnly.tsx](../src/components/site/AppOnly.tsx): treats the desktop app as an installed app.
- [push.ts](../src/lib/push.ts): Web Push is disabled in the desktop app (`pushSupported()` is false). Electron has no
  push service, so the app stays running in the tray instead.

The other two preloads are for the app's own local pages: [ring-preload.js](../desktop/ring-preload.js) exposes
`window.ring` (`info`, `answer`, `decline`) and [picker-preload.js](../desktop/picker-preload.js) exposes
`window.picker` (`sources`, `choose`).

### Sign-in handoff

The desktop app gets its own Supabase session rather than sharing the browser's.

```mermaid
sequenceDiagram
  participant App as Desktop window (DesktopSignIn)
  participant Main as main.js
  participant Browser as System browser /desktop-auth
  participant API as POST /api/desktop-auth
  App->>Main: workchime.signIn()
  Main->>Main: state = 24 random bytes (hex), saved to sign-in-state.json
  Main->>Browser: open ORIGIN/desktop-auth?state=…
  Browser->>Browser: sign in / sign up (Auth with redirectTo = this page)
  Browser->>API: Bearer <browser access token>
  API-->>Browser: { token_hash } (magic-link token, no email sent)
  Browser->>Main: workchime://auth?state=…&token_hash=…
  Main->>Main: check state matches and is under 30 min old; delete state file
  Main->>App: "auth" event
  App->>Main: takeAuth()
  App->>App: supabase.auth.verifyOtp({ token_hash, type: "magiclink" })
```

- The `state` is kept on disk, so the link still works if the app was quit and is relaunched by the link. A link
  whose `state` does not match the sign-in this app started, or is older than 30 minutes, is ignored. Someone else's
  link therefore cannot sign the app into their account. A refused link (for example a second click on **Open
  Workchime** after the first one was used) still brings the window forward.
- If the token arrives before the window exists, it is held until the web app calls `takeAuth()` on load.
- [desktop-auth/page.tsx](../src/app/desktop-auth/page.tsx): without `?state` it tells the user to start from the
  desktop app. Signed out, it shows `Auth` with `redirectTo` set to itself, so confirmation and reset emails come back
  there. Signed in, it posts to the API and navigates to the `workchime://` link, also showing an **Open Workchime**
  button and a **Use a different account** button (local sign-out only, so the session just handed to the desktop is kept).
- The `workchime` protocol is registered through electron-builder `protocols` and `app.setAsDefaultProtocolClient`.
  Unpackaged runs (`npm start`) register `electron.exe` plus the app path.

See [Authentication](authentication.md) for the rest of the auth system.

### Unread badge

`setBadge` clamps the count to 0-9999, and accepts the overlay icon only as a PNG data URL under 100 KB.

- **macOS:** dock badge, "99+" above 99, "•" for a dot.
- **Linux:** `app.setBadgeCount(count)`. Dots are not shown.
- **Windows:** `setOverlayIcon` on the taskbar button, which exists only while the window is shown.

The tray tooltip becomes `Workchime (N unread)` or `Workchime (New messages)`, plus ` · Activity tracking on` while
tracking runs.

### Updates (app and web deployment)

Two separate mechanisms:

1. **App binary (electron-updater).** Packaged builds only. The app checks GitHub Releases at startup and every 4 hours
   (`publish` in [package.json](../desktop/package.json): provider `github`, the repo's `desktop-latest` release, which is
   marked latest), and downloads in the background (`autoDownload`). It installs on quit (`autoInstallOnAppQuit`), or
   sooner when the app is unused: `quitAndInstall(true, true)` is a silent install that relaunches the app. If the window
   was hidden, the `relaunch-hidden` marker makes the new version start hidden again. Updater errors are swallowed.
2. **Web deployment reload.** Every 5 minutes `whenIdle()` fetches `GET {ORIGIN}/api/version`
   ([route.ts](../src/app/api/version/route.ts)) and compares it with the version recorded at the window's last
   `did-finish-load`. If they differ, or the window was loaded more than 24 hours ago, it reloads `APP_URL`. The idle
   state is checked again after the request.

"Unused" means not busy and either hidden (window hidden, minimized or gone) or the system idle for 10 minutes or more.
"Busy" means a ring window or picker is open, any other window exists (for example the call window), or the main window
is playing audio.

Builds older than 1.5.0 have no auto-updater. For them, `DesktopUpdateBar` in [Chat.tsx](../src/components/chat/Chat.tsx)
compares the UA version with `DESKTOP_AUTO_UPDATE_SINCE = [1, 5, 0]` ([brand.ts](../src/lib/brand.ts)) and shows an amber
bar linking to the installer on the `desktop-latest` GitHub release (`DESKTOP_RELEASE`). Dismissing it hides it for the
browser session.

### Activity tracking hooks (summary)

The full feature (settings, storage, RLS, viewer UI) is in [Employee tracking](employee-tracking.md). Desktop side only:

- [Tracking.tsx](../src/components/chat/Tracking.tsx) `ActivityTracker` calls the `my_tracking` RPC every 5 minutes and
  on window focus, then calls `tracker.configure({ on, intervalMin, company })`. Main accepts `on` only with an integer
  interval of 5-60 minutes, and truncates `company` to 64 characters.
- If the web app stops confirming for 20 minutes (signed out, crashed, page gone), tracking stops on its own. On unmount
  the web app sends `{ on: false }`.
- Activity is sampled every 15 seconds. A sample counts as active if the screen is not locked and system idle time is
  under 60 seconds.
- At each interval main captures every display (up to 6), scaled to fit 1600 x 1000, as JPEG quality 60. It skips the
  capture when there is no window, fewer than 30 active seconds, a locked screen, or macOS Screen Recording permission
  `denied` / `restricted`. `not-determined` still captures, which brings up the macOS prompt.
- The first capture after a (re)start waits until one interval has passed since the last capture (`tracker-state.json`),
  but at least 60 seconds and at most one interval.
- Shots go to the web app (`tracker-shot`). The web app uploads them to the `screenshots` storage bucket as
  `<company>/<user>/<timestamp>-<i>.jpg` with the member's own session, then calls `record_screenshot`.
- Transparency: a one-time OS notification "Activity tracking is on" (repeated only when company or interval changes;
  `tracking-notice.json`), a tray menu line and tooltip suffix, and an in-app banner. On macOS without permission the
  banner explains how to grant Screen Recording.
- Log: `<userData>/tracker.log` (`%APPDATA%\Workchime` on Windows), rotated to `tracker.log.old` past about 200 KB.
  Web console lines starting with `tracker:` are copied into it.

### Files written to userData

| File | Purpose |
| --- | --- |
| `login-item-set` | Marks that open-at-login was turned on once |
| `sign-in-state.json` | Pending browser sign-in state and timestamp |
| `relaunch-hidden` | Start the next launch hidden (after a silent update from the tray) |
| `tracker-state.json` | Time of the last tracking capture |
| `tracking-notice.json` | Last tracking notice shown (`company:minutes`) |
| `tracker.log`, `tracker.log.old` | Tracking log |

## API routes

| Method | Path | Auth | Request / response |
| --- | --- | --- | --- |
| `GET` | `/api/version` | none | `{ version }`: `VERCEL_DEPLOYMENT_ID`, else `VERCEL_GIT_COMMIT_SHA`, else `NEXT_DEPLOYMENT_ID`, else `null` (no reload then). `Cache-Control: no-store`. |
| `POST` | `/api/desktop-auth` | `Authorization: Bearer <Supabase access token>` | `{ token_hash }` from `auth.admin.generateLink({ type: "magiclink" })` (no email sent). 503 without `SUPABASE_SERVICE_ROLE_KEY`, 401 without a valid user with an email, 500 on generateLink errors. |

Pages: `/desktop-auth` ([page.tsx](../src/app/desktop-auth/page.tsx)) is served on the app host (`appPaths` in `src/proxy.ts`).

## Configuration

| Variable | Where | Purpose |
| --- | --- | --- |
| `WORKCHIME_URL` | Build machine / Actions variable, or a dev shell | App origin to load. `configure-url.mjs` requires it for packaging: HTTPS with path `/`, or `localhost` with path `/app`, with no query or hash. The workflow defaults to `https://app.workchime.app`. |
| `SUPABASE_SERVICE_ROLE_KEY` | Web deployment | Needed by `/api/desktop-auth` |
| `VERCEL_DEPLOYMENT_ID` / `VERCEL_GIT_COMMIT_SHA` / `NEXT_DEPLOYMENT_ID` | Web deployment | Version reported by `/api/version` |
| `NEXT_PUBLIC_DESKTOP_WIN_URL`, `NEXT_PUBLIC_DESKTOP_MAC_URL` | Web deployment | Installer links in the download page (trimmed). The defaults are `Workchime-Setup.exe` and `Workchime.dmg` on the GitHub `desktop-latest` release (`DESKTOP_RELEASE` in brand.ts). |
| `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | GitHub Actions secrets | macOS signing and notarization (optional) |
| `WINDOWS_CERT_PROFILE` | GitHub Actions variable | Certificate profile name in Azure Artifact Signing. Setting it turns Windows signing on. |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | GitHub Actions secrets | The Entra app that signs Windows builds. Required once `WINDOWS_CERT_PROFILE` is set. |

Supabase Auth must allow redirects to `https://app.workchime.app/desktop-auth` (README), so confirmation and reset emails
can return to the desktop sign-in page.

## Building and releasing

### Local development

```
cd desktop
npm install
npm start            # rasterizes icons, then electron .
```

`npm start` loads `runtime-config.json` if one is present. Otherwise it uses `WORKCHIME_URL`, or
`http://localhost:3000/app`. Run the web app with `npm run dev` at the repo root.

- A development run uses the same userData folder (`%APPDATA%\Workchime`) and single-instance lock as an installed
  Workchime. If the installed app is running, `npm start` just brings that one forward and exits. Quit it, or run
  `npm start -- --user-data-dir=<some other folder>`.
- A development run registers `workchime://` to `electron.exe` (current user), replacing the installed app's
  registration. Starting the installed app again puts it back (every start calls `setAsDefaultProtocolClient`).
- If `electron .` fails with "Electron failed to install correctly", the binary download in
  `node_modules/electron` did not finish (`dist/` holds only `locales`, no `path.txt`). Reinstall the package.

Scripts in [package.json](../desktop/package.json):

| Script | What it does |
| --- | --- |
| `icon` | [make-icon.mjs](../desktop/make-icon.mjs): rasterizes `public/asset/AppIcon.svg` with sharp to `build/icon.png` (1024 px; electron-builder derives .ico and .icns) and `tray.png` (64 px). Both are gitignored. |
| `configure-url` | [configure-url.mjs](../desktop/configure-url.mjs): validates `WORKCHIME_URL` and writes `runtime-config.json` |
| `dist:win` / `dist:mac` | configure-url + icon + `electron-builder --win` / `--mac` into `desktop/dist` |
| `release:win` / `release:mac` | Same, with `--publish always` (uploads to GitHub Releases with electron-builder's own publisher) |

Packaged files: `main.js`, `runtime-config.json`, `preload.js`, `picker.html`, `picker-preload.js`, `ring.html`,
`ring-preload.js`, `tray.png`.

Targets:

- **Windows:** `nsis`, `oneClick: true`, `perMachine: false` (per-user install), artifact `Workchime-Setup.exe`.
- **macOS:** `dmg` and `zip`, both `universal`, artifact `Workchime.dmg` / `Workchime.zip`. Category business,
  `hardenedRuntime: true`, entitlements from [entitlements.mac.plist](../desktop/build/entitlements.mac.plist) (JIT,
  unsigned executable memory, audio input, camera, network client). Usage strings for camera, microphone and screen
  capture are in `extendInfo`. Updates install from the ZIP, not the DMG.

Electron `^38`, electron-builder `^26`, electron-updater `^6.8.11`.

### CI: `.github/workflows/desktop.yml`

[desktop.yml](../.github/workflows/desktop.yml) runs on manual dispatch, on tags `desktop-v*`, and on pushes to `main` that
touch `desktop/**`, `public/asset/AppIcon.svg` or the workflow itself.

1. Matrix: `windows-latest` (`dist:win`) and `macos-latest` (`dist:mac`), `fail-fast: false`, Node 22.
2. **Version:** for a tag, the tag's version (`desktop-v1.2.3` gives `1.2.3`). Otherwise `major.minor` from package.json
   plus the run number as patch (for example `1.6.<run_number>`), so every build is newer than the last for the updater.
3. Unset signing secrets are removed from the environment, because electron-builder reads an empty `CSC_LINK` as a path.
   Then `npm run dist:* -- --publish never`.
4. `softprops/action-gh-release` uploads the artifacts to release `desktop-latest` (or the tag's release) with
   `make_latest: true`, because the updater reads `latest.yml` / `latest-mac.yml` from the latest release.
   Uploaded files: Windows `Workchime-Setup.exe`, `.blockmap` and `latest.yml`; macOS `Workchime.dmg`, `Workchime.zip`,
   `.zip.blockmap` and `latest-mac.yml`.

### Signing and notarization status

- **macOS:** signing and notarization depend on the five secrets above. `CSC_IDENTITY_AUTO_DISCOVERY` is true only when
  `CSC_LINK` is set. Without the secrets the build is unsigned. The repository cannot show whether the secrets are set.
  electron-updater on macOS needs a signed app to install updates.
- **Windows:** the workflow can sign with Azure Artifact Signing (account `workchime-signing`, East US). It is off until the
  repository variable `WINDOWS_CERT_PROFILE` is set; until then installers are unsigned and SmartScreen warnings should be
  expected. Local `dist:win` builds are always unsigned.

To turn Windows signing on:

1. Get the identity validation on the signing account approved, then create a **Public Trust** certificate profile from it.
2. Create an Entra app registration with a client secret, and give it the **Artifact Signing Certificate Profile Signer**
   role on the signing account (older Azure pages call it Trusted Signing Certificate Profile Signer).
3. Check that `WINDOWS_PUBLISHER` in `desktop.yml` is the certificate's common name (CN), character for character.
4. Add the three `AZURE_*` secrets, then the `WINDOWS_CERT_PROFILE` variable, and run the workflow.

With signing on, the build stops before releasing if a secret is missing, a file isn't signed, or the publisher is different.
Keep it on after the first signed release: signed apps refuse updates that are unsigned or from another publisher name.
Renew the client secret before it expires, or Windows builds will fail.

## Platform differences

| | Windows | macOS | Linux (code paths only, not built) |
| --- | --- | --- | --- |
| Sign-in link delivery | second-instance argv / launch argv | `open-url` event | second-instance argv |
| Badge | taskbar overlay icon (only while shown) | dock badge text | `setBadgeCount`, no dot |
| Screen-share picker | own picker (modal) | system picker on 15+, else own picker (not modal) | own picker |
| Tray menu | built on right-click | fixed context menu, refreshed on change | fixed context menu |
| Tracking permission | always granted | Screen Recording permission needed | always granted |
| Media permission prompt | n/a | `askForMediaAccess` mic and camera at start | n/a |

Compared with the browser: no Web Push (the app stays in the tray instead), calls in a separate window, a ring window
instead of OS notifications for calls, and activity tracking (desktop only). See [Notifications](notifications.md) and
[Huddles and calls](huddles-and-calls.md).

## Code map

- [desktop/main.js](../desktop/main.js): main process (window, tray, IPC, ring, picker, sign-in, tracker, badge, updates)
- [desktop/preload.js](../desktop/preload.js): `window.workchime` bridge and Windows badge overlay drawing
- [desktop/ring.html](../desktop/ring.html), [desktop/ring-preload.js](../desktop/ring-preload.js): incoming-call window
- [desktop/picker.html](../desktop/picker.html), [desktop/picker-preload.js](../desktop/picker-preload.js): screen-share picker
- [desktop/configure-url.mjs](../desktop/configure-url.mjs): writes `runtime-config.json` from `WORKCHIME_URL`
- [desktop/make-icon.mjs](../desktop/make-icon.mjs): installer and tray icons from the SVG logo
- [desktop/package.json](../desktop/package.json): scripts and electron-builder config
- [desktop/build/entitlements.mac.plist](../desktop/build/entitlements.mac.plist): macOS hardened-runtime entitlements
- [.github/workflows/desktop.yml](../.github/workflows/desktop.yml): CI build and release
- [src/app/api/version/route.ts](../src/app/api/version/route.ts): live deployment id
- [src/app/api/desktop-auth/route.ts](../src/app/api/desktop-auth/route.ts): one-time sign-in token
- [src/app/desktop-auth/page.tsx](../src/app/desktop-auth/page.tsx): browser half of sign-in
- [src/components/Auth.tsx](../src/components/Auth.tsx): `DesktopSignIn`
- [src/lib/push.ts](../src/lib/push.ts): `Window.workchime` type, `focusApp`, Web Push disabled on desktop
- [src/components/chat/Chat.tsx](../src/components/chat/Chat.tsx): badge, `DesktopUpdateBar`, download menu
- [src/components/chat/store.tsx](../src/components/chat/store.tsx): `ring` / `ringEnd` calls
- [src/components/chat/Huddle.tsx](../src/components/chat/Huddle.tsx): call window, `onRingAction`
- [src/components/chat/Tracking.tsx](../src/components/chat/Tracking.tsx): tracker configure and upload
- [src/lib/brand.ts](../src/lib/brand.ts): installer URLs, `DESKTOP_AUTO_UPDATE_SINCE`, `DESKTOP_RELEASE`

## Limitations and notes

- **Hardcoded release location.** `publish` in package.json and `DESKTOP_RELEASE` in brand.ts both name the GitHub repo
  directly. Moving the repository means updating both.
- **A leftover `runtime-config.json` wins.** The file is gitignored, but a local copy left over from packaging
  overrides `WORKCHIME_URL` on `npm start`, so a development run then loads production. Delete it for local work.
- **Windows signing** is prepared but off, and has not been tried with a real certificate (see Signing and notarization status).
- **No Linux target**, although `main.js` handles Linux badges and menus.
- The ring window is skipped when the main window is visible and focused; the web app's own dialog is shown then.
- Updater errors are ignored silently. There is no UI for "update available" or for checking manually.
- Daily reload and deployment reload happen only while the app is unused. A user who never idles keeps the old web bundle.
- Only one screen-share picker at a time. Screen sources with no name are dropped.
