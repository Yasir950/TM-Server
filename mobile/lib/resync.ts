// Realtime came back after a drop, or the app came back to the foreground: open conversations, meetings, projects and
// notifications refetch what they missed. ChatProvider fires it; each of them listens (same as the web app's
// onResync/emitResync in useMessages).
const listeners = new Set<() => void>();
export const onResync = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const emitResync = () => listeners.forEach((l) => l());
