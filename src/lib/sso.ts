import { supabase } from "@/lib/supabase";
import { appHref } from "@/lib/domains";

// Google and Microsoft sign-in. "azure" is what Supabase calls Microsoft (Entra ID) accounts.
export type SsoProvider = "google" | "azure";
export const SSO_NAME: Record<SsoProvider, string> = { google: "Google", azure: "Microsoft" };
// Each shows once it is set up in Supabase (docs/authentication.md)
export const SSO: SsoProvider[] = [
  ...(process.env.NEXT_PUBLIC_GOOGLE_SIGN_IN === "1" ? (["google"] as const) : []),
  ...(process.env.NEXT_PUBLIC_MICROSOFT_SIGN_IN === "1" ? (["azure"] as const) : []),
];
export const signInWith = (provider: SsoProvider, redirectTo = appHref("/")) =>
  supabase.auth.signInWithOAuth({ provider, options: { redirectTo, ...(provider === "azure" && { scopes: "email" }) } });
