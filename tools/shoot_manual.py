#!/usr/bin/env python3
"""Screenshots of the panel and of each section for the manual (docs/manual/img). Needs playwright + Chrome.
Run after tools/build_ui.py. CHROME=/path/to/chrome to use a system Chrome."""
import asyncio, os
from playwright.async_api import async_playwright
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = os.path.join(root, 'docs', 'manual', 'img')
NAMES = ['percussive', 'strings', 'ensemble', 'vocal_chorus', 'phaser', 'general', 'adsr', 'xyeq']
async def shot(pg, el, name, pad=2):
    bb = await el.bounding_box()
    await pg.screenshot(path=os.path.join(out, name + '.jpg'), type='jpeg', quality=90,
                        clip={'x': bb['x'] - pad, 'y': bb['y'] - pad, 'width': bb['width'] + 2 * pad, 'height': bb['height'] + 2 * pad})
async def main():
    os.makedirs(out, exist_ok=True)
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get('CHROME') or None, args=['--no-sandbox'])
        pg = await b.new_page(viewport={'width': 1600, 'height': 900}, device_scale_factor=2)
        await pg.goto('file://' + os.path.join(root, 'Resources', 'ui', 'index.html'))
        await pg.wait_for_timeout(500)
        await pg.evaluate("document.getElementById('startOv').style.display='none'")
        # a representative preset with every section lit, from the preset browser
        await pg.click('#lcd'); await pg.wait_for_timeout(250)
        await pg.screenshot(path=os.path.join(out, 'presets.jpg'), type='jpeg', quality=88, clip={'x': 120, 'y': 96, 'width': 1370, 'height': 560})
        await pg.click('#menu .it:text-is("Full Combo")'); await pg.wait_for_timeout(300)
        # LFO of the Strings panel on Brilliance (shows the cable target and the moving knob), ADSR + XY EQ on
        j = await pg.query_selector('#row1 .group:nth-child(2) .jack .sk'); jb = await j.bounding_box()
        k = await pg.query_selector('.knob[data-id="str_bril"]'); kb = await k.bounding_box()
        await pg.mouse.move(jb['x'] + 10, jb['y'] + 10); await pg.mouse.down(); await pg.mouse.move(kb['x'] + 27, kb['y'] + 27, steps=8); await pg.mouse.up()
        await pg.click('#row3 .group:nth-child(1) .tpow'); await pg.click('#row3 .group:nth-child(2) .tpow')
        await pg.wait_for_timeout(900)
        await pg.evaluate("document.getElementById('toast').style.display='none'")
        st = await pg.query_selector('#stage')
        await st.screenshot(path=os.path.join(out, 'panel.jpg'), type='jpeg', quality=88)
        groups = await pg.query_selector_all('#row1 .group, #row2 .group, #row3 .group')
        for name, g in zip(NAMES, groups): await shot(pg, g, name)
        await shot(pg, await pg.query_selector('.top'), 'header', 4)
        await shot(pg, await pg.query_selector('#row1 .group:nth-child(2) .lfo'), 'lfo', 4)
        await pg.hover('.knob[data-id="str_ens"]'); await pg.wait_for_timeout(250)
        k = await pg.query_selector('.knob[data-id="str_ens"]'); bb = await k.bounding_box()
        await pg.screenshot(path=os.path.join(out, 'knob.jpg'), type='jpeg', quality=90, clip={'x': bb['x'] - 30, 'y': bb['y'] - 30, 'width': bb['width'] + 60, 'height': bb['height'] + 60})
        # FX page
        await pg.click('#fxBtn'); await pg.click('#fxrow .group:nth-child(1) .tpow'); await pg.wait_for_timeout(500)
        await shot(pg, await pg.query_selector('#fxPage'), 'fx', 2)
        await b.close()
asyncio.run(main())
print('screenshots in docs/manual/img')
