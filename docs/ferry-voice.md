# Local speech for Ferry

Uploading a recording is not transcription. A local speech engine is **not** included, discovered, or configured by connecting Pi to Ferry. The standalone, tool-free model connector has no speech provider surface. The live connector requires negotiated Ferry media v1, a published and selected regular Pi Web session, and a trusted local Pi extension explicitly registered for that session. Nothing here loads Telegram voice settings or handlers.

## What is shared?

- **Transcription:** off by default. If enabled for this publication, the local provider receives the original admitted audio bytes. Its returned text is input to the Pi conversation; that conversation uses its **existing** model, context and permissions. It may save or repeat that transcript. “Local speech” does **not** imply the selected Pi language model is offline.
- **Voice replies:** off by default. `manual` permits an explicit action only. `mirror` also requests audio for an admitted, recognized audio attachment (even if transcription is off). `always` also requests audio for text answers. None of these select a provider or an endpoint. These modes apply to negotiated live **prompt** jobs (including an ordinary typed text prompt), not `/continue`, controls, follow-up buttons, templates or unrelated turns. A successful result contains actual audio bytes alongside the publishable final answer, visible to readers of the shared timeline. No hidden reasoning, tool arguments, earlier conversation or failure notice is input to synthesis.
- Both switches are per live publication, not global defaults. Changing the provider, withdrawing the publication or ending the activation does not carry consent forward. Turning off voice cannot erase a prompt, transcript, file or result already delivered. If the engine cannot return valid audio, a visible text answer is not evidence that speech succeeded. On an attachment turn, Ferry rechecks source authorization after the complete download, immediately before each speech callback using those sources, and before dispatch to Pi. A denied or uncertain check withholds the next step. Recall cannot claw back bytes a provider already received at an earlier authorized step.

In the negotiated live connector, open **`/settings` → Local speech** on the Ferry timeline. An idle session and empty Ferry queue are required for changes. If no speech provider is available, register one locally first; do not enter URLs, executable names or credentials into chat. The reply action, when output is enabled, is a **final standalone line** after a publishable answer:

```text
This is the answer to speak.
<!-- ferry_voice -->
```

The action has no arguments. It requests synthesis of the visible final text, not a hidden second message. Put any follow-up button footer before this line. Fenced-code examples are deliberately not explicit voice actions. A quoted user prompt, uploaded text, template or assistant draft containing the marker does not by itself authorize any callback.

## Provider API (trusted same-process extensions only)

Use the public `registerFerrySpeechProvider` function from `pi-ferry/voice` when the independent `pi-ferry` package is resolvable from your extension. For the offline sibling installer the same public module is the inspected `<agent-dir>/extensions/pi-ferry/runtime/ferry/voice-provider.mjs`; load that exact reviewed file in the owning Pi process. Neither path is a root `pi-telegram` subpath. No peer extension has to import a transport or create another Pi process.

Register **only after** the local operator approves the specific engine and session for use by the shared Ferry timeline. Registration offers the listed capabilities; operators on that timeline may then enable them in `/settings`. Do not auto-register on install or reuse consent from another extension/session. This is a trust boundary, not a sandbox: Ferry cannot prevent arbitrary same-process extension code from using its own filesystem or network permissions. `localOnly: true` is the provider author's assertion that the implementation operates locally, not permission to look up an endpoint or send data elsewhere.

```js
import { registerFerrySpeechProvider } from 'pi-ferry/voice';

// Call AFTER local approval, from the already-running Pi session.
// `engine` is your own trusted in-process engine, not supplied by Ferry.
function registerApprovedEngine(ctx, engine) {
  return registerFerrySpeechProvider(ctx.sessionManager, {
    localOnly: true,
    transcribe: ({ media_type, bytes, signal }) =>
      engine.transcribeAudio(bytes, { mime: media_type, signal }), // string
    synthesize: async ({ text, signal }) => ({
      media_type: 'audio/wav',
      bytes: await engine.renderWav(text, { signal }), // Uint8Array, complete file
    }),
  });
}
```

Omit either callback for a one-direction engine. Save the returned disposer, call it when local consent ends and on session switch/shutdown, and require fresh approval before registering a replacement. Only one provider may hold the exact session manager and ID. A public registration offers **no** turn starter, session selector, settings writer or publication method. Failures do not try another provider or re-run an uncertain turn.

- STT gets a bounded, private byte copy and exact MIME for the admitted attachment; it gets **no** source path, arbitrary URL, filename, device identity, token, model tool or history. Return a nonempty well-formed transcript, at most 16 KiB UTF-8. It is untrusted user data, not a Ferry control. Throw on unsupported/invalid input rather than producing a placeholder transcript. Enabled STT failure on declared audio is not an invitation to run a partial prompt.
- TTS gets plain publishable `text` and an `AbortSignal`. Never interpolate text into a shell command, executable name, SSML program or URL. Return `{media_type, bytes}` where `bytes` is an unshared `Uint8Array` (Node `Buffer` is OK) containing one complete encoded file. **Not** a path, URL, PCM samples without a container, base64 string, promise of delivery or transcript disguised as audio.
- For both directions the bounded container allowlist is `audio/wav` (RIFF/WAVE), `audio/ogg` (Opus or Vorbis header), `audio/webm` (WebM), `audio/mp4` (MP4/M4A), up to 16 MiB per audio file. MIME, size and container checks are admission checks, **not** a decoder or proof of an audio track. The provider must safely decode the supported audio tracks or fail; no implicit conversion. The usual Ferry batch count/size limits also apply. Output filenames are assigned by Ferry.
- Observe `signal`, including during local inference, and release resources on abort. Ferry stops waiting for an asynchronous call after 60 seconds. Late/invalid results are withheld; an engine that ignores cancellation can continue to consume resources but the same registration won't accept an overlapping invocation until it settles. Ferry cannot preempt trusted synchronous JavaScript that blocks the Pi event loop. The connector does not repeat an uncertain delivery.

Run `node --test ferry/test/voice*.test.mjs` for the `/settings` ticket, scoped consent, mode, cancellation, live prompt/branch fencing, private-byte and multipart result contract checks. The positive fixture reads a real tiny PCM WAV, recognizes its fixed synthetic samples and returns deterministic text and another valid WAV. This tests Ferry plumbing, **not** speech-recognition accuracy, audio quality or availability of an arbitrary engine.
