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

test('swiping turns exactly one page, and not while text is selected', async ({ page }) => {
    const swipe = await setup(page, 'novel.epub', 'The Harbour Ledger')
    await page.evaluate(async () => (await import('./js/reader.js')).reader.view.goTo(3)); await page.waitForTimeout(400)
    const start = await at(page)
    await page.locator('.stage').tap({ position: { x: 380, y: 400 } }); await page.waitForTimeout(600)
    const tapped = await at(page)
    expect(tapped).toBeGreaterThan(start)
    await swipe(80, 330); expect(await at(page)).toBeCloseTo(start, 5)
    await swipe(330, 80); expect(await at(page)).toBeCloseTo(tapped, 5)
    await expect(page.locator('#reader.chrome')).toHaveCount(0)
    await page.evaluate(async () => {
        const { reader } = await import('./js/reader.js')
        const { doc } = reader.view.renderer.getContents()[0]
        const seen = reader.location.range, walker = doc.createTreeWalker(doc.body, 4)
        let n
        while ((n = walker.nextNode())) if (seen.comparePoint(n, 0) === 0 && n.nodeValue.trim().length > 30) break
        const r = doc.createRange(); r.setStart(n, 0); r.setEnd(n, 20)
        doc.getSelection().removeAllRanges(); doc.getSelection().addRange(r)
    })
    await expect(page.locator('.selection-bar')).toBeVisible()
    await swipe(330, 80); expect(await at(page)).toBeCloseTo(tapped, 5)
})
test('swiping turns PDF pages', async ({ page }) => {
    const swipe = await setup(page, 'sample.pdf', 'Dogear sample PDF')
    await swipe(330, 80); await expect(page.locator('.foot-left')).toHaveText('Page 2 of 3')
    await swipe(80, 330); await expect(page.locator('.foot-left')).toHaveText('Page 1 of 3')
})
