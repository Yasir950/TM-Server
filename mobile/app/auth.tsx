import { Redirect } from "expo-router";

// workchime://auth is the browser sign-in link (lib/browserSignIn), taken by the sign-in screen. If one arrives once
// already signed in (a second tap on "Open Workchime"), there is nothing to do: go home instead of "page not found".
export default function AuthLink() {
  return <Redirect href="/" />;
}
