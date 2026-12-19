#!/usr/bin/env python3
"""Builds Resources/ui/index.html (single ASCII file: UI + factory presets + browser-mode engine) from
Resources/ui/src/template.html and Resources/ui/src/worklet.js. The plugin embeds index.html as binary data
(UI only, the native engine makes the sound); the same file runs standalone in a browser, where worklet.js
(AudioWorklet, ScriptProcessor fallback) makes the sound."""
import os, re, sys
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = os.path.join(root, 'Resources', 'ui', 'src')
rd = lambda f: open(os.path.join(src, f), encoding='utf-8').read()
t = rd('template.html').replace('/*WORKLET*/', rd('fx_dsp.js') + '\n' + rd('worklet.js'))
# embed the OFL fonts (Michroma, Saira Semi Condensed) as base64 @font-face
import base64
fd = os.path.join(root, 'Resources', 'ui', 'fonts')
faces = []
for fn, fam, wt in [('Michroma-400.woff2', 'Michroma', 400), ('SairaSemiCondensed-500.woff2', 'Saira Semi Condensed', 500),
                    ('SairaSemiCondensed-600.woff2', 'Saira Semi Condensed', 600), ('SairaSemiCondensed-700.woff2', 'Saira Semi Condensed', 700)]:
    b64 = base64.b64encode(open(os.path.join(fd, fn), 'rb').read()).decode('ascii')
    faces.append("@font-face{font-family:'%s';font-weight:%d;font-style:normal;src:url(data:font/woff2;base64,%s) format('woff2')}" % (fam, wt, b64))
if '<!--FONTS-->' not in t: sys.exit('<!--FONTS--> marker missing')
t = t.replace('<!--FONTS-->', '<style>' + ''.join(faces) + '</style>')
# WebKit on macOS Catalina (Intel, 10.15): refuse constructs it does not support
bad = []
for pat, why in [(r'color-mix\(', 'color-mix'), (r':has\(', ':has()'), (r'(?<![-\w])inset:', 'inset'), (r'structuredClone', 'structuredClone'),
                 (r'\.at\(-?\d', 'Array.at'), (r'@container', '@container'), (r'\?\.[a-zA-Z_(\[]', 'optional chaining'), (r'\?\?', 'nullish ??'),
                 (r'\balert\(|\bconfirm\(|\bprompt\(', 'alert/confirm/prompt')]:
    if re.search(pat, t): bad.append(why)
style = '\n'.join(re.findall(r'<style>(.*?)</style>', t, re.S))
for m in re.finditer(r'\{[^{}]*\}', style):
    blk = m.group(0)
    if re.search(r'display:\s*(inline-)?flex', blk) and re.search(r'(?<![-\w])gap:', blk): bad.append('flex gap: ' + blk[:60])
for m in re.finditer(r'style="([^"]*)"', t):
    s = m.group(1)
    if 'flex' in s and re.search(r'(?<![-\w])gap:', s): bad.append('inline flex gap: ' + s[:60])
# page script must be an IIFE (no bare block): Catalina's Safari breaks functions declared inside a block
if not re.search(r'<script>\s*\(function \(\) \{\s*"use strict";', t): bad.append('main script is not an IIFE')
if bad:
    sys.exit('Catalina WebKit incompatibilities: ' + '; '.join(bad))
# ASCII-only output: non-ASCII escaped as \uXXXX inside <script>, as &#x..; elsewhere
def esc_js(s):
    out = []
    for c in s:
        o = ord(c)
        if o < 128: out.append(c)
        elif o < 0x10000: out.append('\\u%04x' % o)
        else:
            u = c.encode('utf-16-be'); out.append('\\u%04x\\u%04x' % (int.from_bytes(u[0:2], 'big'), int.from_bytes(u[2:4], 'big')))
    return ''.join(out)
def esc_html(s): return ''.join(c if ord(c) < 128 else '&#x%x;' % ord(c) for c in s)
out, pos = [], 0
for m in re.finditer(r'(<script\b[^>]*>)(.*?)(</script>)', t, re.S):
    body = m.group(2)
    # the text/plain engine source is evaluated as JS: strip non-ASCII from its comments
    body = esc_js(body)
    out.append(esc_html(t[pos:m.start()])); out.append(m.group(1) + body + m.group(3)); pos = m.end()
out.append(esc_html(t[pos:]))
t = ''.join(out)
assert all(ord(c) < 128 for c in t)
open(os.path.join(root, 'Resources', 'ui', 'index.html'), 'w', encoding='ascii').write(t)
print('index.html', len(t), 'bytes')
