# AGENTS.md

This file provides guidance to AI coding assistants when working with code in this repository.

## Project Overview

MusicDance is a desktop music player with real-time audio visualization. It runs as a Tauri app or in a browser. The UI is entirely in Simplified Chinese.

## Commands

| Command | Description |
|---------|-------------|
| `npm run dev` | Vite dev server on port 5173 (browser-only mode) |
| `npm run build` | Vite production build to `dist/` |
| `npm run tauri:dev` | Launch the Tauri app with Vite (desktop dev) |
| `npm run tauri:build` | Build desktop packages to `src-tauri/target/release/bundle/` |

There are no tests, linting, or type-checking configured.

## Architecture

**Module system**: ES modules for the frontend (`src/`), Rust for the Tauri backend (`src-tauri/`).

**Entry flow**: `index.html` → `src/app.js` (animation loop, resize, window controls) → imports `controls.js`, `renderer.js`, `glowlayer.js`.

**Key modules**:
- `src/controls.js` — All UI logic, audio loading, playlist rendering, lyrics, cover art. Contains the global `state` object and `els` DOM cache. Largest and most complex file.
- `src/renderer.js` — Canvas 2D visualization: background, radial frequency bars, membrane, shockwaves, particles, vignette.
- `src/glowlayer.js` — WebGL glow/bloom overlay with custom GLSL shader.
- `src/beatdetector.js` — Algorithmic beat detection from FFT data, drives shockwaves and particles.
- `src/lyrics.js` — Embedded lyrics extraction (ID3, FLAC, WAV) and LRC parsing.
- `src/media.js` — Album art extraction and dominant color palette computation.
- `src/playlist.js` — Playlist class (next/prev/shuffle, folder loading via IPC).
- `src/visualizerManager.js` — Preset host bridge: loads presets from the Tauri backend, inlines `src/visualizerSdk.js` into an opaque-origin `sandbox="allow-scripts"` iframe, and relays events/actions over `postMessage`. Computes missing required controls (`playPause`/`prev`/`next`/`seek`/`settings`) declared through `PlayerBar` so the host can render a fallback control bar containing only the missing ones.
- `src/visualizerSdk.js` — Sandbox-side `$musicDance` SDK inlined into preset documents; provides event subscriptions, control methods, UI hooks, and the `PlayerBar` base class presets extend.
- `src/particles.js` — Particle system (max 250), spawned on beats.

**Tauri layer**:
- `src/desktop.js` — Native dialogs and typed command names for library scanning, settings, presets, and system audio capture. Exports `null` in browsers.
- `src-tauri/src/` — Rust commands, legacy-compatible settings and presets directory, and Windows WASAPI loopback. Window actions use Tauri core permissions in `src-tauri/capabilities/default.json`.

**Visualization pipeline** (per animation frame):
1. Read FFT frequency data from Web Audio `AnalyserNode`
2. `beatdetector.js` computes pulse/beats from bass frequencies
3. `renderer.js` draws Canvas 2D scene (bars, membrane, shockwaves, particles)
4. `glowlayer.js` composites WebGL glow overlay

## Conventions

- No framework — vanilla JS with direct DOM manipulation.
- Single mutable `state` object in `controls.js` holds all app state.
- CSS in `styles/main.css` (plain CSS, custom properties, no preprocessor).
- Recognized audio formats: mp3, wav, ogg, flac, aac, m4a, wma, webm, opus; decoding depends on the webview.
- `src/shims/empty.js` stubs Node.js modules (`fs`, `path`, `stream`) so `jsmediatags` bundles for browser builds.
- User-facing strings are in Simplified Chinese.
