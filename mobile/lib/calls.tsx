import type { ReactNode } from "react";
import { isExpoGo, supportsNativeCalls } from "./runtime";
import type { CallState } from "./calls-impl";

type NativeCalls = typeof import("./calls-impl");
const nativeCalls: NativeCalls | null = supportsNativeCalls ? require("./calls-impl") : null;

const EMPTY_CALL: CallState = {
  huddle: null,
  huddles: {},
  ring: null,
  setRing: () => {},
  notice: null,
  join: () => {},
  dismissRing: () => {},
  invite: () => {},
  callName: () => "",
  status: "waiting",
  linkDown: false,
  peerLost: false,
  people: [],
  connectedAt: null,
  error: "",
  me: { muted: false, sharing: false, camera: false, hand: false },
  speaker: false,
  toggle: () => {},
  setSpeaker: () => {},
  flipCamera: () => {},
  react: () => {},
  shareScreen: () => {},
};

export type Person = import("./calls-impl").Person;
export type Ring = import("./calls-impl").Ring;
export const REACTIONS = nativeCalls?.REACTIONS ?? ["👍", "❤️", "😂", "🎉", "👏", "😮", "🙏", "🔥"];

export function CallProvider({ children }: { children: ReactNode }) {
  if (!nativeCalls || isExpoGo) return <>{children}</>;
  const Provider = nativeCalls.CallProvider;
  return <Provider>{children}</Provider>;
}

export function useCall(): CallState {
  return nativeCalls && !isExpoGo ? nativeCalls.useCall() : EMPTY_CALL;
}
