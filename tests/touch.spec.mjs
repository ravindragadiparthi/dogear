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

const prosePDF = async context => {
    const p = await context.newPage()
    const para = i => `<p>${Array.from({ length: 9 }, (_, k) => `Keeper number ${i * 10 + k} walked along the quiet harbour wall and wrote down the colour of the water before breakfast.`).join(' ')}</p>`
    await p.setContent(`<title>Harbour Notes</title><body style="font:12pt Georgia">${[1, 2, 3].map(c => `<h1 style="break-before:page">Watch ${c}</h1>${Array.from({ length: 9 }, (_, i) => para(c * 10 + i)).join('')}`).join('')}`)
    const path = join(mkdtempSync(join(tmpdir(), 'dogear-')), 'notes.pdf')
    await p.pdf({ path, displayHeaderFooter: true, headerTemplate: '<b style="font-size:9px;margin:auto">Running title</b>', footerTemplate: '<i style="font-size:9px;margin:auto" class="pageNumber"></i>', margin: { top: '70px', bottom: '70px' } })
    await p.close()
    return path
}
test('a PDF opens as text, can be highlighted, closed, reopened and shown as pages', async ({ page, context }) => {
    const path = await prosePDF(context)
    await page.addInitScript(() => localStorage.setItem('dogear:taught', '1'))
    await page.goto('/'); await expect(page.locator('.book')).toHaveCount(1)
    await page.setInputFiles('#file-input', path); await expect(page.locator('.book')).toHaveCount(2)
    const open = async () => { await page.locator('.shelf .book-open').first().tap(); await expect(page.locator('.loading')).toBeHidden({ timeout: 20000 }); await page.waitForTimeout(500) }
    await open()
    const info = await page.evaluate(async () => {
        const { reader } = await import('./js/reader.js')
        const docs = await Promise.all(reader.book.sections.map(s => s.createDocument()))
        const ps = docs.flatMap(d => [...d.querySelectorAll('p')].map(x => x.textContent.trim()))
        return { mode: reader.mode, heads: docs.flatMap(d => [...d.querySelectorAll('h1,h2,h3')].map(x => x.textContent.trim())), n: ps.length, broken: ps.filter(x => !/breakfast\.$/.test(x) || !/^Keeper/.test(x)).length, junk: ps.some(x => /Running title/.test(x)) }
    })
    expect(info).toEqual({ mode: 'text', heads: ['Watch 1', 'Watch 2', 'Watch 3'], n: 27, broken: 0, junk: false })
    for (let i = 0; i < 3; i++) { await page.touchscreen.tap(380, 400); await page.waitForTimeout(600) }
    const place = await at(page); expect(place).toBeGreaterThan(0)
    const cdp = await context.newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 150, y: 400 }] }); await page.waitForTimeout(600)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 250, y: 470 }] }); await page.waitForTimeout(100)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.getByLabel('Highlight in pink').tap()
    const leave = async () => { await page.touchscreen.tap(200, 45); await page.waitForTimeout(300); await page.getByLabel('Back to library').tap(); await expect(page.locator('#reader')).toBeHidden() }
    await leave(); await open()
    expect(await at(page)).toBeCloseTo(place, 5)
    expect(await page.evaluate(async () => (await import('./js/reader.js')).reader.view.renderer.getContents()[0].overlayer.element.querySelectorAll('g').length)).toBe(1)
    await page.touchscreen.tap(200, 45); await page.waitForTimeout(300); await page.locator('.aa').tap(); await page.getByLabel('Original pages').tap()
    await expect(page.locator('.foot-left')).toHaveText(/^Page \d+ of \d+$/, { timeout: 15000 })
    await page.waitForTimeout(500)
    await leave(); await open()
    await expect(page.locator('.foot-left')).toHaveText(/^Page \d+ of \d+$/)
})

test('the way out works on fixed pages without clicks, and while zoomed in', async ({ page, context }) => {
    // iOS doesn't turn taps on plain page content into clicks, so block them here
    await page.addInitScript(() => { if (window !== top) addEventListener('click', e => e.stopImmediatePropagation(), true) })
    await setup(page, 'sample.pdf', 'Dogear sample PDF')
    await page.evaluate(async () => { for (const { doc } of (await import('./js/reader.js')).reader.view.renderer.getContents()) doc.defaultView.addEventListener('click', e => e.stopImmediatePropagation(), true) })
    await page.waitForTimeout(3600); await expect(page.locator('#reader.chrome')).toHaveCount(0)
    await page.touchscreen.tap(200, 400); await expect(page.locator('#reader.chrome')).toBeVisible()
    await page.touchscreen.tap(200, 400); await expect(page.locator('#reader.chrome')).toHaveCount(0)
    const cdp = await context.newCDPSession(page)
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2.5 }); await page.waitForTimeout(300)
    expect(await page.evaluate(() => visualViewport.scale)).toBeGreaterThan(2)
    await page.evaluate(async () => (await import('./js/reader.js')).reader.toggleChrome(false))
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 400 }] }); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(page.locator('#reader.chrome')).toHaveCount(1); await page.waitForTimeout(400)
    const seen = await page.evaluate(() => { const b = document.querySelector('.library-button').getBoundingClientRect(), v = visualViewport; return b.left >= v.offsetLeft - 1 && b.top >= v.offsetTop - 1 && b.right <= v.offsetLeft + v.width + 1 && b.bottom <= v.offsetTop + v.height + 1 })
    expect(seen).toBe(true)
    await page.evaluate(() => document.querySelector('.library-button').click())
    await expect(page.locator('#reader')).toBeHidden(); await expect(page.locator('.current h2')).toBeVisible()
})

test('a technical PDF keeps its code, diagrams and contents lines', async ({ page, context }) => {
    const p = await context.newPage(), prose = 'The service publishes an event whenever the order changes state, and every consumer keeps a copy of the data. '
    await p.setContent(`<title>Service Notes</title><body style="font:11pt Georgia"><h1>contents</h1>${[1, 2, 3, 4, 5, 6].map(i => `<div>${i}.1 Designing part ${i} ${i * 30}</div><div><i>Using push-based configuration ${i * 30 + 2}</i></div>`).join('')}
        <h1 style="break-before:page">Events</h1><p>${prose.repeat(5)}</p><pre style="font:9pt Courier New">class Orders {\n    void approve() {\n        publish();\n    }\n\n    int id;\n}</pre><p>${prose.repeat(4)}</p>
        <svg width="460" height="150" font-size="12">${[0, 1, 2].map(i => `<rect x="${10 + i * 155}" y="20" width="110" height="60" fill="#eef" stroke="#000"/><text x="${22 + i * 155}" y="54">Label ${i}</text><path d="M${60 + i * 155} 80v40h30" fill="none" stroke="#000"/>`).join('')}</svg><p>${prose.repeat(6)}</p>`)
    const path = join(mkdtempSync(join(tmpdir(), 'dogear-')), 'tech.pdf')
    await p.pdf({ path, format: 'A5', margin: { top: '60px', bottom: '60px', left: '50px', right: '50px' } }); await p.close()
    await page.addInitScript(() => localStorage.setItem('dogear:taught', '1'))
    await page.goto('/'); await expect(page.locator('.book')).toHaveCount(1)
    await page.setInputFiles('#file-input', path); await expect(page.locator('.book')).toHaveCount(2)
    await page.locator('.shelf .book-open').first().tap(); await expect(page.locator('.foot-left')).toHaveText(/Page/, { timeout: 20000 })
    const out = await page.evaluate(async () => {
        const { reader } = await import('./js/reader.js'), docs = await Promise.all(reader.book.sections.map(s => s.createDocument()))
        const all = q => docs.flatMap(d => [...d.querySelectorAll(q)])
        return { code: all('pre').map(x => x.textContent), drawn: all('img.drawn').length, labels: all('p, h1, h2, h3').filter(x => /Label/.test(x.textContent)).length, entries: all('p').filter(x => /^\d\.1 Designing part \d \d+$/.test(x.textContent.trim())).length }
    })
    expect(out).toEqual({ code: ['class Orders {\n    void approve() {\n        publish();\n    }\n\n    int id;\n}'], drawn: 1, labels: 0, entries: 6 })
})
