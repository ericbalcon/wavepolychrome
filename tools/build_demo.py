#!/usr/bin/env python3
"""Builds the website demo of WavePolyChrome (erictrippermusic.com/play/wavepolychrome.html) from
Resources/ui/index.html: the same page with window.WC_DEMO=true, which keeps 10 factory presets and turns
off preset saving, export and import (the Save button becomes a link to the Ko-fi shop).
The plugin never sets WC_DEMO, and demo mode is ignored when window.__JUCE__ is present.
Usage: python3 tools/build_ui.py && python3 tools/build_demo.py [output.html]"""
import os, re, sys
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
t = open(os.path.join(root, 'Resources', 'ui', 'index.html'), encoding='ascii').read()
head = '<meta charset="utf-8">'
if t.count(head) != 1: sys.exit('charset meta not found')
t = t.replace(head, head + '\n<script>window.WC_DEMO=true;</script>', 1)
t, n = re.subn(r'<title>.*?</title>', '<title>WavePolyChrome &#xb7; Demo</title>', t, count=1, flags=re.S)
if n != 1: sys.exit('<title> not found')
out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'dist', 'wavepolychrome-demo.html')
os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
open(out, 'w', encoding='ascii').write(t)
print(out, len(t), 'bytes')
