import { test as base, expect } from '@playwright/test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildFixtures } from './fixtures.mjs'

const test = base.extend({
    fx: [async ({}, use) => { await use(await buildFixtures(mkdtempSync(join(tmpdir(), 'dogear-')))) }, { scope: 'worker' }],
    page: async ({ page }, use) => {
        const errors = []
        page.on('pageerror', e => errors.push(e.stack))
        await page.goto('/')
        await expect(page.locator('.book')).toHaveCount(1)
        await use(page)
        expect(errors, 'no uncaught errors').toEqual([])
    },
})
const file = (fx, name) => (fx instanceof Map ? fx.get(name) : fx[name])
const add = async (page, fx, ...names) => {
    const before = await page.locator('.book').count()
    await page.setInputFiles('#file-input', names.map(n => file(fx, n)))
    await expect(page.locator('.book')).toHaveCount(before + names.length, { timeout: 30000 })
}
const ready = async page => { await expect(page.locator('#reader')).toBeVisible(); await expect(page.locator('.loading')).toBeHidden({ timeout: 20000 }); await page.waitForTimeout(350) }
const open = async (page, title) => {
    await page.evaluate(() => localStorage.setItem('dogear:taught', '1'))
    await page.locator(`.shelf .book-open[aria-label^="Open ${title}"]`).click()
    await ready(page)
}
const tap = async (page, fx, fy = 0.5) => { const { width, height } = page.viewportSize(); await page.mouse.click(width * fx, height * fy); await page.waitForTimeout(450) }
const next = page => tap(page, 0.9), prev = page => tap(page, 0.08), middle = page => tap(page, 0.5)
const at = page => page.evaluate(async () => { const { reader } = await import('./js/reader.js'); await reader.saving; return { cfi: reader.location.cfi, fraction: reader.location.fraction, section: reader.location.section.current, text: reader.location.range?.toString().replace(/\s+/g, ' ').trim().slice(0, 60) } })
const showChrome = async page => { if (!await page.locator('#reader.chrome:not(.peek)').count()) await middle(page); await expect(page.locator('#reader.chrome')).toBeVisible() }
const closeSheet = async page => { await page.locator('dialog [aria-label=Close]').click(); await expect(page.locator('dialog')).toHaveCount(0) }
const goto = async (page, target) => { await page.evaluate(async t => { const { reader } = await import('./js/reader.js'); await reader.jump(t) }, target); await page.waitForTimeout(300) }
// press, hold and drag across the first words of a paragraph on screen
const selectText = page => page.evaluate(async () => {
    const { reader } = await import('./js/reader.js')
    const { doc } = reader.view.renderer.getContents()[0]
    const seen = reader.location.range, w = doc.createTreeWalker(doc.body, 4)
    let n
    while ((n = w.nextNode())) if (seen.comparePoint(n, 0) === 0 && n.nodeValue.trim().length > 60 && n.parentElement.closest('p')) break
    const at = i => { const r = doc.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); return { clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, screenX: 0, screenY: 0 } }
    const fire = (type, t) => { const e = new Event(type, { bubbles: true, cancelable: true }); e.touches = type === 'touchend' ? [] : [t]; e.changedTouches = [t]; n.parentElement.dispatchEvent(e) }
    const wait = ms => new Promise(r => setTimeout(r, ms))
    fire('touchstart', at(1)); await wait(500); fire('touchmove', at(35)); await wait(100); fire('touchend', at(35))
    return reader.selected.text
})
const NOVEL = 'The Harbour Ledger'

test('turns pages by tap and key, and comes back to the same page', async ({ page, fx }) => {
    await add(page, fx, 'novel.epub')
    await open(page, NOVEL)
    for (let i = 0; i < 4; i++) await next(page)
    const four = await at(page)
    await next(page)
    expect((await at(page)).fraction).toBeGreaterThan(four.fraction)
    await prev(page)
    expect((await at(page)).text).toBe(four.text)
    await page.keyboard.press('ArrowRight'); await page.waitForTimeout(450)
    const here = await at(page)
    expect(here.fraction).toBeGreaterThan(four.fraction)
    // the system can kill the app at any time: a reload stands in for that
    await page.reload()
    await ready(page)
    expect((await at(page)).text).toBe(here.text)
    await showChrome(page)
    await page.getByLabel('Back to library').click()
    await expect(page.locator('.current h2')).toHaveText(NOVEL)
})

test('works with no internet after the first visit', async ({ page, fx, context, browserName }) => {
    await add(page, fx, 'novel.epub', 'sample.pdf')
    await page.evaluate(async () => { await navigator.serviceWorker.ready; while (!navigator.serviceWorker.controller) await new Promise(r => setTimeout(r, 50)) })
    await context.setOffline(true)
    await page.reload()
    await expect(page.locator('.book')).toHaveCount(3)
    await open(page, NOVEL); await next(page); await next(page)
    const here = await at(page)
    await page.reload(); await ready(page)
    expect((await at(page)).text).toBe(here.text)
    await goto(page, 3)
    expect(await page.evaluate(async () => { const { reader } = await import('./js/reader.js'); const { doc } = reader.view.renderer.getContents()[0]; await doc.fonts.ready; return [...doc.fonts].some(f => f.family.includes('Literata') && f.status === 'loaded') })).toBe(true)
    await showChrome(page); await page.getByLabel('Back to library').click()
    // PDF engine and text file support are cached as well
    await open(page, 'Dogear sample PDF')
    await expect(page.locator('.foot-left')).toHaveText('Page 1 of 3')
    await showChrome(page); await page.getByLabel('Back to library').click()
    await add(page, fx, 'wrapped.txt')
})

test('bookmarks fold the corner and survive a text size change', async ({ page, fx }) => {
    await add(page, fx, 'novel.epub'); await open(page, NOVEL)
    await goto(page, 3); await next(page)
    const corner = page.locator('.corner')
    await corner.click()
    await expect(corner).toHaveAttribute('aria-pressed', 'true')
    await next(page); await expect(corner).toHaveAttribute('aria-pressed', 'false')
    await prev(page); await expect(corner).toHaveAttribute('aria-pressed', 'true')
    await showChrome(page); await page.locator('.aa').click()
    await page.getByLabel('Larger text').click(); await page.getByLabel('Larger text').click(); await closeSheet(page)
    await showChrome(page); await page.getByLabel('Contents, bookmarks').click(); await page.getByRole('button', { name: 'Bookmarks', exact: true }).click()
    await page.locator('.mark-go').click(); await page.waitForTimeout(600)
    await expect(corner).toHaveAttribute('aria-pressed', 'true')
    await corner.click(); await expect(corner).toHaveAttribute('aria-pressed', 'false')
})

test('highlights and notes save, show in Notes, and can be edited and deleted', async ({ page, fx }) => {
    await add(page, fx, 'novel.epub'); await open(page, NOVEL)
    await goto(page, 3)
    const text = await selectText(page)
    await page.getByLabel('Highlight in green').click()
    await expect(page.locator('.selection-bar')).toBeHidden()
    await selectText(page)
    await page.getByRole('button', { name: 'Note', exact: true }).click()
    await page.getByLabel('Your note on this passage').fill('A <b>note</b>'); await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.locator('#toast')).toContainText('Note saved')
    expect(await page.evaluate(async () => (await (await import('./js/db.js')).all('marks')).map(m => m.color))).toEqual(['green'])
    await page.reload(); await ready(page)
    // the drawing is restored, and tapping it opens the highlight
    const spot = await page.evaluate(async () => {
        const { reader } = await import('./js/reader.js')
        const { overlayer, doc } = reader.view.renderer.getContents()[0]
        const r = overlayer.element.querySelector('rect'), f = doc.defaultView.frameElement.getBoundingClientRect()
        return { n: overlayer.element.querySelectorAll('g').length, x: f.left + +r.getAttribute('x') + 12, y: f.top + +r.getAttribute('y') + 8 }
    })
    expect(spot.n).toBe(1)
    await page.mouse.click(spot.x, spot.y)
    await expect(page.locator('dialog .note-text')).toHaveText('A <b>note</b>')
    await closeSheet(page)
    await showChrome(page); await page.getByLabel('Back to library').click()
    await page.getByRole('button', { name: 'Notes', exact: true }).click()
    await expect(page.locator('#notes .mark-text')).toHaveText(text.trim())
    await page.locator('#notes .mark-go').click(); await ready(page)
    await page.waitForTimeout(400)
    await page.mouse.click(spot.x, spot.y)
    await page.getByRole('button', { name: 'Delete' }).click()
    expect(await page.evaluate(async () => (await (await import('./js/db.js')).all('marks')).length)).toBe(0)
})

test('search, footnote, contents and going back', async ({ page, fx }) => {
    await add(page, fx, 'novel.epub'); await open(page, NOVEL)
    await showChrome(page); await page.getByLabel('Search in book').click()
    await page.getByLabel('Search in this book').fill('the brass heron'); await page.keyboard.press('Enter')
    await expect(page.locator('dialog [role=status]').first()).toHaveText('3 matches', { timeout: 20000 })
    const before = await at(page)
    await page.locator('.result').nth(1).click(); await page.waitForTimeout(600)
    expect((await at(page)).fraction).toBeGreaterThan(before.fraction)
    await showChrome(page); await page.locator('.back-to').click(); await page.waitForTimeout(600)
    expect((await at(page)).fraction).toBeCloseTo(before.fraction, 2)
    await page.evaluate(async () => {
        const { reader } = await import('./js/reader.js')
        for (const [i, s] of reader.book.sections.entries()) {
            const d = await s.createDocument()
            if ([...d.querySelectorAll('a')].some(a => a.getAttributeNS('http://www.idpf.org/2007/ops', 'type') === 'noteref')) { await reader.view.goTo(i); break }
        }
        const { doc } = reader.view.renderer.getContents()[0]
        ;[...doc.querySelectorAll('a')].find(a => a.getAttributeNS('http://www.idpf.org/2007/ops', 'type') === 'noteref').click()
    })
    await expect(page.locator('.footnote')).not.toBeEmpty(); await closeSheet(page)
    await showChrome(page)
    await page.getByLabel('Contents, bookmarks').click()
    await page.locator('.toc button').nth(6).click(); await page.waitForTimeout(600)
    expect((await at(page)).section).toBeGreaterThan(2)
})

test('look settings apply and persist', async ({ page, fx }) => {
    await add(page, fx, 'novel.epub'); await open(page, NOVEL); await goto(page, 3)
    const style = () => page.evaluate(async () => { const { reader } = await import('./js/reader.js'); const { doc } = reader.view.renderer.getContents()[0]; const c = getComputedStyle(doc.querySelector('p')), r = getComputedStyle(doc.documentElement); return { font: c.fontFamily, size: parseFloat(c.fontSize), color: c.color, bg: r.backgroundColor } })
    const before = await style()
    await showChrome(page); await page.locator('.aa').click()
    await page.getByRole('button', { name: 'Black', exact: true }).click()
    await page.getByRole('button', { name: 'Bitter' }).click()
    await page.getByLabel('Larger text').click()
    for (const s of ['Loose', 'Wide']) await page.getByRole('button', { name: s, exact: true }).click()
    await closeSheet(page)
    const after = await style()
    expect(after.font).toContain('Bitter'); expect(after.size).toBeGreaterThan(before.size); expect(after.bg).toBe('rgb(0, 0, 0)')
    await page.reload(); await ready(page)
    expect((await style()).bg).toBe('rgb(0, 0, 0)')
    await showChrome(page); await page.locator('.aa').click()
    await page.getByLabel('Continuous scrolling').click(); await closeSheet(page)
    expect(await page.evaluate(async () => (await import('./js/reader.js')).reader.view.renderer.scrolled)).toBe(true)
})

test('PDF, comic, text and right-to-left books', async ({ page, fx }) => {
    await add(page, fx, 'sample.pdf', 'comic.cbz', 'wrapped.txt', 'long-lines.txt', 'rtl.epub')
    const back = async () => { await showChrome(page); await page.getByLabel('Back to library').click() }
    await open(page, 'Dogear sample PDF')
    await expect(page.locator('.foot-left')).toHaveText('Page 1 of 3')
    await next(page); await expect(page.locator('.foot-left')).not.toHaveText('Page 1 of 3')
    await expect(page.getByLabel('Search in book')).toBeHidden()
    await page.locator('.corner').click(); await expect(page.locator('.corner')).toHaveAttribute('aria-pressed', 'true')
    const n = await page.locator('.foot-left').textContent()
    await page.reload(); await ready(page); await expect(page.locator('.foot-left')).toHaveText(n)
    await back()
    await open(page, 'comic'); await next(page); await expect(page.locator('.foot-left')).toHaveText(/Page [23] of 3/); await back()
    await open(page, 'wrapped'); await next(page); expect((await at(page)).fraction).toBeGreaterThan(0); await back()
    await open(page, 'long-lines'); await next(page); await back()
    const rtl = await page.locator('.shelf .book-open').evaluateAll(e => e.map(x => x.getAttribute('aria-label')).find(x => /[\u0590-\u06ff]/.test(x)))
    await page.locator(`.shelf .book-open[aria-label="${rtl}"]`).click(); await ready(page)
    const a = await at(page); await prev(page)
    expect((await at(page)).fraction).toBeGreaterThan(a.fraction)
})

test('a hostile book cannot run scripts or reach the network', async ({ page, fx }) => {
    const outside = []
    page.on('response', r => { if (/^https?:/.test(r.url()) && !r.url().startsWith('http://127.0.0.1')) outside.push(r.url()) })
    const count = await page.locator('.book').count()
    await page.setInputFiles('#file-input', file(fx, 'hostile.epub'))
    await expect(page.locator('.book')).toHaveCount(count + 1)
    const label = await page.locator('.shelf .book-open').evaluateAll(e => e.map(x => x.getAttribute('aria-label')).find(x => !x.includes('Guide')))
    await page.locator(`.shelf .book-open[aria-label="${label}"]`).click(); await ready(page)
    await page.evaluate(async () => {
        const { reader } = await import('./js/reader.js')
        for (let i = 0; i < reader.book.sections.length; i++) {
            await reader.view.goTo(i)
            await new Promise(r => setTimeout(r, 300))
            for (const a of reader.view.renderer.getContents()[0].doc.querySelectorAll('a')) a.click()
        }
    })
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => window.__pwned)).toBeUndefined()
    expect(outside).toEqual([])
})

test('damaged files are refused, duplicates are recognised', async ({ page, fx }) => {
    await page.setInputFiles('#file-input', file(fx, 'corrupt.epub'))
    await expect(page.locator('dialog')).toContainText('damaged or copy-protected'); await closeSheet(page)
    await add(page, fx, 'nocover.epub')
    await page.setInputFiles('#file-input', file(fx, 'nocover.epub'))
    await expect(page.locator('#toast')).toContainText('already in your library')
    await expect(page.locator('.cloth')).toHaveCount(1)
})

test('backup restores notes and place onto a clean device', async ({ page, fx, browser, contextOptions }) => {
    await add(page, fx, 'novel.epub'); await open(page, NOVEL); await goto(page, 4); await next(page)
    await page.locator('.corner').click(); await selectText(page); await page.getByLabel('Highlight in pink').click(); await page.waitForTimeout(200)
    const here = await at(page)
    await page.evaluate(() => { navigator.canShare = () => false })
    await showChrome(page); await page.getByLabel('Back to library').click(); await page.getByRole('button', { name: 'You', exact: true }).click()
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Back up', exact: true }).click()])
    const text = readFileSync(await dl.path(), 'utf8')
    const ctx = await browser.newContext(contextOptions), fresh = await ctx.newPage()
    await fresh.goto('http://127.0.0.1:4174/'); await expect(fresh.locator('.book')).toHaveCount(1)
    expect(await fresh.evaluate(async t => (await import('./js/you.js')).applyBackup(t), text)).toBe(2)
    await expect(fresh.evaluate(async () => (await import('./js/you.js')).applyBackup('{"app":"x"}'))).rejects.toThrow(/isn’t a Dogear backup/)
    await fresh.reload(); await expect(fresh.locator('.book')).toHaveCount(1)
    await add(fresh, fx, 'novel.epub'); await open(fresh, NOVEL)
    expect((await at(fresh)).text).toBe(here.text)
    await expect(fresh.locator('.corner')).toHaveAttribute('aria-pressed', 'true')
    await ctx.close()
})

test('collections, library search and deleting', async ({ page, fx }) => {
    await add(page, fx, 'novel.epub')
    const options = () => page.getByLabel(`Options for ${NOVEL}`).click()
    await options(); await page.getByRole('button', { name: 'Collections' }).click(); await page.getByRole('button', { name: 'New collection' }).click()
    await page.getByLabel('Name', { exact: true }).fill('Sea'); await page.getByRole('button', { name: 'Create collection' }).click()
    await page.getByRole('button', { name: 'Sea', exact: true }).click(); await expect(page.locator('.book')).toHaveCount(1)
    await page.getByRole('button', { name: 'All', exact: true }).click(); await expect(page.locator('.book')).toHaveCount(2)
    await page.getByLabel('Search your library').fill('harbour'); await expect(page.locator('.book')).toHaveCount(1)
    await page.getByLabel('Search your library').fill('')
    await options(); await page.getByRole('button', { name: 'Delete', exact: true }).click(); await page.getByRole('button', { name: 'Delete book, keep notes' }).click()
    await expect(page.locator('.book')).toHaveCount(1)
})

test('reads aloud and moves through sentences', async ({ page, fx }) => {
    await add(page, fx, 'novel.epub'); await open(page, NOVEL); await goto(page, 3)
    await page.evaluate(() => {
        window.__said = []
        const fake = { speak(u) { __said.push(u.text); this.t = setTimeout(() => u.onend?.(), 120) }, cancel() { clearTimeout(this.t) } }
        Object.defineProperty(window, 'speechSynthesis', { value: fake, configurable: true })
        window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t } }
    })
    await showChrome(page); await page.getByLabel('Read aloud', { exact: true }).first().click()
    await expect.poll(() => page.evaluate(() => __said.length)).toBeGreaterThan(4)
    await page.getByLabel('Pause').click()
    const n = await page.evaluate(() => __said.length); await page.waitForTimeout(400)
    expect(await page.evaluate(() => __said.length)).toBe(n)
    await page.getByLabel('Stop reading aloud').click(); await expect(page.locator('.speech-bar')).toBeHidden()
})

test('press and hold works with the page geometry of every engine', async ({ page, fx }) => {
    await add(page, fx, 'novel.epub'); await open(page, NOVEL); await goto(page, 3)
    const text = await page.evaluate(async () => {
        const { reader } = await import('./js/reader.js')
        const { doc } = reader.view.renderer.getContents()[0]
        const n = doc.querySelector('p').firstChild
        const at = i => { const r = doc.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); return { clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, screenX: 0, screenY: 0 } }
        const fire = (type, t) => { const e = new Event(type, { bubbles: true, cancelable: true }); e.touches = type === 'touchend' ? [] : [t]; e.changedTouches = [t]; doc.body.dispatchEvent(e) }
        const wait = ms => new Promise(r => setTimeout(r, ms))
        fire('touchstart', at(5)); await wait(500); fire('touchmove', at(40)); await wait(100); fire('touchend', at(40))
        return { want: n.nodeValue.slice(0, 45), got: reader.selected.text }
    })
    expect(text.got.length).toBeGreaterThan(30); expect(text.want).toContain(text.got.slice(0, 30))
    await page.getByLabel('Highlight in green').click()
    expect(await page.evaluate(async () => (await (await import('./js/db.js')).all('marks')).length)).toBe(1)
})

test('books are black and white until their colours are switched on', async ({ page, fx }) => {
    await add(page, fx, 'novel.epub'); await open(page, NOVEL); await goto(page, 3)
    const look = () => page.evaluate(async () => {
        const { reader } = await import('./js/reader.js'); const { doc } = reader.view.renderer.getContents()[0]
        const p = doc.querySelector('p'); p.style.color = 'red'
        const i = p.appendChild(doc.createElement('img')); const out = [getComputedStyle(p).color, getComputedStyle(i).filter]; i.remove(); return out
    })
    expect(await look()).toEqual(['rgb(20, 23, 31)', 'grayscale(1)'])
    await showChrome(page); await page.locator('.aa').click(); await page.getByLabel('Show the book’s colours').click(); await closeSheet(page)
    expect(await look()).toEqual(['rgb(255, 0, 0)', 'none'])
})

test('type starts at a comfortable size, and old saved defaults move to it', async ({ page, fx }) => {
    await add(page, fx, 'novel.epub')
    const saved = v => page.evaluate(async v => (await import('./js/db.js')).setKv('settings', v), v)
    const now = () => page.evaluate(async () => { const s = await import('./js/settings.js'); return { px: s.SIZES[s.settings.size], justify: s.settings.justify, theme: s.settings.theme } })
    const old = { theme: 'dusk', font: 'literata', size: 3, spacing: 'normal', margin: 'normal', justify: true }
    const px = await page.evaluate(() => Math.min(screen.width, screen.height) < 600 ? 15 : 18)
    await saved(old); await page.reload(); await expect(page.locator('.book').first()).toBeVisible()
    expect(await now()).toEqual({ px, justify: false, theme: 'dusk' })
    await saved({ ...old, size: 7 }); await page.reload(); await expect(page.locator('.book').first()).toBeVisible()
    expect((await now()).px).toBe(30)
    await saved(old); await page.reload(); await expect(page.locator('.book').first()).toBeVisible()
    await open(page, NOVEL); await goto(page, 3)
    const { chars, lines, align } = await page.evaluate(async () => {
        const { reader } = await import('./js/reader.js'); const { doc } = reader.view.renderer.getContents()[0]
        const p = [...doc.querySelectorAll('p')].sort((a, b) => b.textContent.length - a.textContent.length)[0], c = getComputedStyle(p)
        const r = doc.createRange(); r.selectNodeContents(p)
        const height = [...r.getClientRects()].reduce((a, x) => a.add(`${Math.round(x.left / 400)}:${Math.round(x.top / 8)}`), new Set()).size
        return { chars: p.textContent.length / height, lines: (innerHeight - 88) / parseFloat(c.lineHeight), align: c.textAlign }
    })
    expect(chars).toBeGreaterThan(33); expect(chars).toBeLessThan(80); expect(lines).toBeGreaterThan(25); expect(align).not.toBe('justify')
})
