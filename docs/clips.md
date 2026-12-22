# Clips (voice and video)

Clips are short voice or video recordings made right in the message composer and sent as ordinary message attachments.
Video clips can come from the camera or from a screen recording with microphone narration. Recording happens in the
browser with `MediaRecorder` (web and desktop); the mobile app records voice clips with `expo-audio` and video clips with
the system camera. There is no separate clips table or API: a clip is a file in the `attachments` storage bucket plus a
few extra fields on the message's attachment entry.

## What users can do

### Voice clip (web/desktop)

1. Click the microphone button ("Record an audio clip") in the composer bar. The `VoiceRecorder` takes over the composer.
2. A live level meter and timer show while recording, with a "max 5:00" hint.
3. **Finish recording** (green button) attaches the clip to the draft; **Discard (Esc)** throws it away.
4. The draft shows the clip with an `AudioPlayer` preview; send the message as usual (text is optional).

### Video clip (web/desktop)

1. Click the video button ("Record a video clip"). A "Record a video clip" modal opens with a live preview.
2. Choose **Camera** or **Screen**. Screen uses `getDisplayMedia` (30 fps, with system audio when offered) and mixes in the
   microphone when available. Closing the screen picker drops back to the camera; the browser's own "Stop sharing" ends the clip.
   On a plan whose file limit can't hold 5 minutes at full quality (Free), the camera records at 640x360 instead of 1280x720
   and the screen at 15 fps.
3. Record, stop, then **Retake** or attach ("Ready to attach"). Clips can be up to 5 minutes long; on a small-limit plan the hint
   adds "and <size> on the <plan> plan". A clip stopped by the size limit says "Stopped at <size>, the largest file the <plan>
   plan allows. Ready to attach".
4. **Discard** throws the recording away at once. Esc, a click outside the dialog or its close button ask first ("Discard clip")
   while recording or while a finished clip hasn't been attached; the recording carries on while the question is open.

### Playback

- Audio attachments render as `AudioPlayer`: play/pause, a waveform (recorded peaks, or a placeholder for uploaded audio),
  seeking (a `slider` with `aria-valuemax`/`aria-valuenow` and an "0:12 of 0:40" `aria-valuetext`; click it, or focus it and use
  the arrow keys for 5 seconds, Page Up/Down for a tenth of the clip, Home/End for the start/end), elapsed/total time, and a
  playback speed button cycling 1x, 1.5x, 2x.
- Video attachments render as an inline `<video controls>` (max height 320 px). `fixDuration` seeks to the end once so
  Chrome's duration-less WebM files become seekable with a known length.

### Limits

| Limit | Value | Source |
| --- | --- | --- |
| Clip length | 300 seconds (`MAX_CLIP_SECONDS`); recording stops and keeps the clip at the limit | [Clips.tsx](../src/components/chat/Clips.tsx) |
| Clip size | Recording (voice and video) stops and keeps the clip once it reaches 95% of the plan's `max_file_bytes` | [Clips.tsx](../src/components/chat/Clips.tsx) |
| Mobile video length | 300 seconds (`videoMaxDuration`) | [mobile Composer.tsx](../mobile/components/Composer.tsx) |
| File size | The plan's `max_file_bytes` per file, and the company storage quota | See [Plans and billing](plans-and-billing.md) and [Messaging](messaging.md) |

## How it works

- `useClipRecorder(kind, onDone, maxBytes)` opens the stream, picks the first supported MIME type, and records with `MediaRecorder`
  (`audioBitsPerSecond: 64_000`, plus a video bitrate for video), emitting data every second. `maxBytes` is the plan's
  `max_file_bytes`. `videoBitrate(maxBytes)` picks a rate low enough for a full 5-minute clip to fit the limit
  (85% of it, minus audio), clamped to 150 kbps-1 Mbps: about 175 kbps on Free (10 MB), 1 Mbps when there is no limit.
  Because encoders overshoot, the recorder also counts bytes and stops at 95% of `maxBytes` (`full` flag).

  | Kind | MIME preference order |
  | --- | --- |
  | Audio | `audio/webm;codecs=opus`, `audio/webm`, `audio/mp4`, `audio/ogg;codecs=opus` |
  | Video | `video/webm;codecs=vp9,opus`, `video/webm;codecs=vp8,opus`, `video/webm`, `video/mp4` |

- For audio, an `AnalyserNode` samples RMS levels every 100 ms; on stop they are downsampled to 48 peaks scaled to 0-1.
- On stop the chunks become a `File` named `voice-clip-YYYYMMDD-HHMMSS.webm` / `video-clip-….webm` (`.m4a`/`.mp4` for MP4).
  Its `{ duration, peaks }` is stored in the `clipMeta` WeakMap.
- [Composer.tsx](../src/components/chat/Composer.tsx) uploads each file to `attachments/<channelId>/<uuid>/<name>` and spreads
  `clipMeta.get(file)` onto the attachment, so the message stores
  `{ name, path, size, type, duration?, peaks? }` (`Attachment` type in [supabase.ts](../src/lib/supabase.ts)).
- [MessageItem.tsx](../src/components/chat/MessageItem.tsx) chooses `AudioPlayer` for `audio/*` and `<video>` for `video/*`
  attachments using a signed URL.
- Errors: no `getUserMedia` gives "Recording needs a secure (https) connection."; no `getDisplayMedia` gives "Screen recording
  isn't supported in this browser."; permission errors are translated by `mediaError`.

- Deleting a clip message removes its file: the client removes a message's files before deleting it, and the
  `messages_delete_files` trigger ([20261223030000_p2_files_notifications.sql](../supabase/migrations/20261223030000_p2_files_notifications.sql))
  drops the storage objects for any other path (soft delete via `deleted_at`, hard delete, retention, mobile).

## Data model

No dedicated tables. Clips use the `messages.attachments` JSON array and the `attachments` storage bucket described in
[Messaging](messaging.md). Extra attachment fields:

| Field | Type | Meaning |
| --- | --- | --- |
| `duration` | number (seconds, 1 decimal) | Clip length, so the player shows it before loading |
| `peaks` | number[] (48 values, 0.06-1) | Waveform for voice clips recorded in the web app |

## Configuration

None. Recording requires a secure context (HTTPS or localhost) and microphone/camera/screen permissions. In the desktop app,
screen recording goes through the desktop screen picker (see [Desktop app](desktop-app.md)).

## Platform differences

| | Web / desktop | Mobile |
| --- | --- | --- |
| Voice clip | `VoiceRecorder` with live meter and waveform peaks | Mic button: tap to record, tap again to attach (`expo-audio`, HIGH_QUALITY preset, `.m4a`, `audio/mp4`); clips under 1 second are dropped; stores `duration` but no `peaks` |
| Video clip | Camera or screen, in-app preview | "Record video clip" in the attach sheet opens the system camera (`expo-image-picker`, 300 s max) |
| Audio playback | `AudioPlayer` with waveform and speed | `AudioClip` in [MessageRow.tsx](../mobile/components/MessageRow.tsx) (`expo-audio`) |
| Video playback | Inline `<video>` | Shown as a file attachment with a film icon |

## Code map

- [Clips.tsx](../src/components/chat/Clips.tsx): `useClipRecorder`, `VoiceRecorder`, `VideoRecorder`, `AudioPlayer`, `fixDuration`, `clipMeta`, `MAX_CLIP_SECONDS`.
- [Composer.tsx](../src/components/chat/Composer.tsx): record buttons, draft previews, upload with clip metadata.
- [MessageItem.tsx](../src/components/chat/MessageItem.tsx): rendering audio/video attachments.
- [mobile/components/Composer.tsx](../mobile/components/Composer.tsx): mobile voice recording and video capture.
- [mobile/components/MessageRow.tsx](../mobile/components/MessageRow.tsx): mobile audio clip player.

## Limitations and notes

- No transcription, no server-side transcoding: recipients need a player that supports the recorder's format (WebM from
  Chrome/Firefox, MP4 from Safari).
- The 5-minute cap and the 95%-of-file-limit stop are enforced only in the client; the server sees an ordinary attachment
  (the plan's per-file limit still applies on upload).
- On Free the low video bitrate (~175 kbps) gives noticeably soft video, especially for screen recordings.
- Uploaded audio files (not recorded in the app) show a placeholder waveform.
- Mobile voice clips are added to the draft with `size: 0` (the recorder does not report a file size).
