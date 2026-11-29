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
vm.runInContext(tpl.slice(a, b) + '\nthis.R={PDEF:PDEF,DEF:DEF,FMT:FMT,PFMT:PFMT,PLBL:PLBL,FACTORY:FACTORY,P:P};', ctx);
const { PDEF, DEF, FMT, PFMT, FACTORY, P } = ctx.R;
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
  const p = f.p, parts = [];
  if (p.perc_on > .5) parts.push('Perc: ' + PV[p.perc_preset | 0]);
  if (p.str_on > .5) parts.push('Strings ' + ['16\'', '8\'', '4\''].filter((x, j) => p[['str_16', 'str_8', 'str_4'][j]] > .5).join('+'));
  if (p.ens_on > .5) parts.push('Ens: ' + EV[p.ens_preset | 0]);
  if (p.cho_on > .5) parts.push('Chorus: ' + CV[p.cho_preset | 0] + (p.cho_double > .5 ? ' double' : ''));
  const fx = []; if (p.perc_phase > .5 || p.str_phase > .5 || p.ens_phase > .5) fx.push('phaser' + (p.ph_fast > .5 ? ' fast' : '')); if (p.perc_mod > .5 || p.ens_mod > .5) fx.push('slow delay lines'); if (p.g_double > .5) fx.push('double octave'); if (p.g_noise_ph > .5) fx.push('noise → phaser'); if (p.perc_trem > .01) fx.push('tremolo'); if (p.g_vib_depth > .01) fx.push('vibrato');
  return `<tr><td class="n">${i + 1}</td><td><b>${esc(f.name)}</b></td><td>${esc(parts.join(' · '))}</td><td>${esc(fx.join(', ') || '—')}</td></tr>`;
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
${box(610, 130, 100, 60, 'Main mixer', '#4f86d6', 'master volume')}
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
<div>1 · Welcome</div><div>2 · Installation</div><div>3 · Quick start</div><div>4 · How it works</div><div>5 · The panel</div>
<div>6 · Header: presets and output</div><div>7 · Percussive</div><div>8 · Strings</div><div>9 · Ensemble</div><div>10 · Vocal Chorus</div>
<div>11 · Phaser</div><div>12 · General</div><div>13 · Keyboard, wheels and computer keys</div><div>14 · Presets</div><div>15 · Sound design recipes</div>
<div>16 · Value tables</div><div>17 · MIDI implementation</div><div>18 · Automation parameters</div><div>19 · Troubleshooting</div><div>20 · Specifications</div>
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
<p>A six-stage <b>phaser</b>, the <b>slow delay lines</b> (modulation), <b>double octave</b>, <b>touch</b> (velocity) and
<b>aftertouch</b>, a pedal-style <b>vibrato</b> and <b>noise</b> routing complete the instrument. 18 factory presets show
what it can do; your own presets are saved with one click.</p>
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
<li>Play: the <b>Init</b> preset is a plain 8' string sound. Click the <b>◀ ▶</b> arrows or the preset display to step
through the factory presets.</li>
<li>Switch sections on and off with the small switch in each section's header. Layer the <b>Vocal Chorus</b> over the
<b>Strings</b> for the classic sound.</li>
<li>Turn a knob by dragging up/down (hold <b>Shift</b> for fine steps, <b>double-click</b> to reset, or use the mouse wheel).
Hover a knob to read its value.</li>
<li>Press a <b>PHASER</b> tab in a section to send it through the phaser, then set the phaser's <b>Speed</b>.</li>
<li>Click <b>SAVE</b>, type a name and press Enter: your preset appears under <b>USER</b> in the preset list.</li>
</ol>
${img('knob.jpg', 'Hover a knob to read its value. A light arc on the ring shows live LFO modulation.', '38%')}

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
chorus lines with three taps modulated 120° apart by a slow and a fast LFO. The <b>phaser</b> is a six-stage
all-pass design with feedback ("Emphasis").</p>

<h1><span class="k" style="background:#2fb3a0"></span>5 · The panel</h1>
${img('panel.jpg', 'The WavePolyChrome panel (preset “Full Combo”).')}
<p>From left to right: the <b>Percussive</b> (orange), <b>Strings</b> (red), <b>Ensemble</b> (amber) and <b>Vocal Chorus</b>
(violet) sections, the <b>Phaser</b> (teal) and the <b>General</b> controls (blue). Below: the pitch-bend and vibrato
wheels and a 61-key keyboard. Each section has a coloured bar and an on/off switch in its header; a section that is
switched off is dimmed and uses no CPU.</p>
<h2>Controls</h2>
<ul>
<li><b>Knobs</b> — drag up/down; Shift = fine; double-click = default; mouse wheel = small steps. Hover to read the value.
Knobs that are being modulated by an LFO show the modulation as a moving light arc on their ring
(phaser Speed, Tremolo, Ensemble and Vibrato Depth).</li>
<li><b>Push tabs</b> — illuminated buttons. The LED lights in the section's colour when the tab is on. Voice tabs
(Piano, Brass, Chorus I…) work as a group: only one is on.</li>
<li><b>Section switch</b> — the small toggle at the right of each section header.</li>
</ul>
<p>Every control is automatable from your DAW (see chapter 18) and is saved with your project.</p>

<h1><span class="k" style="background:#4f86d6"></span>6 · Header: presets and output</h1>
${img('header.jpg', 'Header: logo, preset display with arrows, SAVE / EXPORT, output meter, MIDI LED.')}
${ctl([
  ['◀ ▶', 'Previous / next preset. Steps through the factory presets, then your user presets.'],
  ['Preset display', 'Shows the bank (FACTORY or USER), its position and the preset name. An asterisk (*) means the preset has been edited since it was loaded. Click it to open the preset list.'],
  ['SAVE', 'Saves the current sound as a user preset. Type a name in the dialog and press Enter (or OK). If the name already exists you are asked before it is overwritten. While you type, the computer keyboard does not play notes.'],
  ['EXPORT', 'Browser version only: downloads the current preset as a <code>.wpchrome</code> file you can share. (Inside the plug-in, user presets are files already — see below.)'],
  ['Preset list › Import', 'Browser version: imports <code>.wpchrome</code> files (single presets or banks).'],
  ['OUTPUT', 'Output level meter (peak).'],
  ['MIDI', 'Lights when MIDI arrives (browser/standalone).'],
  ['AUDIO ON/OFF', 'Browser version only: starts or pauses the audio engine.']
])}
${img('presets.jpg', 'The preset list: FACTORY and USER banks. Click ✕ to delete a user preset (you are asked to confirm).', '62%')}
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
  ['SUSTAIN', 'Off: a released key is damped quickly. On: released keys keep ringing with the decay time.', onoff('perc_sus')],
  ['PHASER', 'Sends the section through the phaser.', onoff('perc_phase')],
  ['MODUL.', 'Adds the slow delay lines (chorus) to the section.', onoff('perc_mod')]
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
  ['PHASER', 'Sends the strings (after the ensemble) through the phaser.', onoff('str_phase')]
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
  ['MODULATION', 'Adds the slow delay lines (chorus).', onoff('ens_mod')]
])}
<p>The <b>NOISE → ENS</b> tab in the General section adds breath noise that follows the keys and the VCF.</p>

<h1><span class="k" style="background:#8a5cd6"></span>10 · Vocal Chorus</h1>
${img('vocal_chorus.jpg', 'The Vocal Chorus section.', '60%')}
<p>The synthetic choir. Three dedicated generator sets, detuned by a few cents and drifting slowly, are mixed and sent
through low-pass filters, a bank of three formant filters (the vowel) and a resonant VCF. The choir has its own
output path: it is never phased, and it gets its own gentle chorus.</p>
${ctl([
  ['Section switch', 'Turns the Vocal Chorus on or off.', onoff('cho_on')],
  ['CHORUS I', 'Dark male "oo" vowel.', ''],
  ['CHORUS II', 'Open "aah" vowel — the classic.', ''],
  ['CHORUS III', 'Bright female "eh/ee" vowel.', ''],
  ['FREE', 'A neutral vowel; Cutoff and Resonance become absolute values for the VCF.', ''],
  ['16\' · 8\' · 4\'', 'Footages of the choir (combinable, level-compensated).', '8\' on'],
  ['DOUBLE', 'Adds an octave-below layer and widens the detuning: a heavier, bigger choir.', onoff('cho_double')],
  ['Attack', 'Fade-in time of each voice.', rng('cho_att')],
  ['Sustain', 'Release time.', rng('cho_sus')],
  ['Volume', 'Level of the choir.', rng('cho_vol')],
  ['Cutoff', 'VCF cutoff — relative to the vowel on CHORUS I–III, absolute in FREE (200 Hz … 16 kHz).', rng('cho_cut')],
  ['Resonance', 'VCF resonance (stronger range in FREE).', rng('cho_res')],
  ['Tune', 'Fine tuning of the choir against the rest of the instrument, like the separate choir pitch trimmer on the back of the Polychrome.', rng('cho_tune')]
])}
<div class="tip"><b>Tip.</b> CHORUS II with 8' + 4', a slow attack and a little Strings underneath ("Coro
Celeste"). For a haunting pad, try CHORUS I with DOUBLE and a touch of vibrato.</div>

<h1><span class="k" style="background:#2fb3a0"></span>11 · Phaser</h1>
${img('phaser.jpg', 'The Phaser.', '40%')}
<p>A six-stage analog-style phase shifter shared by the Percussive, Strings and Ensemble sections (each one is sent with
its own PHASER tab). The row of LEDs shows the sweep.</p>
${ctl([
  ['Speed', 'Sweep rate. The ring shows the sweep position moving.', rng('ph_speed') + '<br><span class="dim">FAST: ' + esc(fmtWith('ph_speed', 0, { ph_fast: 1 })) + ' … ' + esc(fmtWith('ph_speed', 1, { ph_fast: 1 })) + '</span>'],
  ['Volume', 'Phaser intensity: from the dry signal (0) to deep notches (10).', rng('ph_vol')],
  ['Emphasis', 'Feedback: sharper, more vocal notches.', rng('ph_emph')],
  ['FAST / SLOW', 'Multiplies the speed by 3 and switches the Percussive tremolo to its fast rate.', onoff('ph_fast')]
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
  ['Volume', 'Master volume.', rng('g_vol')]
])}

<h1><span class="k" style="background:#8a7a64"></span>13 · Keyboard, wheels and computer keys</h1>
${img('keyboard.jpg', 'Bend and vibrato wheels, and the 61-key keyboard (C2 … C7).')}
<ul>
<li><b>Keyboard</b> — click to play; the lower on a key you click, the louder (when TOUCH is on). Drag across keys to
glide from note to note.</li>
<li><b>BEND</b> — spring-loaded pitch bend, ±2 semitones, on the whole instrument.</li>
<li><b>VIBRATO</b> — adds vibrato (same as the mod wheel, MIDI CC 1).</li>
<li><b>Computer keyboard</b> (standalone and browser): <code>A W S E D F T G Y H U J K O L P</code> play C to D♯ one
octave and a half; <code>Z</code> / <code>X</code> shift the octave; <code>Space</code> = panic (all notes off).
Inside a DAW, your host may keep the computer keyboard for itself.</li>
</ul>
<p>WavePolyChrome is fully polyphonic: every key can sound at once, just like the original divide-down keyboards.</p>

<h1><span class="k" style="background:#e5b236"></span>14 · Presets</h1>
<p>Factory presets are level-matched. Load one, then shape it — the asterisk in the display reminds you it has been
edited. <b>Init</b> is the default sound (a plain 8' string) and a good starting point.</p>
<table><tr><th></th><th>Preset</th><th>Sections</th><th>Effects</th></tr>${presetRows}</table>

<h1><span class="k" style="background:#d43d3d"></span>15 · Sound design recipes</h1>
<h3>The 1978 string pad</h3><p>Strings 16'+8'+4', Attack 5, Release 6, Brilliance 6, Ensemble 8, PHASER on, phaser
Speed 2, Volume 6. Play big chords and let them ring.</p>
<h3>Celestial choir</h3><p>Vocal Chorus: CHORUS II, 8'+4', Attack 5, Sustain 6. Add Strings 8' at Volume 3 and
Ensemble 7. A little Vib Depth (1) makes it breathe.</p>
<h3>Disco rhythm guitar</h3><p>Percussive: E.GUITAR, Decay 5, SUSTAIN off, Tremolo 5, PHASER on. Phaser FAST,
Speed 3, Emphasis 5.</p>
<h3>Brass stabs</h3><p>Ensemble: BRASS, Attack 3, Sustain 3, Brilliance 5, Emphasis 4, MODULATION on. Play short
chords; raise Emphasis for more "blat".</p>
<h3>Surf pad</h3><p>Strings 16'+8' with a slow attack, Ensemble: REED quietly underneath, both on PHASER; NOISE →
PHAS on; phaser Volume 10, Emphasis 7, Speed 1.</p>
<h3>Double-octave organ-like bass</h3><p>DBL OCTAVE on, Strings 8'+4' with short attack and release, Brilliance 4,
Ensemble 3. Play single notes in the lower octaves.</p>
<h3>Haunted keyboard</h3><p>Percussive FREE, Decay 6, Brilliance 4, Emphasis 7, MODUL. on, plus CHORUS I at a low
Volume with a slow Attack: the choir blooms behind each struck note.</p>

<h1><span class="k" style="background:#2fb3a0"></span>16 · Value tables</h1>
<h2>Envelopes</h2>
${vt([['str_att', 'Strings Attack'], ['str_rel', 'Strings Release'], ['ens_att', 'Ensemble Attack'], ['ens_sus', 'Ensemble Sustain'], ['cho_att', 'Chorus Attack'], ['cho_sus', 'Chorus Sustain']])}
<h2>Filters</h2>
${vt([['str_bril', 'Strings Brilliance'], ['ens_bril', 'Ensemble Brilliance']])}
${vt([['perc_decay', 'Perc Decay (FREE)'], ['perc_bril', 'Perc Brilliance (FREE)']], { perc_preset: 6 })}
<h2>Modulation and tuning</h2>
${vt([['ph_speed', 'Phaser Speed (SLOW)']])}
${vt([['ph_speed', 'Phaser Speed (FAST)']], { ph_fast: 1 })}
${vt([['g_vib_rate', 'Vibrato Rate'], ['cho_tune', 'Chorus Tune'], ['g_tune', 'Master Tune']])}

<h1><span class="k" style="background:#4f86d6"></span>17 · MIDI implementation</h1>
<table><tr><th>Message</th><th>Function</th></tr>
<tr><td>Note on / off</td><td>Plays every section, full polyphony; velocity → level (TOUCH on)</td></tr>
<tr><td>Pitch bend</td><td>±2 semitones, whole instrument (master oscillator)</td></tr>
<tr><td>CC 1 (mod wheel)</td><td>Vibrato depth (adds to Vib Depth)</td></tr>
<tr><td>CC 4 / CC 11</td><td>Swell (expression) pedal: overall level</td></tr>
<tr><td>CC 64</td><td>Sustain pedal: holds the keys</td></tr>
<tr><td>Channel / poly aftertouch</td><td>Opens the filters of every section (amount: Aftertouch knob)</td></tr>
<tr><td>CC 120 / 123</td><td>All sound off / all notes off</td></tr>
</table>
<p>Every panel control is a plug-in parameter: use your DAW's automation or MIDI learn to control it.</p>

<h1><span class="k" style="background:#8a7a64"></span>18 · Automation parameters</h1>
<p>The ${PH.length} parameters as your DAW shows them. Knob parameters run from 0 to 100 %; see the section chapters
and the value tables for what each position means.</p>
<table><tr><th></th><th>ID</th><th>Name</th><th>Range</th><th>Default</th></tr>${autoRows}</table>

<h1><span class="k" style="background:#e8762b"></span>19 · Troubleshooting</h1>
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
<li><b>No sound in the browser version.</b> Click the page once (browsers only start audio after a click) and check the
AUDIO ON button.</li>
</ul>

<h1><span class="k" style="background:#d43d3d"></span>20 · Specifications</h1>
<table>
<tr><td><b>Based on</b></td><td>Farfisa Polychrome (Italy, 1978) — independent recreation, not affiliated with Farfisa</td></tr>
<tr><td><b>Formats</b></td><td>VST3, Audio Unit (macOS), standalone application</td></tr>
<tr><td><b>Systems</b></td><td>macOS 10.13 or later (Intel and Apple Silicon, universal) · Windows 10/11 64-bit</td></tr>
<tr><td><b>Polyphony</b></td><td>Full (divide-down: all 128 MIDI notes can sound together)</td></tr>
<tr><td><b>Sections</b></td><td>Percussive (6 voices + Free), Strings (3 footages), Ensemble (3 voices), Vocal Chorus (3 vowels + Free, Double)</td></tr>
<tr><td><b>Effects</b></td><td>Fast and slow delay-line ensembles, 6-stage phaser with emphasis, tremolo, choir chorus</td></tr>
<tr><td><b>Performance</b></td><td>Touch (velocity) with curve, aftertouch, pitch bend, pedal vibrato, swell and sustain pedals, double octave</td></tr>
<tr><td><b>Presets</b></td><td>${FACTORY.length} factory presets, unlimited user presets (shareable files)</td></tr>
<tr><td><b>Parameters</b></td><td>${PH.length}, all automatable</td></tr>
</table>
<p style="margin-top:10mm">WavePolyChrome © Eric Tripper — <b>erictrippermusic.com</b> · <b>ko-fi.com/trippermusic</b></p>
</body></html>`;
fs.writeFileSync(path.join(root, 'docs/manual/manual.html'), html);
console.log('docs/manual/manual.html written,', PH.length, 'parameters,', FACTORY.length, 'presets');
