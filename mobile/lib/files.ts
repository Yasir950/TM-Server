import { useCallback, useEffect, useState } from "react";
import { Alert, Linking } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { supabase } from "./supabase";
import { friendlyError } from "./errors";

// Storage object keys only take a safe subset of ASCII, so names like "Résumé.pdf" or "報告.docx" were refused.
// The key gets a sanitized name; the attachment keeps the real one for display and download (same as the web app).
export function storageName(name: string) {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot + 1)] : [name, ""];
  const clean = (s: string) =>
    s
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^[_.]+|[_.]+$/g, "");
  const safeExt = clean(ext).slice(0, 16);
  const safeStem = clean(stem).slice(0, 100) || "file";
  return safeExt ? `${safeStem}.${safeExt}` : safeStem;
}

// The bytes of a picked file. For a file it can't find, fetch answers with an error page instead of failing, which would
// be uploaded as if it were the file. Decoded: Expo Go's folder has "%" in its name, which fetch decodes once itself.
export async function readFile(uri: string) {
  let r = await fetch(uri);
  if (!r.ok) r = await fetch(decodeURIComponent(uri));
  if (!r.ok) throw new Error("This file can't be read. Try picking it again.");
  return r.arrayBuffer();
}

// PDFs, documents, videos and other files open in the in-app browser, over the screen, with a link signed at the tap.
// iOS previews PDF and Office files there; Android shows PDFs, and downloads what the browser can't display.
export async function openFile(path: string, name: string, bucket = "attachments") {
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, 3600);
  if (error) return Alert.alert(`Couldn't open ${name}`, friendlyError(error));
  // createTask: false keeps it in this app on Android, so Back returns to the conversation
  await WebBrowser.openBrowserAsync(data.signedUrl, { createTask: false, presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET }).catch(() =>
    // A phone with no browser that can open inside an app
    Linking.openURL(data.signedUrl).catch(() => Alert.alert(`Couldn't open ${name}`)),
  );
}

// Signed links to a task's images, shared by the board, the task and its attachments. A link lasts an hour and is
// signed again after 55 minutes.
const signed = new Map<string, { url: string; at: number }>();
const FRESH = 55 * 60_000;
const fresh = (key: string) => {
  const s = signed.get(key);
  return s && Date.now() - s.at < FRESH ? s.url : null;
};

export function useSignedUrl(path: string, bucket: string): [string | null, () => void] {
  const key = `${bucket}/${path}`;
  const [url, setUrl] = useState(() => fresh(key));
  const sign = useCallback(async () => {
    const known = fresh(key);
    if (known) return setUrl(known);
    const { data } = await supabase.storage.from(bucket).createSignedUrl(path, 3600);
    if (!data) return;
    signed.set(key, { url: data.signedUrl, at: Date.now() });
    setUrl(data.signedUrl);
  }, [bucket, key, path]);
  useEffect(() => {
    sign();
  }, [sign]);
  // For an image's onError: a new link if this one has expired
  return [url, sign];
}
