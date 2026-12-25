<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/twig_logo_transparent.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/twig_banner.png">
    <img src="docs/assets/twig_banner.png" alt="Twig" width="640">
  </picture>
</p>

<p align="center">
  <strong>An AI learning workspace: adaptive teaching, practice, spaced review, and a persistent knowledge graph.</strong>
</p>

<p align="center">
  <a href="https://github.com/amoghu1s1/twig/releases">Download</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="https://github.com/amoghu1s1/twig/issues">Issues</a>
</p>

<p align="center">
  <img src="docs/assets/screenshot-teaching-diagram.jpg" alt="Twig teaching session with math rendering and visual explanations" width="840">
</p>

| Practice & session recap | Read by sentence |
| :---: | :---: |
| ![Twig practice session with recap cards, progress strip, and adaptive dials](docs/assets/screenshot-check-plan.png) | ![Twig Read by sentence full-screen mode with blur spotlight, KaTeX math, and voice controls](docs/assets/screenshot-readings.jpg) |

| Mistakes review | Settings Studio & themes |
| :---: | :---: |
| ![Twig Mistakes review page with single-line filter toolbar and hairline grouped rows](docs/assets/screenshot-mistakes.png) | ![Twig Settings Studio with Live Appearance Studio and theme presets](docs/assets/screenshot-settings.png) |

> Twig is a fork of [LearnHarness](https://github.com/amosblomqvist/learnharness), renamed and packaged separately so both can run side by side. Original work © Amos Blomqvist, AGPL-3.0.

Twig uses AI agents to map what you already understand, plan a dependency-ordered path to your goal, and teach one reasoning step at a time. Instead of handing over a wall of explanation, it uses your answers, confidence, and thinking-out-loud notes to decide what comes next — carrying everything you learn forward in a local knowledge graph.

## How it works

1. **Measure.** Before teaching, the agent finds where your understanding ends across the concepts your goal depends on.
2. **Plan.** It builds a live dependency map from your starting point to your goal and adapts when your answers reveal something unexpected.
3. **Teach.** Each step builds on something you already grasp. You predict, read a clear explanation, and verify before moving on.
4. **Practice & review.** Dedicated practice sessions pose varied problems without naming the technique first. Completed practice feeds a local **FSRS-6** spaced-repetition queue, and misses flow into **Mistakes** for focused review.

## What's inside

### Teach, practice & review
- **Practice v2** — multi-format cards, live progress ledger, adaptive graders and hints, and keyboard-first answering.
- **FSRS-6 spaced review** — completed practice becomes a scheduled review queue without polluting the graph. [Review guide](docs/review-plan.md)
- **Mistakes review** — a calm, filterable workspace where misses are classified with Markdown/KaTeX analysis; the tutor has read-only access to target recurring gaps. The analyst is opt-out and cost-capped.
- **Code exercises in four languages** — runnable Python (bundled Pyodide), JavaScript/TypeScript (opaque-origin worker), and local C++ (`clang++`/`g++`) with bounded compile and run limits.
- **Capstone projects** — pitch a real build from graph propositions, lock a verifiable brief, and receive a read-only directory review and gap report.

### Read, discuss & create
- **Readings** — generate primers, overviews, deep dives, recaps, and node readings from a frozen lesson snapshot, with source-bound citations and passage **Discuss**. [Readings](docs/readings.md)
- **Read by sentence** — full-screen reading one sentence or nested list item at a time, with inline side-chat, blur/hide/dim spotlighting, adjustable type/width/spacing, callouts and LaTeX, optional ElevenLabs or browser voice, `Mod+R`, and `gg`/`G` navigation. [Keyboard](docs/keyboard.md#read-by-sentence)
- **Side questions, notes & rewind** — ask about any passage without derailing the lesson, keep quote-linked per-lesson notes, quote tutor prose into replies, and edit/rewind your last prompt or queued steer durably.
- **Scratchpad, calculator & inline SVG** — a Twig-native pressure-sensitive drawing sidebar, draggable scientific calculator, and inline SVG figures with silent contrast/geometry repair.

### Workspace, graph & design
- **Knowledge graph & exports** — propositions and reasoning chains carried across sessions with neighborhood focus, selection halos, tidy-graph proposals, and Anki / Obsidian exports. [Anki](docs/anki.md) · [Obsidian](docs/obsidian.md) · [Tidy graph](docs/tidy-graph.md)
- **Settings Studio & WCAG AA themes** — searchable settings shell with a Live Appearance Studio, 11 built-in presets tuned to clear WCAG AA across both page and card surfaces, Dark / Light / System mode, custom JSON import/export, centered reading columns, and a code-ligatures toggle. [Themes](docs/themes.md) · [Design system](docs/design-system.md)
- **Calm, unified UI** — bespoke in-house SVG icon kit, consistent 4px spacing/type/radii ladder, crisp keyboard focus indicators, and restrained motion that respects `prefers-reduced-motion`.

![Twig knowledge graph](docs/assets/knowledge-graph.png)

### Models, files & plugins
- **Bring any model runtime** — API keys, supported subscriptions (ChatGPT, GitHub Copilot, Grok), [Claude Code CLI](docs/claude-code.md), opt-in [Antigravity ACP](docs/antigravity-acp.md) native-agent integration, or any [custom OpenAI-compatible / local endpoint](docs/custom-providers.md).
- **Session attachments** — attach PDFs, EPUBs, images, and local files stored once by content hash with scoped readers; mark up learner images directly inside lessons. [Getting started](docs/getting-started.md)
- **Web research** — Tavily, Brave, Exa, Firecrawl, or hosted Ollama search under **Settings → Providers → Search**.
- **Plugin system v2** — extensible trusted-local plugin host shipping **Rich Code Blocks** (SMILES, ABC, TikZ) and **Anki & Obsidian Sync** as core plugins, plus bundled authoring docs and templates. [Plugin authoring](docs/plugin-authoring.md)

## Install

**[Download the latest Twig release](https://github.com/amoghu1s1/twig/releases)** for **Apple Silicon macOS**, **Windows x64**, and **Linux x64**.

| Platform | Package | Install |
| --- | --- | --- |
| macOS (Apple Silicon) | `Twig-<version>-arm64.dmg` | Open the DMG and drag **Twig** into **Applications**. Signed and notarized when release credentials are configured; Intel Macs are not supported. |
| Windows (x64) | `Twig-<version>-x64-setup.exe` | Run the per-user installer. Currently unsigned, so SmartScreen may show an “unknown publisher” warning. |
| Linux (x64) | `Twig-<version>-x86_64.AppImage` | `chmod +x Twig-*.AppImage` and run it. Primary Linux download; works on most x64 distros including Arch. |
| Debian / Ubuntu (x64) | `Twig-<version>-amd64.deb` | `sudo apt install ./Twig-*.deb`. Package-manager updates may ask for your password. |

Packaged apps update in-app via GitHub Releases (**Settings → General**). Twig does not publish to Homebrew, Flatpak, or AUR.

### First launch
1. Open Twig.
2. Open **Settings → Providers** and connect an API key, subscription, [Claude Code CLI](docs/claude-code.md), [Antigravity ACP](docs/antigravity-acp.md), or [custom/local endpoint](docs/custom-providers.md).
3. Pick **Strong**, **Cheap**, and **Vision** models under **Settings → Agent** (no factory defaults are pre-selected).
4. Start a teaching or practice session with what you want to learn.

## Your keys, your data

- **No Twig subscription or markup.** Usage is billed directly by your provider, CLI, subscription, or local server.
- **Local storage.** Chats, knowledge graph, settings, themes, and keys stay on your machine as inspectable plain files.
- **External services.** Configured LLM, dictation, and web-search providers receive the context needed for each request — local storage does not mean offline inference.
- **Inspectable prompts & open source.** System prompts are visible and editable. Licensed under AGPL-3.0.

## Development

```bash
npm ci
npm run plugins:setup
npm run dev        # http://localhost:3000
npm run test:agent # full test suite (dot reporter)
npm run typecheck  # tsc --noEmit
node scripts/ui-check.mjs --strict
```

See the [documentation index](docs/README.md), [development guide](docs/development.md), [architecture](docs/architecture.md), [keyboard shortcuts](docs/keyboard.md), [design system](docs/design-system.md), [plugin authoring](docs/plugin-authoring.md), and [desktop release runbook](docs/desktop-release.md).

Bug reports and feature requests: [GitHub Issues](https://github.com/amoghu1s1/twig/issues). Security reports: see [SECURITY.md](SECURITY.md).

## Credits & License

Twig builds on [LearnHarness](https://github.com/amosblomqvist/learnharness) by **Amos Blomqvist** (original work © Amos Blomqvist, AGPL-3.0).

Licensed under [AGPL-3.0](LICENSE).
