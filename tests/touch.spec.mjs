// Real touch input, dispatched by the browser itself (Chromium only: WebKit has no such hook).
import { test, expect, devices } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildFixtures } from './fixtures.mjs'

const { defaultBrowserType, ...phone } = devices['Pixel 7']
test.use(phone)
test.skip(({ browserName }) => browserName !== 'chromium', 'needs the Chromium touch hook')

const setup = async (page, name, title) => {
    const fx = await buildFixtures(mkdtempSync(join(tmpdir(), 'dogear-')))
    await page.addInitScript(() => localStorage.setItem('dogear:taught', '1'))
    await page.goto('/'); await expect(page.locator('.book')).toHaveCount(1)
    await page.setInputFiles('#file-input', fx[name]); await expect(page.locator('.book')).toHaveCount(2)
    await page.locator(`.shelf .book-open[aria-label^="Open ${title}"]`).tap()
    await expect(page.locator('.loading')).toBeHidden(); await page.waitForTimeout(500)
    const cdp = await page.context().newCDPSession(page)
    const send = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    return async (x1, x2, y = 400) => {
        await send('touchStart', x1, y)
        for (let i = 1; i <= 8; i++) { await send('touchMove', x1 + (x2 - x1) * i / 8, y); await page.waitForTimeout(16) }
        await send('touchEnd'); await page.waitForTimeout(700)
    }
}
const at = page => page.evaluate(async () => (await import('./js/reader.js')).reader.location.fraction)

test('swiping turns exactly one page', async ({ page }) => {
    const swipe = await setup(page, 'novel.epub', 'The Harbour Ledger')
    await page.evaluate(async () => (await import('./js/reader.js')).reader.view.goTo(3)); await page.waitForTimeout(400)
    const start = await at(page)
    await page.locator('.stage').tap({ position: { x: 380, y: 400 } }); await page.waitForTimeout(600)
    const tapped = await at(page)
    expect(tapped).toBeGreaterThan(start)
    await swipe(80, 330); expect(await at(page)).toBeCloseTo(start, 5)
    await swipe(330, 80); expect(await at(page)).toBeCloseTo(tapped, 5)
    await expect(page.locator('#reader.chrome')).toHaveCount(0)
})
test('swiping turns PDF pages', async ({ page }) => {
    const swipe = await setup(page, 'sample.pdf', 'Dogear sample PDF')
    await swipe(330, 80); await expect(page.locator('.foot-left')).toHaveText('Page 2 of 3')
    await swipe(80, 330); await expect(page.locator('.foot-left')).toHaveText('Page 1 of 3')
})

test('pressing and holding selects a word, dragging extends it, and a colour saves it', async ({ page }) => {
    await setup(page, 'novel.epub', 'The Harbour Ledger')
    await page.evaluate(async () => (await import('./js/reader.js')).reader.view.goTo(3)); await page.waitForTimeout(500)
    const before = await at(page)
    const cdp = await page.context().newCDPSession(page)
    const send = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    const spot = await page.evaluate(async () => {
        const { doc } = (await import('./js/reader.js')).reader.view.renderer.getContents()[0]
        const f = doc.defaultView.frameElement.getBoundingClientRect(), n = doc.querySelector('p').firstChild
        const box = i => { const r = doc.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); return [f.left + b.left + b.width / 2, f.top + b.top + b.height / 2] }
        return { a: box(5), b: box(60) }
    })
    await send('touchStart', ...spot.a); await page.waitForTimeout(150)
    await send('touchMove', spot.a[0] + 3, spot.a[1] + 2); await page.waitForTimeout(450)
    for (let i = 1; i <= 6; i++) { await send('touchMove', spot.a[0] + (spot.b[0] - spot.a[0]) * i / 6, spot.a[1] + (spot.b[1] - spot.a[1]) * i / 6); await page.waitForTimeout(30) }
    await send('touchEnd')
    await expect(page.locator('.selection-bar')).toBeVisible()
    expect(await at(page)).toBeCloseTo(before, 6)
    await page.waitForTimeout(500)
    await page.getByLabel('Highlight in blue').tap()
    await expect(page.locator('.selection-bar')).toBeHidden()
    const [mark] = await page.evaluate(async () => (await import('./js/db.js')).all('marks'))
    expect(mark.color).toBe('blue'); expect(mark.text.split(' ').length).toBeGreaterThan(6)
    await page.locator('body').evaluate(() => {}); await page.touchscreen.tap(...spot.a)
    await expect(page.locator('dialog .quote')).toHaveText(mark.text)
})
