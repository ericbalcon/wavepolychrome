import asyncio, subprocess, time, sys, os
from playwright.async_api import async_playwright
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8766'], cwd=os.path.dirname(os.path.abspath(__file__)), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'])
        pg = await b.new_page(viewport={'width':1920,'height':1080})
        pg.on('pageerror', lambda e: print('ERR', e))
        await pg.goto('http://localhost:8766/index.html')
        await pg.wait_for_function('window.__done === true', timeout=180000)
        await pg.wait_for_timeout(5000)
        await pg.screenshot(path=os.path.join(os.path.dirname(os.path.abspath(__file__)),'WavePolyChrome-promo-3d.png'))
        await b.close()
try: asyncio.run(main())
finally: srv.terminate()
