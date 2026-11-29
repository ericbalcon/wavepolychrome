#!/usr/bin/env python3
"""Prints docs/manual/manual.html to docs/WavePolyChrome-Manual.pdf with headless Chrome (playwright)."""
import asyncio, os
from playwright.async_api import async_playwright
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
async def main():
    async with async_playwright() as p:
        exe = os.environ.get('CHROME') or None
        b = await p.chromium.launch(executable_path=exe, args=['--no-sandbox'])
        pg = await b.new_page()
        await pg.goto('file://' + os.path.join(root, 'docs', 'manual', 'manual.html'))
        await pg.wait_for_timeout(300)
        await pg.pdf(path=os.path.join(root, 'docs', 'WavePolyChrome-Manual.pdf'), format='A4', print_background=True, prefer_css_page_size=True,
                     display_header_footer=True, header_template='<span></span>',
                     footer_template='<div style="font-size:8px;width:100%;text-align:center;color:#8a7a64">WavePolyChrome by Eric Tripper — page <span class="pageNumber"></span> / <span class="totalPages"></span></div>')
        await b.close()
asyncio.run(main())
print('docs/WavePolyChrome-Manual.pdf written')
