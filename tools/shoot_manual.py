#!/usr/bin/env python3
"""Screenshots of the panel and of each section for the manual (docs/manual/img). Needs playwright + Chrome.
Run after tools/build_ui.py. CHROME=/path/to/chrome to use a system Chrome."""
import asyncio, os
from playwright.async_api import async_playwright
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = os.path.join(root, 'docs', 'manual', 'img')
NAMES = ['percussive', 'strings', 'ensemble', 'vocal_chorus', 'phaser', 'general']
async def main():
    os.makedirs(out, exist_ok=True)
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get('CHROME') or None, args=['--no-sandbox'])
        pg = await b.new_page(viewport={'width': 1600, 'height': 900}, device_scale_factor=2)
        await pg.goto('file://' + os.path.join(root, 'Resources', 'ui', 'index.html'))
        await pg.wait_for_timeout(500)
        await pg.evaluate("document.getElementById('startOv').style.display='none'")
        # a representative preset so every section is lit
        await pg.evaluate("""(function(){ var n=document.getElementById('nextP'); for(var i=0;i<15;i++) n.click(); })()""")
        await pg.wait_for_timeout(700)
        st = await pg.query_selector('#stage')
        await st.screenshot(path=os.path.join(out, 'panel.jpg'), type='jpeg', quality=88)
        mods = await pg.query_selector_all('.mod')
        for name, m in zip(NAMES, mods):
            bb = await m.bounding_box()
            await pg.screenshot(path=os.path.join(out, name + '.jpg'), type='jpeg', quality=90,
                                clip={'x': bb['x'] - 2, 'y': bb['y'] - 2, 'width': bb['width'] + 4, 'height': bb['height'] - 40})
        hd = await pg.query_selector('#head')
        bb = await hd.bounding_box()
        await pg.screenshot(path=os.path.join(out, 'header.jpg'), type='jpeg', quality=90, clip={'x': bb['x'] - 6, 'y': bb['y'] - 4, 'width': bb['width'] + 12, 'height': bb['height'] + 8})
        kb = await pg.query_selector('#kbArea')
        await kb.screenshot(path=os.path.join(out, 'keyboard.jpg'), type='jpeg', quality=88)
        # preset menu open
        await pg.click('#lcd'); await pg.wait_for_timeout(300)
        await pg.screenshot(path=os.path.join(out, 'presets.jpg'), type='jpeg', quality=88, clip={'x': 500, 'y': 0, 'width': 560, 'height': 560})
        await pg.mouse.click(800, 820)
        # knob with its value display
        await pg.hover('.knob'); await pg.wait_for_timeout(250)
        k = await pg.query_selector('.knob'); bb = await k.bounding_box()
        await pg.screenshot(path=os.path.join(out, 'knob.jpg'), type='jpeg', quality=90, clip={'x': bb['x'] - 30, 'y': bb['y'] - 12, 'width': bb['width'] + 60, 'height': bb['height'] + 50})
        await b.close()
asyncio.run(main())
print('screenshots in docs/manual/img')
