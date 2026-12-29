import { supabase, type Attachment } from "@/lib/supabase";

// Records a call in this person's app: everyone's voice mixed together, and the screens and cameras drawn onto one
// picture. The media is peer to peer, so there is no server that could do it. Sent to the conversation when it stops.

export type RecordingInput = { audio: MediaStream[]; video: MediaStream[] };
const W = 1280;
const H = 720;
const TYPES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];

export const canRecord = () => typeof MediaRecorder !== "undefined" && TYPES.some((t) => MediaRecorder.isTypeSupported(t));

export function recordCall(read: () => RecordingInput, maxBytes: number, onStop: (file: File, seconds: number) => void) {
  const ctx = new AudioContext();
  const mix = ctx.createMediaStreamDestination();
  const sources = new Map<MediaStreamTrack, MediaStreamAudioSourceNode>();
  const videos = new Map<MediaStreamTrack, HTMLVideoElement>();
  const canvas = Object.assign(document.createElement("canvas"), { width: W, height: H });
  const g = canvas.getContext("2d")!;

  // People come and go, mute and share while it records, so what goes in is read again on every frame
  const frame = () => {
    const input = read();
    const heard = new Set(input.audio.flatMap((s) => s.getAudioTracks()).filter((t) => t.readyState === "live"));
    for (const t of heard)
      if (!sources.has(t)) {
        const node = ctx.createMediaStreamSource(new MediaStream([t]));
        node.connect(mix);
        sources.set(t, node);
      }
    for (const [t, node] of sources) if (!heard.has(t)) {
        node.disconnect();
        sources.delete(t);
      }
    const seen = input.video.flatMap((s) => s.getVideoTracks()).filter((t) => t.readyState === "live");
    for (const t of seen)
      if (!videos.has(t)) {
        const v = Object.assign(document.createElement("video"), { muted: true, playsInline: true, srcObject: new MediaStream([t]) });
        v.play().catch(() => {});
        videos.set(t, v);
      }
    for (const [t, v] of videos) if (!seen.includes(t)) {
        v.srcObject = null;
        videos.delete(t);
      }
    g.fillStyle = "#0f172a";
    g.fillRect(0, 0, W, H);
    const cols = Math.ceil(Math.sqrt(seen.length)) || 1;
    const rows = Math.ceil(seen.length / cols) || 1;
    seen.forEach((t, i) => {
      const v = videos.get(t)!;
      if (!v.videoWidth) return;
      const [cw, ch] = [W / cols, H / rows];
      const k = Math.min(cw / v.videoWidth, ch / v.videoHeight);
      const [w, h] = [v.videoWidth * k, v.videoHeight * k];
      g.drawImage(v, (i % cols) * cw + (cw - w) / 2, Math.floor(i / cols) * ch + (ch - h) / 2, w, h);
    });
    if (!seen.length) {
      g.fillStyle = "#ffffff";
      g.font = "32px sans-serif";
      g.textAlign = "center";
      g.fillText("Voice call", W / 2, H / 2);
    }
  };
  frame();
  const timer = setInterval(frame, 1000 / 12);
  const picture = canvas.captureStream(12);
  const mr = new MediaRecorder(new MediaStream([...picture.getVideoTracks(), ...mix.stream.getAudioTracks()]), {
    mimeType: TYPES.find((t) => MediaRecorder.isTypeSupported(t)),
    videoBitsPerSecond: 1_000_000,
    audioBitsPerSecond: 64_000,
  });
  const chunks: Blob[] = [];
  let size = 0;
  const started = Date.now();
  mr.ondataavailable = (e) => {
    chunks.push(e.data);
    size += e.data.size;
    // Stops by itself before the file gets too large to send
    if (size > maxBytes * 0.97 && mr.state === "recording") mr.stop();
  };
  mr.onstop = () => {
    clearInterval(timer);
    picture.getTracks().forEach((t) => t.stop());
    videos.forEach((v) => (v.srcObject = null));
    ctx.close().catch(() => {});
    const type = mr.mimeType.split(";")[0];
    const stamp = new Date(started).toISOString().slice(0, 16).replace("T", " ").replace(":", ".");
    onStop(new File(chunks, `Call recording ${stamp}.${type.endsWith("mp4") ? "mp4" : "webm"}`, { type }), Math.round((Date.now() - started) / 1000));
  };
  mr.start(2000);
  return { stop: () => mr.state !== "inactive" && mr.stop() };
}

export async function sendRecording(channelId: string, userId: string, file: File, duration: number) {
  const path = `${channelId}/${crypto.randomUUID()}/${file.name.replace(/[^\w.-]+/g, "_")}`;
  const { error } = await supabase.storage.from("attachments").upload(path, file, { contentType: file.type });
  if (error) throw error;
  const attachment: Attachment = { name: file.name, path, size: file.size, type: file.type, duration };
  const { error: failed } = await supabase.from("messages").insert({ channel_id: channelId, user_id: userId, body: "Call recording", attachments: [attachment] });
  if (failed) throw failed;
}
