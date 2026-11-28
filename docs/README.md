# pi-ferry documentation

## Use Ferry with Pi

- [Connect your running Pi Web](../README.md#connect-your-running-pi-web) — publish a real session, with its existing model, tools and context, using the dedicated [Ferry extension installer](ferry-pi-install.md). No second model or Telegram token.
- [Choose, withdraw or stop](../README.md#choose-withdraw-or-stop) — distinguish the selected conversation, locally shared sessions and the whole receiver.
- [Sending and returning files](../integrations/pi-ferry/PACKAGE.md#sending-and-returning-files) — ordered files, image input, generated downloads and shared-session privacy. [Local speech](ferry-voice.md) explains per-session consent, optional STT/TTS providers and voice modes.
- [Standalone quickstart](../ferry/README.md#standalone-quickstart) — run a separate tool-free worker with a loopback inference server. The [launch contract](../ferry/README.md#launch-contract), [controls](../ferry/README.md#standalone-commands) and [diagnostics](../ferry/README.md#stop-and-diagnose) apply to that worker.
- [Ferry Web and Server guide](https://github.com/Xalalau/ferry/blob/main/docs/user-guide.md#ai-compatibility) — **AI compatibility**, the shared Agent timeline and receipts. The [wire protocol](https://github.com/Xalalau/ferry/blob/main/docs/ai-connector-protocol.md) is open to any compatible connector.
- [Restricted Pi Web source integration](ferry-web-host.md) — optional tool-free wrappers for integrators with a controlled constructor. This is separate from connecting an actual Pi Web session.

## Telegram compatibility

These documents describe the retained Telegram implementation and its extension APIs. They are not prerequisites or a list of supported controls for Ferry. Pi loads `dist/pi-telegram/index.js` for the default Telegram extension; Telegram development uses `npm run build` before reloading that extension. The standalone Ferry worker is a different entrypoint.

- [Telegram companion guide](./telegram-companion.md) — original Telegram setup, features, command tables, safety and development workflow.
- [service-host.md](./service-host.md) — installed patch provenance, managed storage, isolated tests and the optional service-owned Web entrypoint.
- [architecture.md](./architecture.md) — Overview of the Telegram bridge runtime, optional profile isolation, queueing model and Normal/Priority/Steer plus Keep/Skip reaction policy, native Rich Markdown delivery, UI/compat rendering, interactive controls, [composable interaction-surface target contract](./architecture.md#composable-interaction-surfaces-planned), and [planned runtime self-healing](./architecture.md#runtime-self-healing-high-priority-planned)
- [public-api.md](./public-api.md) — Stable public API map: package entrypoints, commands, config, assistant markup, extension APIs, smoke examples, compatibility boundaries, the unreleased Confirm/Choice/Task View and Artifact contracts, and [planned declarative UI markup](./public-api.md#declarative-ui-markup-planned)
- [delivery.md](./delivery.md) — Target-aware companion delivery contract for operational views, logical message handles, target scopes, lifecycle fencing, and leader/follower transport
- [activity.md](./activity.md) — Normalized Pi lifecycle API for extension-owned reasoning, intermediate prose, tool activity, source identity, delivery contexts, and consumer policy examples
- [../.agents/skills/telegram-bot/SKILL.md](../.agents/skills/telegram-bot/SKILL.md) — Agent-facing Telegram Bot API lookup skill backed by a local full Bot API reference
- [../.agents/skills/domain-dag/SKILL.md](../.agents/skills/domain-dag/SKILL.md) — Project-local Domain DAG architecture skill and validator guidance
- [../skills/show-me/SKILL.md](../skills/show-me/SKILL.md) — Portable visual-explanation skill with Telegram phone-width Markdown and self-contained browser-artifact guidance
- [command-templates.md](./command-templates.md) — Portable command-template standard core
- [inbound.md](./inbound.md) — Local `pi-telegram` inbound text/media handler bus, programmatic inbound handlers, registered STT provider fallbacks, legacy `attachmentHandlers` compatibility, placeholders, and fallbacks
- [outbound.md](./outbound.md) — Local `pi-telegram` outbound-handler config, text/voice/button behavior, single-artifact Rich results, voice synthesis provider fallback priority, artifact outputs, and callback routing
- [compact-matrix-literal.md](./compact-matrix-literal.md) — Adaptive Button Literal / CML v4 standard for strict JSON objects, positional cells with disabled state, optional element commas, mixed bounded-depth matrices, atomic parsing, and renderer-owned width policy
- [generative-apps.md](./generative-apps.md) — Generative Apps runtime and wire contract for managed `.mjs` identity, inference-bypass bindings, persistent state timelines, bounded adapters, replacement, and lifecycle; agent operation lives in the bundled `generative-apps` Skill
- [callback-namespaces.md](./callback-namespaces.md) — Shared Telegram `callback_data` namespace standard for layered extensions
- [updates.md](./updates.md) — Update classification and runtime handler registry that lets layered extensions observe and consume Telegram updates without owning their own polling connection
- [multi-instance-bus.md](./multi-instance-bus.md) — Optional multi-instance Telegram bus architecture: profile-scoped transport, leader/follower routing, thread targets, instance slots, session-owned journal storage and sweeping, manual follower registration, and recovery semantics
- [sections.md](./sections.md) — Telegram Extension Sections Standard: registration contract, context ports, callback routing, navigation hierarchy, and demo reference for pi extensions that want Telegram UI surfaces
- [voice.md](./voice.md) — Voice integration guide: detection, reply policy, STT/TTS provider registration, provider-owned conversion, and transparent interception
- [ui-style.md](./ui-style.md) — Inline UI style guide for buttons, toggles, tabs, option lists, cards, and dialogs
