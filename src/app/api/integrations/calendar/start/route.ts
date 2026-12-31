import { start } from "@/lib/integrations";

// POST with the caller's access token as Bearer → {url}: where to send them to connect
export const POST = (req: Request) => start(req, "google_calendar");
