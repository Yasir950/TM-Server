import { createSign } from "node:crypto";

// Revokes a Sign in with Apple token when its owner deletes their account, as Apple requires.
// Env: APPLE_SIGN_IN_KEY_ID and APPLE_SIGN_IN_PRIVATE_KEY (the Sign in with Apple .p8 key, \n escapes allowed),
// APPLE_TEAM_ID (falls back to APNS_TEAM_ID), APPLE_SIGN_IN_CLIENT_ID (the Services ID Supabase signs in with).

const clientId = () => process.env.APPLE_SIGN_IN_CLIENT_ID || "app.workchime.signin";
const teamId = () => process.env.APPLE_TEAM_ID || process.env.APNS_TEAM_ID;

// Apple's "client secret" is a short-lived JWT signed with the key
function clientSecret() {
  const team = teamId();
  const kid = process.env.APPLE_SIGN_IN_KEY_ID;
  const pem = process.env.APPLE_SIGN_IN_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!team || !kid || !pem) throw new Error("APPLE_SIGN_IN_KEY_ID, APPLE_SIGN_IN_PRIVATE_KEY or APPLE_TEAM_ID is not set");
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: "ES256", kid })}.${b64({ iss: team, iat: now, exp: now + 300, aud: "https://appleid.apple.com", sub: clientId() })}`;
  return `${body}.${createSign("SHA256").update(body).sign({ key: pem, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

// Throws when Apple refuses or can't be reached
export async function revokeAppleToken(refreshToken: string) {
  const res = await fetch("https://appleid.apple.com/auth/revoke", {
    method: "POST",
    body: new URLSearchParams({ client_id: clientId(), client_secret: clientSecret(), token: refreshToken, token_type_hint: "refresh_token" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Apple answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}
