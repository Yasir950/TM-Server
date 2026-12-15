// Which deployment is live: the desktop app (desktop/main.js whenIdle) compares it with the one it loaded and reloads
// its window, while nobody is using it, when a new version of the web app has been deployed.
// Null where the host gives no deployment id (local development), so nothing reloads there.

export function GET() {
  const version = process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || process.env.NEXT_DEPLOYMENT_ID || null;
  return Response.json({ version }, { headers: { "Cache-Control": "no-store" } });
}
