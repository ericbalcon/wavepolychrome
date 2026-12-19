# WavePolyChrome — rules for working on this repo

WavePolyChrome is Eric's polyphonic combo synthesizer (divide-down string machine / combo architecture of the
late-70s Italian combo keyboards, independent design, no third-party branding): VST3 / AU / Standalone instrument,
JUCE 8, sold on Ko-fi. Interface in English. Eric speaks French.

**Brand name: always "Eric Tripper"** — the vendor shown in DAWs (COMPANY_NAME), installer, manual, README, any text
a user sees. (Internal ids `com.trippermusic.*` and the `Documents/TripperMusic/` folder stay as they are.)

## Architecture
- `Source/PolyEngine.h` — header-only native engine (namespace `wpc`): divide-down generator (12 free-running
  top-octave masters, every octave phase-locked, full polyphony), 4 sections — Percussive (6 voices + Free, per-key
  percussive envelope, guitar VCF swept by a shared ADSR, honky-tonk delay, tremolo), Strings (16'/8'/4' saws,
  AR, brilliance, fast delay-line ensemble), Ensemble (Brass/Reed/Accordion, shared VCF driver, musette), Vocal
  Chorus (three detuned generator sets, formant bank + resonant VCF, own output path, never phased) — slow delay
  lines (MODULATION tabs), 8-stage phaser with feedback (120 Hz .. 7.7 kHz), noise routing, double octave, touch +
  aftertouch, pedal vibrato. v1.1: 6 panel LFOs (`LFOS[]`, re-run `recalc()` on the modulated copy `eff[]` every
  16 samples), global ADSR per key (`ae/ast`, off by default), Spatial width (M/S + 2 allpasses, mono-compatible),
  XY EQ (Simper bell whose freq/gain follow 16 path points, restarted at every keyOn), then `FxChain`:
  WaveTape (`Source/fx/TapeEngine.h`) -> WaveSky (`Source/fx/WaveSkyEngine.h` + `Mapping.h`, 8 machines, no
  Geometry), then the soft output knee + meters. Effects that are off fade out then stop running.
  Control rate = 16 samples. **No allocation or locks in `render()`.**
- `Resources/ui/src/worklet.js` — the same engine in JS (AudioWorklet, ScriptProcessor fallback), used only when
  the page runs in a browser. `Resources/ui/src/fx_dsp.js` = JS copies of the WaveTape / WaveSky engines (`FXChain`),
  prepended to the worklet by `build_ui.py`. **Any DSP change goes in BOTH languages**; the C++ matches the JS within
  1 dB RMS on every section/preset (measured 0.03 dB on the v1.1 features). Source/fx/* are copies of Eric's
  WaveTape / waveSky repos (one addition each: `startByp`, `setBypassState`).
- Parameters: the `PDEF` table in `Resources/ui/src/template.html` is the source of truth (0..1 knobs, on/off tabs,
  choices; 144 in v1.1). `node tools/gen_params.js` regenerates `Source/Params.h` (LFO dest choices come from `LFO_T`,
  FX menus from `CHOICES` in gen_params.js). **Never rename or remove a parameter id after
  release** (host automation); add new ones at the end.
- `Resources/ui/src/{template.html,worklet.js}` → `python3 tools/build_ui.py` → `Resources/ui/index.html`
  (single ASCII file, embedded as binary data). Always rebuild index.html after editing.
- The HTML is the **UI only** inside the plugin. `PLUGIN = !!(window.__JUCE__ && window.__JUCE__.backend)`;
  in plugin mode no AudioContext is created and Web MIDI is off (MIDI comes from the host).
- UI → native `emitEvent('ui', {type,...})`: hello, param {id,v,g:begin|drag|end|''}, setAll {values,presetName},
  presetName, presetList, presetSave {name,data}, presetDelete {name}, note {n,v,on}, wheel, at, bend, panic,
  size {scale}, log. Native → UI: state {values,presetName,scale,version}, params (host automation diff, 30 Hz),
  mod {pk,na,rl,rr,pl,pr,lp[6],ex,ey,eu} (30 Hz: meters, LFO phases, XY EQ point), presetList {presets:[{name,data}]}.
- The UI sends nothing before the native `state` arrives (`restored` flag).
- UI note/wheel events reach the audio thread through a lock-free FIFO.
- State = APVTS + presetName + uiScale. User presets: `Documents/TripperMusic/WavePolyChrome/Presets/<NAME>.wpchrome`
  (same JSON as the browser export). UI errors: red bar + `Documents/TripperMusic/WavePolyChrome/ui-errors.txt`.
- Codes: `PLUGIN_MANUFACTURER_CODE Trip`, `PLUGIN_CODE Wpch`, AU type `aumu`. Never change them after release.

## Website demo
- `python3 tools/build_ui.py && python3 tools/build_demo.py <website>/play/wavepolychrome.html` writes the demo page of
  erictrippermusic.com (repo ericbalcon/website): the same page with `window.WC_DEMO=true` -> 10 factory presets
  (`DEMO_PRESETS` in template.html), Save becomes "Full version" (Ko-fi shop), Export / Import hidden, no USER column.
  `DEMO` is always false in the plug-in (`window.__JUCE__`) and in the node tools. Rebuild the demo after a UI change.

## Manual
- The user manual is **always a PDF**: `docs/WavePolyChrome-Manual.pdf`.
- Eric wants the manual to name the **Farfisa Polychrome** (1978) as the instrument WavePolyChrome is based on, with
  the trademark / non-affiliation note (chapter 1, cover line, specifications). The plugin UI itself stays unbranded.
- Build: `python3 tools/build_ui.py` → `python3 tools/shoot_manual.py` (screenshots) → `node tools/gen_manual.js`
  (writes docs/manual/manual.html; parameter/preset tables generated from template.html) →
  `python3 tools/build_manual.py` (PDF). Never edit manual.html by hand; update gen_manual.js and rebuild.

## Factory presets
- 53 presets in 7 categories (`CATS`, `pre(name, o, cat)`), shown in a grid browser (click the LCD). Level-matched
  (sustained about -23 dBFS RMS, percussive about -21 on the attack): re-measure after a DSP change.
- Every preset has a little WaveSky reverb (Hall, Plate on keys/guitars); no tape echo unless the sound is built on it.

## Eric's preferences (UI)
- No sliders; machined knobs; a knob driven by a panel LFO must TURN (pointer + ring), not only show an arc.
- Look (v1.1): "black light" — near-black panel, UV violet accents/glow, red LEDs, red curves in the ADSR and XY EQ
  displays, the two red VU meters (TripperVoxer style) unchanged. Menus that open on click, never arrow selectors.
- When Eric says a control "does nothing" he means it is not audible: measure the audible difference before replying
  (e.g. the phaser only treats the sections sent to it — the PHASER ON button routes the playing sections).
- Always deliver the HTML file too, not only the online page.

## macOS / Audio Unit checklist (Eric's Mac: Intel, macOS Catalina 10.15.7)
- `CMAKE_OSX_DEPLOYMENT_TARGET=10.13` (not 11), universal `arm64;x86_64`; CI checks `lipo` + x86_64 minos ≤ 10.13.
- Avoid libc++ features missing on 10.13 (std::filesystem, std::format, optional::value throwing paths, atomic wait).
- WebKit of Catalina: no `color-mix()`, `:has()`, CSS nesting, `@container`, `inset`, flex `gap`, `Array.at`,
  `structuredClone`, `?.`, `??`; no bare `{ }` block around page code (IIFE); no alert/confirm/prompt;
  focus rings removed. `tools/build_ui.py` refuses the main offenders.
- Stage scaled from innerWidth/innerHeight, never to 0, refitted every frame. Editor: `setSize()` before `goToURL()`.
- Editor size: fixed scales 75-200 % of 1600x900 from the SIZE menu (plug-in only, `size {scale}`), saved in `uiScale`;
  `uiScale` 0 (default) = the largest scale that fits the screen. Canvases are drawn at devicePixelRatio x stageScale
  so every size stays sharp. Knobs: drag up OR right = more (also horizontal trackpad scroll).
- Ad-hoc codesign + `codesign --verify --deep --strict`.
- `.pkg` installer (pkgbuild + productbuild), `BundleIsRelocatable=false` added, min OS 10.13, x86_64+arm64.
- postinstall: `killall -9 AudioComponentRegistrar` + remove old manual copies of WavePolyChrome only.
- **NEVER delete the AU caches** anywhere — CI greps for it. **Bump `VERSION` in CMakeLists.txt at every release**.
- CI (macos-15): universal + minos check, codesign, pkg install, `auval -strict aumu Wpch Trip` arm64 and
  x86_64 (Rosetta), pluginval strictness 5 on VST3 + AU, standalone screenshot + ui-errors log.
- Windows: WebView2 static (`NEEDS_WEBVIEW2`, nuget 1.0.1901.177), user data folder in temp, static CRT,
  `/utf-8`, artifact contains the `WavePolyChrome.vst3` folder itself; pluginval strictness 5.
- Upload-artifact drops exec bits: ship the .pkg and `ditto` zips only.

## Process
1. `python3 tools/build_ui.py`, test the page in a browser and with a mocked `window.__JUCE__`.
2. Build locally (Linux: `cmake -B build -G Ninja -DJUCE_DIR=<juce>`), run pluginval (xvfb-run).
3. Push, read the GitHub Actions logs, report every check.
4. Releases: Eric creates the tag `vX.Y.Z` (Releases > Draft a new release); the workflow attaches the zips.
5. Licensing: JUCE 8 closed-source commercial use needs the matching JUCE licence (else AGPLv3). This repo is public.
