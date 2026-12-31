import { connection } from "next/server";
import { configured } from "@/lib/integrations";

// Which integrations this server has the keys for, so the app doesn't offer ones that can't work
export async function GET() {
  await connection();
  const github = configured("github");
  return Response.json({ google_calendar: configured("google_calendar"), github, github_install: github ? `https://github.com/apps/${process.env.GITHUB_APP_SLUG}/installations/new` : null });
}
