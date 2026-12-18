# WavePolyChrome

Polyphonic combo synthesizer by **Eric Tripper** — VST3 / AU / Standalone (JUCE 8), macOS (Intel + Apple Silicon,
10.13+) and Windows.

Divide-down full polyphony (every key playable at once) · four sections that layer freely: **Percussive** (piano,
harpsichord, honky-tonk, clavichord, electric and classic guitar, free synth), **Strings** (16' / 8' / 4' with
fast + slow delay-line ensemble), **Ensemble** (brass, reed, accordion with musette), **Vocal Chorus** (three detuned
generator sets, formant filters, double) · 8-stage phaser with emphasis · double octave · touch and aftertouch ·
pedal vibrato · noise routing.

v1.1: a drag-and-drop LFO on every panel (the knob turns) · global ADSR · XY EQ whose path replays at every key strike ·
Spatial width · FX page with the WaveTape tape echo and the WaveSky reverb · "black light" look · 53 factory presets in
7 categories (grid browser) + user presets.

- Manual: [docs/WavePolyChrome-Manual.pdf](docs/WavePolyChrome-Manual.pdf) · Install: [docs/INSTALL.md](docs/INSTALL.md)
- Try it in a browser: open `Resources/ui/index.html` (the page plays with Web Audio when it is not inside the plugin).
- Builds: GitHub Actions (`.github/workflows/build.yml`) — macOS .pkg (universal, auval + pluginval) and Windows VST3.
- Developer rules: [CLAUDE.md](CLAUDE.md)

Build locally: `python3 tools/build_ui.py && cmake -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build --config Release`

WavePolyChrome is an independent design inspired by the architecture of late-1970s combo string machines; it is not
affiliated with or endorsed by any instrument manufacturer.
