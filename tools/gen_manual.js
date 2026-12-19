#!/usr/bin/env node
// Builds docs/manual/manual.html (then tools/build_manual.py prints it to docs/WavePolyChrome-Manual.pdf).
// Parameter, value-range, preset and automation tables are generated from Resources/ui/src/template.html and
// Source/Params.h, so the manual always matches the plugin. Run: node tools/gen_manual.js && python3 tools/build_manual.py
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..');
const tpl = fs.readFileSync(path.join(root, 'Resources/ui/src/template.html'), 'utf8');
const a = tpl.indexOf('var PDEF=['), b = tpl.indexOf('// AUDIO (standalone only');
const ctx = {}; vm.createContext(ctx);
vm.runInContext(tpl.slice(a, b) + '\nthis.R={PDEF:PDEF,DEF:DEF,FMT:FMT,PFMT:PFMT,PLBL:PLBL,FACTORY:FACTORY,P:P,CATS:CATS,TAPE_MODES:TAPE_MODES,SKY_MACH:SKY_MACH,SKY_AB:SKY_AB};', ctx);
const { PDEF, DEF, FMT, PFMT, FACTORY, P, CATS, TAPE_MODES, SKY_MACH, SKY_AB } = ctx.R;
const ver = (fs.readFileSync(path.join(root, 'CMakeLists.txt'), 'utf8').match(/project\(WavePolyChrome VERSION ([0-9.]+)/) || [])[1] || '1.0.0';
const hdr = fs.readFileSync(path.join(root, 'Source/Params.h'), 'utf8');
const PH = [...hdr.matchAll(/\{ "([a-z0-9_]+)", "([^"]+)", (\d), ([0-9.]+)f, (nullptr|"[^"]*") \}/g)].map(m => ({ id: m[1], name: m[2], kind: +m[3], def: +m[4], ch: m[5] === 'nullptr' ? null : m[5].slice(1, -1).split('|') }));
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = (id, v) => { const sv = P[id]; const o = {}; for (const k in DEF) o[k] = P[k]; P[id] = v; const r = FMT[PFMT[id]](v); P[id] = sv; return r; };
const fmtWith = (id, v, extra) => { const save = {}; for (const k in extra) { save[k] = P[k]; P[k] = extra[k]; } const r = FMT[PFMT[id]](v); for (const k in save) P[k] = save[k]; return r; };
const img = (f, cap, w) => `<figure${w ? ` style="width:${w}"` : ''}><img src="img/${f}"><figcaption>${cap}</figcaption></figure>`;
const ctl = rows => `<table class="ctl"><tr><th style="width:24%">Control</th><th>What it does</th><th style="width:24%">Range · default</th></tr>${rows.map(r => `<tr><td><b>${r[0]}</b></td><td>${r[1]}</td><td class="rg">${r[2] || ''}</td></tr>`).join('')}</table>`;
const rng = (id, x) => { const o = x || {}; return `${esc(fmtWith(id, 0, o))} … ${esc(fmtWith(id, 1, o))}<br><span class="dim">default ${esc(fmtWith(id, DEF[id], o))}</span>`; };
const onoff = id => `on / off<br><span class="dim">default ${DEF[id] > .5 ? 'on' : 'off'}</span>`;

// ---------------- factory presets table ----------------
const SEC = [['perc_on', 'Perc'], ['str_on', 'Strings'], ['ens_on', 'Ens'], ['cho_on', 'Chorus']];
const PV = ['Piano', 'Harpsichord', 'Honky Tonk', 'Clavichord', 'Electric Guitar', 'Classic Guitar', 'Free'], EV = ['Brass', 'Reed', 'Accordion'], CV = ['Chorus I', 'Chorus II', 'Chorus III', 'Free'];
const presetRows = FACTORY.map((f, i) => {
  const cat = f.cat || '';
  const p = f.p, parts = [];
  if (p.perc_on > .5) parts.push('Perc: ' + PV[p.perc_preset | 0]);
  if (p.str_on > .5) parts.push('Strings ' + ['16\'', '8\'', '4\''].filter((x, j) => p[['str_16', 'str_8', 'str_4'][j]] > .5).join('+'));
  if (p.ens_on > .5) parts.push('Ens: ' + EV[p.ens_preset | 0]);
  if (p.cho_on > .5) parts.push('Chorus: ' + CV[p.cho_preset | 0] + (p.cho_double > .5 ? ' double' : ''));
  const fx = []; if (p.perc_phase > .5 || p.str_phase > .5 || p.ens_phase > .5) fx.push('phaser' + (p.ph_fast > .5 ? ' fast' : '')); if (p.perc_mod > .5 || p.ens_mod > .5) fx.push('slow delay lines'); if (p.g_double > .5) fx.push('double octave'); if (p.g_noise_ph > .5) fx.push('noise → phaser'); if (p.perc_trem > .01) fx.push('tremolo'); if (p.g_vib_depth > .01) fx.push('vibrato'); if (p.sk_on > .5) fx.push('reverb ' + SKY_MACH[p.sk_mach | 0]); if (p.tp_on > .5) fx.push('tape echo'); if (p.eq_on > .5) fx.push('XY EQ'); if (p.adsr_on > .5) fx.push('ADSR'); ['perc', 'str', 'ens', 'cho', 'ph', 'g'].forEach(pn => { if ((p[pn + '_lfo_dest'] | 0) > 0) fx.push('LFO');});
  return `<tr><td class="n">${i + 1}</td><td class="dim">${esc(cat)}</td><td><b>${esc(f.name)}</b></td><td>${esc(parts.join(' · '))}</td><td>${esc(fx.join(', ') || '—')}</td></tr>`;
}).join('');

// ---------------- automation table ----------------
const autoRows = PH.map((p, i) => `<tr><td class="n">${i + 1}</td><td><code>${p.id}</code></td><td>${esc(p.name)}</td><td>${p.kind === 0 ? '0 … 100 %' : p.kind === 1 ? 'off / on' : esc(p.ch.join(' · '))}</td><td>${p.kind === 0 ? Math.round(p.def * 100) + ' %' : p.kind === 1 ? (p.def > .5 ? 'on' : 'off') : esc(p.ch[p.def | 0])}</td></tr>`).join('');

// ---------------- signal flow (SVG) ----------------
const box = (x, y, w, h, t, c, sub) => `<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="#fffaf0" stroke="${c}" stroke-width="2"/><rect x="${x}" y="${y}" width="${w}" height="5" rx="2" fill="${c}"/><text x="${x + w / 2}" y="${y + h / 2 + (sub ? -2 : 4)}" text-anchor="middle" font-size="12" font-weight="700" fill="#2a2016">${t}</text>${sub ? `<text x="${x + w / 2}" y="${y + h / 2 + 13}" text-anchor="middle" font-size="9.5" fill="#6b5a46">${sub}</text>` : ''}</g>`;
const ar = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#6b5a46" stroke-width="1.5" marker-end="url(#ah)"/>`;
const flow = `<svg viewBox="0 0 720 330" class="flow"><defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#6b5a46"/></marker></defs>
${box(10, 130, 120, 60, 'Master oscillator', '#8a7a64', 'pitch bend · vibrato')}
${box(150, 130, 110, 60, 'Divide-down', '#8a7a64', '12 notes × 9 octaves')}
${ar(130, 160, 150, 160)}
${box(300, 10, 140, 54, 'PERCUSSIVE', '#e8762b', 'per-key env · filter')}
${box(300, 82, 140, 54, 'STRINGS', '#d43d3d', 'per-key AR · brilliance')}
${box(300, 154, 140, 54, 'ENSEMBLE', '#e5b236', 'per-key AR · VCF')}
${box(300, 248, 140, 60, 'VOCAL CHORUS', '#8a5cd6', '3 detuned generator sets')}
${ar(260, 150, 300, 37)}${ar(260, 155, 300, 109)}${ar(260, 165, 300, 181)}
${box(150, 248, 110, 60, 'Osc 1 · 2 · 3', '#8a5cd6', 'choir generators')}${ar(205, 190, 205, 248)}${ar(260, 278, 300, 278)}
${box(470, 82, 110, 54, 'Fast delay lines', '#d43d3d', 'string ensemble')}${ar(440, 109, 470, 109)}
${box(470, 10, 110, 54, 'Slow delay lines', '#e8762b', 'MODULATION tabs')}${ar(440, 30, 470, 30)}
${box(470, 154, 110, 54, 'Phaser', '#2fb3a0', 'PHASER tabs')}${ar(440, 50, 470, 165)}${ar(525, 136, 525, 154)}${ar(440, 181, 470, 181)}
${box(470, 248, 110, 60, 'Choir ensemble', '#8a5cd6', 'own path, not phased')}${ar(440, 278, 470, 278)}
${box(610, 130, 100, 60, 'Main mixer', '#4f86d6', 'spatial · XY EQ · FX')}
${ar(580, 37, 610, 145)}${ar(580, 109, 610, 152)}${ar(580, 181, 610, 168)}${ar(580, 278, 610, 180)}
</svg>`;

// ---------------- knob value tables ----------------
const vt = (ids, extra) => { const pts = [0, .25, .5, .75, 1]; return `<table class="vt"><tr><th>Knob</th>${pts.map(p => `<th>${p * 10}</th>`).join('')}</tr>${ids.map(([id, lab]) => `<tr><td><b>${lab}</b></td>${pts.map(p => `<td>${esc(fmtWith(id, p, extra || {}))}</td>`).join('')}</tr>`).join('')}</table><p class="dim small">Knob positions 0 … 10 (fully left … fully right).</p>`; };

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>WavePolyChrome — User Manual</title>
<style>
@page{size:A4;margin:16mm 15mm 18mm 15mm}
*{box-sizing:border-box}
body{font-family:"Helvetica Neue",Helvetica,Arial,sans-serif;font-size:10.6pt;line-height:1.5;color:#231c14;margin:0}
h1{font-family:Georgia,"Times New Roman",serif;font-style:italic;font-weight:normal;font-size:27pt;margin:0 0 4mm;color:#2a1a0e;page-break-before:always;border-bottom:3px solid #2a1a0e;padding-bottom:2mm}
h1 .k{display:inline-block;width:12mm;height:3mm;margin-right:3mm;vertical-align:middle;border-radius:1mm}
h2{font-size:13.5pt;margin:6mm 0 2mm;color:#2a1a0e;letter-spacing:.02em}
h3{font-size:11pt;margin:4mm 0 1mm;color:#4a3826}
p{margin:0 0 2.5mm}
figure{margin:3mm 0 4mm;page-break-inside:avoid}
figure img{width:100%;display:block;border-radius:2mm;box-shadow:0 1mm 3mm rgba(0,0,0,.25)}
figcaption{font-size:8.5pt;color:#6b5a46;margin-top:1.5mm;text-align:center}
table{border-collapse:collapse;width:100%;margin:2mm 0 4mm;font-size:9.4pt;page-break-inside:auto}
tr{page-break-inside:avoid}
th{background:#2a1a0e;color:#f3ead6;text-align:left;font-weight:600;padding:1.6mm 2mm;font-size:8.6pt;letter-spacing:.04em}
td{border-bottom:1px solid #e3d9c6;padding:1.6mm 2mm;vertical-align:top}
td.rg{font-size:8.8pt;white-space:nowrap}
td.n{color:#8a7a64;width:8mm;text-align:right}
.dim{color:#8a7a64}.small{font-size:8.5pt}
code{font-family:Menlo,Consolas,monospace;font-size:8.6pt;background:#f3ecdf;padding:0 1mm;border-radius:1mm}
.note{background:#f6efe2;border-left:3px solid #e8762b;padding:2.5mm 3.5mm;margin:3mm 0;page-break-inside:avoid}
.tip{background:#eef6f4;border-left:3px solid #2fb3a0;padding:2.5mm 3.5mm;margin:3mm 0;page-break-inside:avoid}
.two{display:grid;grid-template-columns:1fr 1fr;grid-gap:6mm}
.vt td,.vt th{text-align:center}.vt td:first-child,.vt th:first-child{text-align:left}
.flow{width:100%;height:auto;margin:2mm 0 4mm}
ul,ol{margin:0 0 3mm;padding-left:6mm}li{margin-bottom:1mm}
.cover{height:262mm;position:relative;background:linear-gradient(180deg,#3e2011,#2a160b);color:#f3ead6;margin:-16mm -15mm 0;padding:22mm 18mm;page-break-after:always}
.cover .t{font-family:Georgia,serif;font-style:italic;font-size:52pt;line-height:1}
.cover .t b{font-weight:normal;color:#f08a3e}
.cover .s{letter-spacing:.42em;font-size:11pt;color:#cfc4ae;margin-top:4mm}
.cover img{width:100%;margin-top:22mm;border-radius:3mm;box-shadow:0 3mm 10mm rgba(0,0,0,.7)}
.cover .stripe{height:3mm;margin-top:10mm;background:linear-gradient(90deg,#e8762b 0 19%,#d43d3d 19% 34%,#e5b236 34% 51%,#8a5cd6 51% 71%,#2fb3a0 71% 84%,#4f86d6 84%)}
.cover .f{position:absolute;left:18mm;right:18mm;bottom:20mm;font-size:10pt;color:#cfc4ae}
.cover .f b{color:#f3ead6;font-size:13pt;letter-spacing:.1em}
.toc{columns:2;column-gap:10mm;font-size:10.5pt}.toc div{margin-bottom:1.5mm}
</style></head><body>

<div class="cover">
 <div class="t">WavePoly<b>Chrome</b></div>
 <div class="s">POLYPHONIC COMBO SYNTHESIZER</div>
 <div style="margin-top:3mm;font-size:11pt;color:#cfc4ae;font-style:italic">Based on the 1978 Farfisa Polychrome</div>
 <div class="stripe"></div>
 <img src="img/panel.jpg">
 <div class="f"><b>ERIC TRIPPER</b><br>User manual · version ${ver} · VST3 / AU / Standalone · macOS &amp; Windows</div>
</div>

<h2 style="margin-top:0">Contents</h2>
<div class="toc">
<div>1 · Welcome</div><div>2 · Installation</div><div>3 · Quick start</div><div>4 · How it works</div><div>5 · The panel</div><div>6 · Header: presets, meters, FX</div><div>7 · Percussive</div><div>8 · Strings</div><div>9 · Ensemble</div><div>10 · Vocal Chorus</div><div>11 · Phaser</div><div>12 · General</div><div>13 · LFOs</div><div>14 · ADSR (global envelope)</div><div>15 · XY EQ</div><div>16 · FX page: tape echo and reverb</div><div>17 · Playing: MIDI and computer keys</div><div>18 · Presets</div><div>19 · Sound design recipes</div><div>20 · Value tables</div><div>21 · MIDI implementation</div><div>22 · Automation parameters</div><div>23 · Troubleshooting</div><div>24 · Specifications</div>
</div>

<h1><span class="k" style="background:#e8762b"></span>1 · Welcome</h1>
<p><b>WavePolyChrome</b> is a polyphonic combo synthesizer based on the <b>Farfisa Polychrome</b>, the large combo
string synthesizer built in Italy by Farfisa from 1978. The Polychrome was a big, warm, totally polyphonic keyboard
that layered strings, brass, a percussive piano and an eerie synthetic choir in one instrument; only a few dozen
working units are thought to survive today. WavePolyChrome recreates its way of making sound — not its samples —
with a native engine that runs inside your DAW.</p>
<p>The engine follows the block diagram of the original's service manual (Farfisa SE 313): a master oscillator and
top-octave divider generating every key, separate percussion and "soft" envelope boards, the Percussive, Strings,
Ensemble and Vocal Chorus sections with their filters and drivers, the three oscillators of the choir generator,
the slow and fast delay lines, the phaser and the main mixer with its separate chorus output.</p>
<p>Everything is generated in real time: a master oscillator drives a <b>divide-down</b> generator, exactly like the
originals, so <b>every key can sound at the same time</b> and the octaves of a note are phase-locked. Four sections
draw on that generator and can be layered freely:</p>
<ul>
<li><b>Percussive</b> — piano, harpsichord, honky-tonk, clavichord, electric and classic guitar, plus a free synth voice.</li>
<li><b>Strings</b> — the string machine sound: 16', 8' and 4' saws through the fast and slow delay-line ensemble.</li>
<li><b>Ensemble</b> — brass, reed and accordion (with musette beating), with a resonant VCF that opens on every note.</li>
<li><b>Vocal Chorus</b> — the famous synthetic choir: three slightly detuned generator sets through formant filters,
with its own output path that never goes through the phaser.</li>
</ul>
<p>An eight-stage <b>phaser</b>, the <b>slow delay lines</b> (modulation), <b>double octave</b>, <b>touch</b> (velocity) and
<b>aftertouch</b>, a pedal-style <b>vibrato</b> and <b>noise</b> routing complete the instrument, as on the original.
Version 1.1 adds what the 1978 machine could not do: an <b>LFO on every panel</b> that you plug onto any knob, a
<b>global ADSR</b>, an <b>XY EQ</b> that replays a drawn path at every key strike, a <b>Spatial</b> width control and an
<b>FX page</b> with the WaveTape tape echo and the WaveSky reverb. ${FACTORY.length} factory presets in seven categories
show what it can do; your own presets are saved with one click.</p>
<div class="note"><b>About the original.</b> Farfisa and Polychrome are names and trademarks of their respective owners.
They are used here only to describe the instrument that inspired WavePolyChrome. WavePolyChrome is an independent
software design by Eric Tripper; it is not affiliated with, endorsed by or sponsored by Farfisa or its owners, and
it contains no samples or code from the original instrument.</div>

<h1><span class="k" style="background:#d43d3d"></span>2 · Installation</h1>
<h2>macOS (Intel and Apple Silicon, macOS 10.13 or later)</h2>
<ol>
<li>Unzip <code>WavePolyChrome-${ver}-macOS.zip</code> and open <code>WavePolyChrome-${ver}-macOS.pkg</code>.
The installer is not notarised by Apple yet:
<ul><li>macOS 14 and earlier: right-click the .pkg &gt; <b>Open</b>, then <b>Open</b> again.</li>
<li>macOS 15 and later: double-click, then <b>System Settings &gt; Privacy &amp; Security &gt; Open Anyway</b>.</li></ul></li>
<li>The installer puts the Audio Unit in <code>/Library/Audio/Plug-Ins/Components</code>, the VST3 in
<code>/Library/Audio/Plug-Ins/VST3</code> and the standalone application in <code>/Applications</code>. You can untick any of them.</li>
<li>Logic Pro: if WavePolyChrome does not appear, open <b>Logic &gt; Settings &gt; Plug-in Manager</b>, select
WavePolyChrome and click <b>Reset &amp; Rescan Selection</b> (only this plug-in is rescanned).</li>
</ol>
<h2>Windows 10 / 11 (64-bit)</h2>
<ol><li>Unzip <code>WavePolyChrome-${ver}-Windows.zip</code>.</li>
<li>Copy the <b>WavePolyChrome.vst3</b> folder to <code>C:\\Program Files\\Common Files\\VST3\\</code>.</li>
<li><code>WavePolyChrome.exe</code> is the standalone version. The interface uses Microsoft Edge WebView2, already present on Windows 10/11.</li></ol>
<h2>Updating</h2>
<p>Install the new version over the old one. Your user presets (<code>Documents/TripperMusic/WavePolyChrome/Presets</code>) are kept.</p>

<h1><span class="k" style="background:#e5b236"></span>3 · Quick start</h1>
<ol>
<li>Insert WavePolyChrome on an instrument track (or open the standalone app and pick your MIDI keyboard and audio
device in <b>Options</b>).</li>
<li>Play: the <b>Init</b> preset is a plain 8' string sound with a little reverb. Click the preset display to open the
preset browser and pick a sound from one of the seven categories.</li>
<li>Switch sections on and off with the <b>ON</b> button in each section's header. Layer the <b>Vocal Chorus</b> over the
<b>Strings</b> for the classic sound.</li>
<li>Turn a knob by dragging up/down (hold <b>Shift</b> for fine steps, <b>double-click</b> to reset, or use the mouse wheel).
Hover a knob to read its value.</li>
<li>Press <b>ON</b> on the <b>PHASER</b> panel: the sections that are playing go through the phaser. Then set its <b>Speed</b>.</li>
<li>Drag the round <b>LFO</b> jack at the bottom of a panel onto one of that panel's knobs: the knob starts moving.</li>
<li>Click <b>FX</b> (top left) for the tape echo and the reverb.</li>
<li>Click <b>SAVE</b>, type a name and press Enter: your preset appears under <b>USER</b> in the preset list.</li>
</ol>
${img('knob.jpg', 'A knob: drag up/down, read the value under it. The ring shows its position.', '30%')}

<h1><span class="k" style="background:#8a5cd6"></span>4 · How it works</h1>
<p>On a normal synthesizer each voice has its own oscillator, which limits polyphony. The Farfisa Polychrome, like the other combo machines of its time, worked like
electronic organs instead: a <b>master oscillator</b> fed a <b>top-octave</b> chip that produced the twelve notes of
the highest octave, and chains of <b>frequency dividers</b> derived every lower octave from them. All 61 keys are
always sounding inside the instrument; pressing a key simply opens that key's envelope. WavePolyChrome does the same,
with alias-free (polyBLEP) waveforms on every divided phase.</p>
${flow}
<p>Because all the octaves of a pitch come from one oscillator, the 16', 8' and 4' footages are perfectly phase-locked
— the source of the smooth, organ-like density of these machines. The pitch bend and the vibrato act on the master
oscillator, so they bend the whole instrument at once, exactly as on the original.</p>
<p>The <b>Percussive</b>, <b>Strings</b> and <b>Ensemble</b> sections each have an envelope per key, then a filter shared
by the section. The Ensemble VCF and the guitar filter of the Percussive section are driven by a shared envelope
that re-triggers on each new note, like the paraphonic "driver" boards of the original. The <b>Vocal Chorus</b> uses
<b>three extra generator sets</b> (oscillators 1, 2 and 3, as on the Polychrome's choir board), each very slightly detuned and slowly drifting — the beating
between them is what makes the choir sound like many voices.</p>
<p>The <b>fast delay lines</b> (string ensemble) and <b>slow delay lines</b> (modulation) are bucket-brigade style
chorus lines with three taps modulated 120° apart by a slow and a fast LFO. The <b>phaser</b> is an eight-stage
all-pass design with feedback ("Emphasis") sweeping 120 Hz … 7.7 kHz.</p>
<p>After the main mixer come the version 1.1 stages, in this order: <b>Spatial</b> (stereo width), <b>XY EQ</b>,
then the FX page — <b>WaveTape</b> echo into <b>WaveSky</b> reverb — and a soft output limiter.</p>

<h1><span class="k" style="background:#2fb3a0"></span>5 · The panel</h1>
${img('panel.jpg', 'The WavePolyChrome panel (preset “Full Combo”).')}
<p>The header holds the preset display, the buttons and two VU meters. Below it, three rows: <b>Percussive</b>,
<b>Strings</b> and <b>Ensemble</b>; <b>Vocal Chorus</b>, <b>Phaser</b> and <b>General</b>; then the <b>ADSR</b> and the
<b>XY EQ</b>. Each section has an <b>ON</b> button in its header; a section that is switched off is dimmed and uses no
CPU. The tape echo and the reverb are on a second page (<b>FX</b> button).</p>
<h2>Controls</h2>
<ul>
<li><b>Knobs</b> — drag up/down; Shift = fine; double-click = default; mouse wheel = small steps. Hover to read the value.
A knob driven by a panel LFO turns by itself and carries a small LFO badge; the built-in modulations (phaser
Speed, Tremolo, Ensemble, Vib Depth) show a moving light arc on the ring.</li>
<li><b>Push buttons</b> — the red LED lights when the button is on.</li>
<li><b>Menus</b> — voice, vowel, tape heads, reverb machine: click the box and pick from the list.</li>
<li><b>ON buttons</b> — in each section header.</li>
</ul>
<p>Every control is automatable from your DAW (see chapter 22) and is saved with your project.</p>

<h1><span class="k" style="background:#4f86d6"></span>6 · Header: presets, meters, FX</h1>
${img('header.jpg', 'Header: buttons, preset display, note display and the two VU meters.')}
${ctl([
  ['Preset display', 'Bank (FACTORY or USER), number and preset name; the line below lists the sections in use. An asterisk (*) means the preset has been edited since it was loaded. <b>Click it to open the preset browser.</b>'],
  ['Note display', 'The note you are playing and how many keys are held.'],
  ['SAVE', 'Saves the current sound as a user preset. Type a name in the dialog and press Enter (or OK). If the name already exists you are asked before it is overwritten. While you type, the computer keyboard does not play notes.'],
  ['EXPORT / IMPORT', 'Browser version: downloads the current preset as a <code>.wpchrome</code> file, or loads such files. (Inside the plug-in, user presets are files already — see below.)'],
  ['AUDIO', 'Browser version only: starts or pauses the audio engine.'],
  ['FX', 'Opens the FX page (tape echo and reverb, chapter 16). Its lamp is lit while one of the two effects is on.'],
  ['VU meters', 'Left and right output: needle in VU (0 VU = −18 dBFS), peak value in dBFS and a PEAK LED that lights near 0 dBFS.']
])}
${img('presets.jpg', 'The preset browser: one column per category, then your USER presets. Click ✕ to delete a user preset (you are asked to confirm). The keyboard keeps playing while it is open.')}
<h2>User presets</h2>
<p>In the plug-in and the standalone application, each user preset is a small file in
<code>Documents/TripperMusic/WavePolyChrome/Presets/&lt;name&gt;.wpchrome</code>, shared by every copy of the
plug-in (VST3, AU and standalone). You can copy these files to another computer or send them to a friend. The browser
version stores its presets in the browser and exports/imports the same file format.</p>

<h1><span class="k" style="background:#e8762b"></span>7 · Percussive</h1>
${img('percussive.jpg', 'The Percussive section.', '62%')}
<p>Struck and plucked sounds with a percussive envelope on every key (instant attack, then decay). The section has
six voices and a <b>Free</b> mode in which the filter and decay knobs are absolute settings — the section then works
as a polyphonic synthesizer.</p>
${ctl([
  ['Section switch', 'Turns the Percussive section on or off.', onoff('perc_on')],
  ['PIANO', 'Saw 8\' with square 4\' and saw 16\', warm low-pass. Brightness fades faster than the body, like a struck string.', ''],
  ['HARPSI', 'Square 8\' + saw 4\' + narrow pulse: bright and nasal, shorter decay.', ''],
  ['HONKY', 'The piano voice doubled through a short, slowly modulated delay: the detuned saloon piano.', ''],
  ['CLAVI', 'Narrow pulse through a resonant filter: the clavichord / clavinet bite.', ''],
  ['E.GUITAR', 'Square + saw through a resonant <b>guitar VCF</b> swept down by an envelope on every note ("wah" pluck).', ''],
  ['C.GUITAR', 'Saw through a soft filter with a gentle sweep: nylon-string pluck.', ''],
  ['FREE', 'Saw 8\', square 4\', saw 16\'. The Decay, Brilliance and Emphasis knobs become absolute values (shown in seconds and Hz).', ''],
  ['Volume', 'Level of the section.', rng('perc_vol')],
  ['Decay', 'Decay time of each key. On a voice preset it scales the voice\'s own decay (±, centre = original); in FREE it is an absolute time.', rng('perc_decay') + '<br><span class="dim">FREE: ' + esc(fmtWith('perc_decay', 0, { perc_preset: 6 })) + ' … ' + esc(fmtWith('perc_decay', 1, { perc_preset: 6 })) + '</span>'],
  ['Brilliance', 'Filter cutoff: relative to the voice (±) or absolute in FREE.', rng('perc_bril') + '<br><span class="dim">FREE: ' + esc(fmtWith('perc_bril', 0, { perc_preset: 6 })) + ' … ' + esc(fmtWith('perc_bril', 1, { perc_preset: 6 })) + '</span>'],
  ['Emphasis', 'Filter resonance.', rng('perc_emph')],
  ['Tremolo', 'Depth of the amplitude tremolo on the section (4.2 Hz, or 6.6 Hz when the phaser is on FAST). The knob ring shows the tremolo moving.', rng('perc_trem')],
  ['SUS', 'Off: a released key is damped quickly. On: released keys keep ringing with the decay time.', onoff('perc_sus')],
  ['PHAS', 'Sends the section through the phaser.', onoff('perc_phase')],
  ['MOD', 'Adds the slow delay lines (chorus) to the section.', onoff('perc_mod')],
  ['LFO', 'The panel LFO (chapter 13) can drive Volume, Decay, Brilliance, Emphasis or Tremolo.', '']
])}
<div class="tip"><b>Tip.</b> E.GUITAR with SUSTAIN, a little Tremolo and the phaser on FAST gives the classic
late-70s funk/disco rhythm guitar. FREE with high Emphasis and a short Decay makes plucky polysynth sounds.</div>

<h1><span class="k" style="background:#d43d3d"></span>8 · Strings</h1>
${img('strings.jpg', 'The Strings section.', '46%')}
<p>The string machine at the heart of the instrument: sawtooth waves at three footages, an attack/release envelope on
every key, a brilliance filter and the <b>fast delay lines</b> that turn the plain saws into a lush string ensemble.</p>
${ctl([
  ['Section switch', 'Turns the Strings on or off.', onoff('str_on')],
  ['16\' · 8\' · 4\'', 'Footages (octave below, unison, octave above). Combine them freely; the level is compensated so that three footages are not three times louder.', '16\' off · 8\' on · 4\' off'],
  ['Attack', 'Fade-in time of each key.', rng('str_att')],
  ['Release', 'Fade-out time after the key is released.', rng('str_rel')],
  ['Brilliance', 'Low-pass filter (two stages): dark and distant to bright and cutting. Aftertouch can open it further.', rng('str_bril')],
  ['Volume', 'Level of the section.', rng('str_vol')],
  ['Ensemble', 'Depth of the fast delay lines: three chorus taps modulated by a 0.63 Hz and a 5.9 Hz LFO, spread across the stereo field. At 0 the strings are dry and mono. The ring shows the ensemble LFO moving.', rng('str_ens')],
  ['TO PHASER', 'Sends the strings (after the ensemble) through the phaser.', onoff('str_phase')],
  ['LFO', 'The panel LFO can drive Attack, Release, Brilliance, Volume or Ensemble. Brilliance gives the classic slow string "breathing".', '']
])}
<div class="tip"><b>Tip.</b> 16' + 8' + 4', slow attack, Ensemble at 7–8 and the phaser at a slow speed: the
quintessential late-70s string pad.</div>

<h1><span class="k" style="background:#e5b236"></span>9 · Ensemble</h1>
${img('ensemble.jpg', 'The Ensemble section.', '52%')}
<p>Brass, reed and accordion registers. Each key has its own envelope; the section then goes through a resonant VCF
whose cutoff is opened by a shared envelope at every new note (the brass "blat").</p>
${ctl([
  ['Section switch', 'Turns the Ensemble on or off.', onoff('ens_on')],
  ['BRASS', 'Saw 8\' + saw 16\' with a strong VCF sweep.', ''],
  ['REED', 'Square + narrow pulse 4\' with a reed body filter (band-pass around 1.35 kHz).', ''],
  ['ACCORDION', 'Squares at 8\' and 4\' through an accordion filter, with a fast pitch-modulated double (musette beating).', ''],
  ['Attack', 'Fade-in time of each key, also the attack of the VCF sweep.', rng('ens_att')],
  ['Sustain', 'Release time after the key is lifted.', rng('ens_sus')],
  ['Volume', 'Level of the section.', rng('ens_vol')],
  ['Brilliance', 'VCF cutoff.', rng('ens_bril')],
  ['Emphasis', 'VCF resonance.', rng('ens_emph')],
  ['PHASER', 'Sends the section through the phaser.', onoff('ens_phase')],
  ['MODUL.', 'Adds the slow delay lines (chorus).', onoff('ens_mod')],
  ['LFO', 'The panel LFO can drive Attack, Sustain, Brilliance, Emphasis or Volume.', '']
])}
<p>The <b>NOISE → ENS</b> tab in the General section adds breath noise that follows the keys and the VCF.</p>

<h1><span class="k" style="background:#8a5cd6"></span>10 · Vocal Chorus</h1>
${img('vocal_chorus.jpg', 'The Vocal Chorus section.', '60%')}
<p>The synthetic choir. Three dedicated generator sets, detuned by a few cents and drifting slowly, are mixed and sent
through a bank of three formant filters (the vowel) and a resonant low-pass VCF. The choir has its own
output path: it is never phased, and it gets its own gentle chorus.</p>
${ctl([
  ['Section switch', 'Turns the Vocal Chorus on or off.', onoff('cho_on')],
  ['CHORUS I', 'Open "aah" vowel — the male choir.', ''],
  ['CHORUS II', 'Round "ooh" vowel.', ''],
  ['CHORUS III', 'Bright "eeh" vowel — the female choir.', ''],
  ['FREE', 'The vowel is only hinted; the VCF does most of the shaping.', ''],
  ['16\' · 8\' · 4\'', 'Footages of the choir (combinable, level-compensated).', '8\' on'],
  ['DOUBLE', 'Adds an octave-below layer and widens the detuning: a heavier, bigger choir.', onoff('cho_double')],
  ['Attack', 'Fade-in time of each voice.', rng('cho_att')],
  ['Sustain', 'Release time.', rng('cho_sus')],
  ['Volume', 'Level of the choir.', rng('cho_vol')],
  ['Cutoff', 'Low-pass VCF after the vowel: 250 Hz (muffled, distant) … 16 kHz (open).', rng('cho_cut')],
  ['Resonance', 'VCF resonance: a whistling peak at the cutoff.', rng('cho_res')],
  ['Tune', 'Fine tuning of the choir against the rest of the instrument, like the separate choir pitch trimmer on the back of the Polychrome.', rng('cho_tune')],
  ['LFO', 'The panel LFO can drive Attack, Sustain, Cutoff, Resonance, Tune or Volume. On Cutoff it makes the choir "talk".', '']
])}
<div class="tip"><b>Tip.</b> CHORUS I with 8' + 4', a slow attack and a little Strings underneath. For a haunting pad,
try CHORUS II with DOUBLE and a touch of vibrato.</div>

<h1><span class="k" style="background:#2fb3a0"></span>11 · Phaser</h1>
${img('phaser.jpg', 'The Phaser.', '40%')}
<p>An eight-stage analog-style phase shifter shared by the Percussive, Strings and Ensemble sections (the Vocal
Chorus never goes through it). The row of red LEDs shows the sweep.</p>
<div class="note"><b>The phaser only treats the sections that are sent to it.</b> Press <b>ON</b> in the phaser header:
the sections that are playing are sent to it (Strings if none is on). Touching a phaser knob while nothing is sent does
the same. The <b>INPUT</b> buttons (PERC · STR · ENS) — the same as the phaser buttons in each section — choose the
sections one by one.</div>
${ctl([
  ['ON', 'Lit when at least one section goes through the phaser. Click: send the playing sections / send none.', ''],
  ['Speed', 'Sweep rate. The ring shows the sweep position moving.', rng('ph_speed') + '<br><span class="dim">FAST: ' + esc(fmtWith('ph_speed', 0, { ph_fast: 1 })) + ' … ' + esc(fmtWith('ph_speed', 1, { ph_fast: 1 })) + '</span>'],
  ['Depth', 'Phaser intensity: from the dry signal (0) to the deepest notches (6 and above). The level stays the same.', rng('ph_vol')],
  ['Emphasis', 'Feedback: sharper, more vocal notches.', rng('ph_emph')],
  ['FAST', 'Multiplies the speed by 3 and switches the Percussive tremolo to its fast rate.', onoff('ph_fast')],
  ['INPUT: PERC · STR · ENS', 'Which sections go through the phaser.', ''],
  ['LFO', 'The panel LFO can drive Speed, Depth or Emphasis: a slowly changing sweep.', '']
])}
<p>With <b>NOISE → PHAS</b> (General section) a little noise goes through the phaser: the classic "surf / wind" sweep.</p>

<h1><span class="k" style="background:#4f86d6"></span>12 · General</h1>
${img('general.jpg', 'The General section.', '46%')}
${ctl([
  ['DBL OCTAVE', 'Double Octave: every section also plays one octave lower. The master level is reduced a little to make room.', onoff('g_double')],
  ['TOUCH', 'Velocity sensitivity on (level follows how hard you play) or off (every note at full level).', onoff('g_touch')],
  ['Sensitivity', 'Touch curve: low = gentle, high = strongly dynamic.', rng('g_sens')],
  ['Aftertouch', 'How much channel aftertouch opens the filters (Brilliance, VCF, Cutoff) of every section.', rng('g_after')],
  ['Vib Rate', 'Vibrato speed.', rng('g_vib_rate')],
  ['Vib Depth', 'Permanent vibrato depth (up to ±40 cents). The VIBRATO wheel adds to it. The ring shows the vibrato moving.', rng('g_vib_depth')],
  ['NOISE → PERC', 'Adds a short noise "pick" to the percussive keys.', onoff('g_noise_perc')],
  ['NOISE → ENS', 'Adds breath noise to the Ensemble.', onoff('g_noise_ens')],
  ['NOISE → PHAS', 'Feeds noise through the phaser.', onoff('g_noise_ph')],
  ['Tune', 'Master tuning ±100 cents.', rng('g_tune')],
  ['Volume', 'Master volume.', rng('g_vol')],
  ['Spatial', 'Stereo width of the whole instrument: Mono at the left, the natural stereo in the middle (100 %), and up to 200 % at the right. Above 100 % a decorrelated side signal is added that cancels in mono, so the mono sum keeps the same level.', rng('g_space')],
  ['LFO', 'The panel LFO can drive Velo Sens, Aftertouch, Vib Rate, Vib Depth, Tune, Volume or Spatial (a stereo image that breathes).', '']
])}

<h1><span class="k" style="background:#8a7a64"></span>13 · LFOs</h1>
${img('lfo.jpg', 'The LFO strip at the bottom of a panel: jack, Rate, Depth and the target box.')}
<p>Every panel (Percussive, Strings, Ensemble, Vocal Chorus, Phaser, General) has its own sine LFO. It does nothing
until you plug it onto a knob of the same panel:</p>
<ol>
<li>Drag the round <b>jack</b> (its LED pulses at the LFO rate). A glowing cable follows the mouse.</li>
<li>Drop it on one of the panel's big knobs. The knob gets a small <b>LFO</b> badge and turns by itself around the
position you set; the target box shows <b>→ KNOB NAME ✕</b>.</li>
<li>Click the target box to unplug the LFO.</li>
</ol>
<p>A knob from another panel is refused (a message tells you so). The knob position you set is the centre of the
movement; <b>Depth</b> sets how far it swings (100 % = ±50 % of the knob's range).</p>
${ctl([
  ['Rate', 'LFO speed.', rng('str_lfo_rate')],
  ['Depth', 'Amount of movement.', rng('str_lfo_depth')],
  ['Target', 'The knob the LFO drives (also an automation parameter: "None" or the knob name).', 'None']
])}
<p>Envelope targets (Attack, Decay, Sustain, Release) are read when a note starts: their LFO is heard on new notes.</p>

<h1><span class="k" style="background:#e8762b"></span>14 · ADSR (global envelope)</h1>
${img('adsr.jpg', 'The global ADSR with its envelope display.')}
<p>An Attack / Decay / Sustain / Release envelope applied to every key of every section, on top of the sections' own
envelopes. It is <b>off by default</b>, so the factory sounds keep the character of the original. Switch it on for
slow swells, gated pads or stabs. While it is on, a section never cuts a note before the ADSR has finished its release.</p>
${ctl([
  ['ON', 'Switches the global envelope on.', onoff('adsr_on')],
  ['Attack', 'Rise time from silence to full level.', rng('adsr_att')],
  ['Decay', 'Fall time from full level to the sustain level.', rng('adsr_dec')],
  ['Sustain', 'Level held while the key is down.', rng('adsr_sus')],
  ['Release', 'Fade-out after the key is released.', rng('adsr_rel')]
])}
<p>The display draws the envelope from the knobs; a bright point follows the keys you play.</p>

<h1><span class="k" style="background:#d43d3d"></span>15 · XY EQ</h1>
${img('xyeq.jpg', 'The XY EQ: the drawn path (dotted), the current EQ curve and its moving point.')}
<p>One bell-shaped EQ band on the whole instrument whose position moves along a path you draw. Horizontally the
frequency (40 Hz … 16 kHz), vertically the gain (−18 … +18 dB, 0 dB in the middle). <b>At every key strike</b> the point
starts again at the beginning of the path and travels to its end in the <b>Path Time</b>: an envelope-controlled wah,
a "talking" sweep, a filter blip.</p>
<ol><li>Switch the XY EQ on.</li><li>Drag inside the window to draw a path (it is stored as 16 points).</li>
<li>Play: the EQ curve and its point move along the path at every new note.</li></ol>
${ctl([
  ['ON', 'Switches the XY EQ on (off = flat).', onoff('eq_on')],
  ['Path Time', 'Time to travel the whole path.', rng('eq_time')],
  ['Q', 'Width of the bell: low = broad tone change, high = narrow resonant peak.', rng('eq_q')],
  ['LOOP', 'Off: the point stops at the end of the path. On: it runs the path again and again while a key is held.', onoff('eq_loop')],
  ['RESET', 'Restores the default path (a rising and falling arc).', '']
])}
<p>The path is saved with presets and projects (parameters <code>eq_p0x</code> … <code>eq_p15y</code>, automatable).</p>

<h1><span class="k" style="background:#e5b236"></span>16 · FX page: tape echo and reverb</h1>
${img('fx.jpg', 'The FX page: WaveTape echo, then WaveSky reverb, each with its own display.')}
<p>Click <b>FX</b> in the header (and <b>BACK TO SYNTH</b> to return). The signal goes through the <b>WaveTape</b> echo,
then the <b>WaveSky</b> reverb — the engines of Eric Tripper's WaveTape and WaveSky plug-ins. Each has its own ON
button; an effect that is off is bypassed and uses no CPU. The reverb is on by default (a small Hall, or a Plate on the
keys and guitar presets); the echo is off.</p>
<h2>WaveTape — tape echo</h2>
<p>A three-head tape echo with a spring reverb. The display shows the repeats you will hear (one bar per repeat) and
the spring's tail.</p>
${ctl([
  ['ON', 'Switches the echo on.', onoff('tp_on')],
  ['Heads', 'Which playback heads are used (head 2 and 3 repeat 2× and 3× later than head 1); modes 5–11 add the spring, 12 is the spring alone.', esc(TAPE_MODES[DEF.tp_mode | 0])],
  ['Delay type', 'L / R, Ping-pong (repeats alternate left and right) or M / S.', 'L / R'],
  ['Repeat Rate', 'Time to head 1.', rng('tp_rate')],
  ['Intensity', 'Feedback: number of repeats. Near the top the tape starts to self-oscillate.', rng('tp_fb')],
  ['Echo', 'Level of the echoes.', rng('tp_echo')],
  ['Spring', 'Level of the spring reverb (in the spring modes).', rng('tp_spring')],
  ['Dry/Wet', 'Balance between the synth and the echo.', rng('tp_mix')],
  ['Bass / Treble', 'Tone of the repeats.', rng('tp_bass')],
  ['Flutter', 'Wow and flutter of the tape transport.', rng('tp_flutter')],
  ['Noise', 'Tape hiss.', rng('tp_noise')],
  ['Width', 'Stereo width of the echoes.', rng('tp_width')]
])}
<h2>WaveSky — reverb</h2>
<p>An ambient reverb with eight machines. The display draws the decay (RT60) and the pre-delay; the two last knobs, A and
B, change meaning with the machine.</p>
${ctl([
  ['ON', 'Switches the reverb on.', onoff('sk_on')],
  ['Machine', SKY_MACH.map((m, i) => `<b>${m}</b> (A: ${SKY_AB[i][0]}, B: ${SKY_AB[i][1]})`).join(' · '), esc(SKY_MACH[DEF.sk_mach | 0])],
  ['FREEZE', 'Holds the reverb tail forever (infinite decay) while new notes are added on top.', onoff('sk_freeze')],
  ['Decay', 'Reverb time (RT60).', rng('sk_decay')],
  ['Size', 'Size of the space.', rng('sk_size')],
  ['Pre-delay', 'Gap before the reverb starts.', rng('sk_pre')],
  ['Diffusion', 'Low: distinct reflections. High: smooth wash.', rng('sk_diff')],
  ['Tone', 'High-frequency damping of the tail.', rng('sk_tone')],
  ['Low End', 'Decay of the low frequencies relative to the rest.', rng('sk_low')],
  ['Width', 'Stereo width of the tail.', rng('sk_width')],
  ['Mod Depth / Mod Rate', 'Movement inside the tail (chorus-like, avoids metallic ringing).', rng('sk_mdepth')],
  ['A / B', 'Machine-specific (see Machine above): early reflections, shimmer amount and interval, bloom, swell, echoes…', ''],
  ['Mix', 'Balance between dry and reverb.', rng('sk_mix')]
])}

<h1><span class="k" style="background:#8a5cd6"></span>17 · Playing: MIDI and computer keys</h1>
<ul>
<li><b>MIDI</b> — in a DAW, the track's MIDI; in the standalone and the browser, any connected MIDI keyboard. Pitch bend
(±2 semitones) and the mod wheel (vibrato) act on the whole instrument.</li>
<li><b>Computer keyboard</b> (standalone and browser): <code>A W S E D F T G Y H U J K O L P</code> play C to D♯ one
octave and a half; <code>Z</code> / <code>X</code> shift the octave (shown in a message); <code>Space</code> = panic (all notes off).
Notes held on the computer keyboard are released when you use a Cmd/Ctrl/Alt shortcut, click into a menu or leave the
window, so they cannot hang. Inside a DAW, your host may keep the computer keyboard for itself.</li>
</ul>
<p>WavePolyChrome is fully polyphonic: every key can sound at once, just like the original divide-down keyboards.</p>

<h1><span class="k" style="background:#e5b236"></span>18 · Presets</h1>
<p>${FACTORY.length} factory presets in seven categories (${CATS.map(c => c.charAt(0) + c.slice(1).toLowerCase()).join(', ')}), all level-matched
and with a little reverb. Load one, then shape it — the asterisk in the display reminds you it has been edited.
<b>Init</b> is the default sound (a plain 8' string) and a good starting point.</p>
<table><tr><th></th><th>Category</th><th>Preset</th><th>Sections</th><th>Effects</th></tr>${presetRows}</table>

<h1><span class="k" style="background:#d43d3d"></span>19 · Sound design recipes</h1>
<h3>The 1978 string pad</h3><p>Strings 16'+8'+4', Attack 5, Release 6, Brilliance 6, Ensemble 8, phaser ON, phaser
Speed 2, Depth 6. Play big chords and let them ring.</p>
<h3>Celestial choir</h3><p>Vocal Chorus: CHORUS II, 8'+4', Attack 5, Sustain 6. Add Strings 8' at Volume 3 and
Ensemble 7. A little Vib Depth (1) makes it breathe.</p>
<h3>Disco rhythm guitar</h3><p>Percussive: E.GUITAR, Decay 5, SUSTAIN off, Tremolo 5, PHAS on. Phaser FAST,
Speed 3, Emphasis 5.</p>
<h3>Brass stabs</h3><p>Ensemble: BRASS, Attack 3, Sustain 3, Brilliance 5, Emphasis 4, MODULATION on. Play short
chords; raise Emphasis for more "blat".</p>
<h3>Surf pad</h3><p>Strings 16'+8' with a slow attack, Ensemble: REED quietly underneath, both sent to the phaser; NOISE →
PHAS on; phaser Depth 10, Emphasis 7, Speed 1.</p>
<h3>Double-octave organ-like bass</h3><p>DBL OCTAVE on, Strings 8'+4' with short attack and release, Brilliance 4,
Ensemble 3. Play single notes in the lower octaves.</p>
<h3>Talking strings</h3><p>Strings 8', XY EQ on, Q 7, Path Time 4: draw a path that climbs from the bass to about
2 kHz and falls back. Each chord "speaks".</p>
<h3>Breathing pad</h3><p>Strings 16'+8', LFO of the Strings panel on Brilliance (Rate 2, Depth 6), reverb Nebula.</p>
<h3>Space echo chords</h3><p>Ensemble REED, FX page: WaveTape mode 10, Intensity 5, Dry/Wet 4; WaveSky Hall, Mix 3.</p>
<h3>Haunted keyboard</h3><p>Percussive FREE, Decay 6, Brilliance 4, Emphasis 7, MODUL. on, plus CHORUS I at a low
Volume with a slow Attack: the choir blooms behind each struck note.</p>

<h1><span class="k" style="background:#2fb3a0"></span>20 · Value tables</h1>
<h2>Envelopes</h2>
${vt([['str_att', 'Strings Attack'], ['str_rel', 'Strings Release'], ['ens_att', 'Ensemble Attack'], ['ens_sus', 'Ensemble Sustain'], ['cho_att', 'Chorus Attack'], ['cho_sus', 'Chorus Sustain']])}
<h2>Filters</h2>
${vt([['str_bril', 'Strings Brilliance'], ['ens_bril', 'Ensemble Brilliance']])}
${vt([['perc_decay', 'Perc Decay (FREE)'], ['perc_bril', 'Perc Brilliance (FREE)']], { perc_preset: 6 })}
<h2>Modulation and tuning</h2>
${vt([['ph_speed', 'Phaser Speed (SLOW)']])}
${vt([['ph_speed', 'Phaser Speed (FAST)']], { ph_fast: 1 })}
${vt([['g_vib_rate', 'Vibrato Rate'], ['cho_tune', 'Chorus Tune'], ['g_tune', 'Master Tune'], ['str_lfo_rate', 'Panel LFO Rate'], ['g_space', 'Spatial']])}
<h2>ADSR and XY EQ</h2>
${vt([['adsr_att', 'ADSR Attack'], ['adsr_dec', 'ADSR Decay'], ['adsr_rel', 'ADSR Release'], ['eq_time', 'XY EQ Path Time'], ['eq_q', 'XY EQ Q']])}
<h2>FX</h2>
${vt([['tp_rate', 'Tape Repeat Rate'], ['sk_decay', 'Reverb Decay'], ['sk_pre', 'Reverb Pre-delay'], ['sk_tone', 'Reverb Tone']])}

<h1><span class="k" style="background:#4f86d6"></span>21 · MIDI implementation</h1>
<table><tr><th>Message</th><th>Function</th></tr>
<tr><td>Note on / off</td><td>Plays every section, full polyphony; velocity → level (TOUCH on)</td></tr>
<tr><td>Pitch bend</td><td>±2 semitones, whole instrument (master oscillator)</td></tr>
<tr><td>CC 1 (mod wheel)</td><td>Vibrato depth (adds to Vib Depth)</td></tr>
<tr><td>Every note on</td><td>Restarts the XY EQ path</td></tr>
<tr><td>CC 4 / CC 11</td><td>Swell (expression) pedal: overall level</td></tr>
<tr><td>CC 64</td><td>Sustain pedal: holds the keys</td></tr>
<tr><td>Channel / poly aftertouch</td><td>Opens the filters of every section (amount: Aftertouch knob)</td></tr>
<tr><td>CC 120 / 123</td><td>All sound off / all notes off</td></tr>
</table>
<p>Every panel control is a plug-in parameter: use your DAW's automation or MIDI learn to control it.</p>

<h1><span class="k" style="background:#8a7a64"></span>22 · Automation parameters</h1>
<p>The ${PH.length} parameters as your DAW shows them. Knob parameters run from 0 to 100 %; see the section chapters
and the value tables for what each position means.</p>
<table><tr><th></th><th>ID</th><th>Name</th><th>Range</th><th>Default</th></tr>${autoRows}</table>

<h1><span class="k" style="background:#e8762b"></span>23 · Troubleshooting</h1>
<ul>
<li><b>The plug-in does not appear in Logic.</b> Logic &gt; Settings &gt; Plug-in Manager, select WavePolyChrome, Reset &amp;
Rescan Selection. Make sure an older manual copy is not left in <code>~/Library/Audio/Plug-Ins/Components</code> (the
installer removes it).</li>
<li><b>macOS says the installer cannot be opened.</b> Right-click &gt; Open (macOS 14 and earlier), or System Settings &gt;
Privacy &amp; Security &gt; Open Anyway (macOS 15+).</li>
<li><b>The window is empty on Windows.</b> Install or repair Microsoft Edge WebView2 Runtime (free, from Microsoft).</li>
<li><b>A red bar appears at the bottom of the window.</b> It shows an interface error. The message is also written to
<code>Documents/TripperMusic/WavePolyChrome/ui-errors.txt</code> — please send it with your report.</li>
<li><b>Stuck notes.</b> Press Space (standalone) or send All Notes Off from your DAW.</li>
<li><b>The phaser does nothing.</b> No section is sent to it: press ON on the phaser panel (or a PERC / STR / ENS input).</li>
<li><b>Crackles in the browser version</b> on very big chords with the reverb on: the browser computes the sound on one core; the plug-in and the standalone do not have this limit. Fewer notes, or the reverb off, help.</li>
<li><b>No sound in the browser version.</b> Click the page once (browsers only start audio after a click) and check the
AUDIO ON button.</li>
</ul>

<h1><span class="k" style="background:#d43d3d"></span>24 · Specifications</h1>
<table>
<tr><td><b>Based on</b></td><td>Farfisa Polychrome (Italy, 1978) — independent recreation, not affiliated with Farfisa</td></tr>
<tr><td><b>Formats</b></td><td>VST3, Audio Unit (macOS), standalone application</td></tr>
<tr><td><b>Systems</b></td><td>macOS 10.13 or later (Intel and Apple Silicon, universal) · Windows 10/11 64-bit</td></tr>
<tr><td><b>Polyphony</b></td><td>Full (divide-down: all 128 MIDI notes can sound together)</td></tr>
<tr><td><b>Sections</b></td><td>Percussive (6 voices + Free), Strings (3 footages), Ensemble (3 voices), Vocal Chorus (3 vowels + Free, Double)</td></tr>
<tr><td><b>Effects</b></td><td>Fast and slow delay-line ensembles, 8-stage phaser with emphasis, tremolo, choir chorus, Spatial width, XY EQ, WaveTape echo (3 heads + spring), WaveSky reverb (8 machines, freeze)</td></tr>
<tr><td><b>Modulation</b></td><td>6 panel LFOs (0.05 … 20 Hz) assignable by drag and drop, global ADSR, XY EQ path per key strike</td></tr>
<tr><td><b>Performance</b></td><td>Touch (velocity) with curve, aftertouch, pitch bend, pedal vibrato, swell and sustain pedals, double octave</td></tr>
<tr><td><b>Presets</b></td><td>${FACTORY.length} factory presets in ${CATS.length} categories, unlimited user presets (shareable files)</td></tr>
<tr><td><b>Parameters</b></td><td>${PH.length}, all automatable</td></tr>
</table>
<p style="margin-top:10mm">WavePolyChrome © Eric Tripper — <b>erictrippermusic.com</b> · <b>ko-fi.com/trippermusic</b></p>
</body></html>`;
fs.writeFileSync(path.join(root, 'docs/manual/manual.html'), html);
console.log('docs/manual/manual.html written,', PH.length, 'parameters,', FACTORY.length, 'presets');
