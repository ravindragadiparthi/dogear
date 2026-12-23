import '../vendor/foliate/view.js'
import { Overlayer } from '../vendor/foliate/overlayer.js'
import * as CFI from '../vendor/foliate/epubcfi.js'
import * as db from './db.js'
import { newId } from './ids.js'
import { reanchor } from './reanchor.js'
import { openBook, openPDFText } from './books.js'
import { settings, saveSettings, THEMES, FONTS, SIZES, SPACINGS, MARGINS, COLORS } from './settings.js'
import { h, icon, iconButton, sheet, toast, hideToast, promptSheet, confirmSheet, percent, duration, dayKey, $ } from './util.js'
import { Speaker } from './speech.js'
import { Hold } from './hold.js'

// Book pages live in blob: frames, which some browsers keep outside the service
// worker, so font files are fetched here and passed in as blob: URLs instead.
const faces = new Map()
const loadFaces = async key => {
    const family = FONTS[key].css?.split(',')[0]
    if (faces.has(key)) return
    const sheetEl = [...document.styleSheets].find(s => s.href?.endsWith('fonts.css'))
    const rules = [...sheetEl?.cssRules ?? []].filter(r => r.style?.getPropertyValue('font-family').replace(/["']/g, '') === family)
    const css = await Promise.all(rules.map(async r => {
        const name = r.cssText.match(/([\w-]+\.woff2)/)?.[1]
        const res = await fetch(new URL(`../fonts/${name}`, import.meta.url))
        if (!res.ok) throw new Error(`Font ${name} is missing`)
        const url = URL.createObjectURL(await res.blob())
        return r.cssText.replace(/url\([^)]*\)/, `url("${url}")`)
    }))
    faces.set(key, css.join('\n'))
}

const MARKER = '/* dogear */'
const bookCSS = () => {
    const t = THEMES[settings.theme], font = FONTS[settings.font].css
    return `${MARKER}${faces.get(settings.font) ?? ''}
    @namespace epub "http://www.idpf.org/2007/ops";
    html {
        color-scheme: ${t.dark ? 'dark' : 'light'};
        color: ${t.fg} !important; background: ${t.bg} !important;
        font-size: ${SIZES[settings.size]}px !important;
        -webkit-text-size-adjust: 100%; text-size-adjust: 100%;
        cursor: pointer; -webkit-tap-highlight-color: transparent;
        --overlayer-highlight-opacity: ${t.dark ? .38 : .42};
        --overlayer-highlight-blend-mode: ${t.dark ? 'normal' : 'multiply'};
    }
    body { color: inherit !important; background: transparent !important; }
    ${t.dark || !settings.color ? `body *:not(img, svg, svg *, video) { color: inherit !important; background-color: transparent !important; border-color: ${t.fg}55 !important; }` : ''}
    ${font ? `body, body *:not(pre, pre *, code, code *, kbd, samp, svg, svg *, math, math *) { font-family: ${font} !important; }` : ''}
    ${settings.color ? `body a:any-link { color: ${t.link} !important; }` : 'img, svg, video { filter: grayscale(1); }'}
    @media (pointer: coarse) { html, body, body * { -webkit-user-select: none !important; user-select: none !important; -webkit-touch-callout: none !important; } }
    p, li, blockquote, dd {
        line-height: ${SPACINGS[settings.spacing]} !important;
        hanging-punctuation: allow-end last; widows: 2; orphans: 2;
    }
    p, li, dd {
        ${settings.justify ? 'text-align: justify;' : ''}
        -webkit-hyphens: auto; hyphens: auto;
        -webkit-hyphenate-limit-before: 3; -webkit-hyphenate-limit-after: 3; hyphenate-limit-chars: 6 3 3;
    }
    ${settings.justify ? '' : '[data-dogear-justified] { text-align: start !important; }'}
    h1, h2, h3, h4, h5, h6 { break-inside: avoid; -webkit-column-break-inside: avoid; break-after: avoid; -webkit-column-break-after: avoid; line-height: 1.25; text-wrap: balance; -webkit-hyphens: manual; hyphens: manual; }
    [align="left"] { text-align: left; } [align="right"] { text-align: right; } [align="center"] { text-align: center; }
    pre { white-space: pre-wrap !important; overflow-wrap: anywhere; font-size: .76em; line-height: 1.45; text-align: start; }
    ${t.dark ? 'img.drawn { filter: grayscale(1) invert(.88); }' : ''}
    img, svg { max-width: 100%; }
    aside[epub|type~="footnote"], aside[epub|type~="endnote"], aside[epub|type~="rearnote"] { display: none; }
    ::selection { background: #F2B70577; }`
}


// Finds the text the book itself justifies, so it can be set ragged while
// centred and right-aligned lines stay where the author put them.
const markJustified = doc => {
    const ours = [...doc.querySelectorAll('style')].filter(s => s.textContent.startsWith(MARKER))
    for (const s of ours) s.disabled = true
    const found = [...doc.body?.querySelectorAll('p, li, dd, div, blockquote, section') ?? []]
        .filter(el => doc.defaultView.getComputedStyle(el).textAlign === 'justify')
    for (const el of found) el.dataset.dogearJustified = ''
    for (const s of ours) s.disabled = false
}

class Reader {
    #root = $('#reader')
    #jumps = []
    #marks = []
    #lastTurn = null
    #hadSelection = false
    #searchRun = 0
    #turnsSinceSearch = null

    constructor() {
        for (const type of ['resize', 'scroll']) visualViewport.addEventListener(type, () => this.chrome && this.#placeBars())
    }
    get isOpen() { return !!this.view }

    async open(id, { fraction } = {}) {
        if (this.view) await this.close()
        const token = this.token = Symbol()
        this.meta = await db.get('books', id)
        if (!this.meta) throw new Error('This book is no longer in your library.')
        this.#build()
        this.#root.hidden = false
        document.body.classList.add('reading')
        this.applyTheme()
        try {
            const isPDF = this.meta.format === 'PDF'
            let book = null
            if (isPDF && this.meta.view !== 'pages') {
                book = await openPDFText(this.meta, p => {
                    if (this.token === token) this.loading.textContent = `Preparing the text… ${percent(p)}`
                }).catch(e => { console.warn('Showing the original pages instead', e); return null })
                this.noText = !book
            }
            this.mode = !isPDF ? '' : book ? 'text' : 'pages'
            book ??= await openBook(await db.getFile(this.meta))
            if (this.token !== token) return book.destroy?.()
            this.book = book
            this.fixed = book.rendition?.layout === 'pre-paginated'
            this.#root.classList.toggle('fixed', this.fixed)
            this.#marks = await db.marksOf(id)
            const view = this.view = document.createElement('foliate-view')
            this.stage.append(view)
            this.#listen(view)
            await loadFaces(settings.font).catch(e => console.warn('Using a system font instead', e))
            await view.open(book)
            // marks made in an earlier version of this PDF's text move to the same words
            const stale = this.mode === 'text' ? this.#marks.filter(m => m.mode === 'text' && (m.textVersion ?? 0) !== book.textVersion) : []
            if (stale.length) {
                const moved = await reanchor(stale, book, (i, range) => view.getCFI(i, range))
                for (const m of moved) {
                    m.textVersion = book.textVersion
                    await db.put('marks', m)
                }
                this.#marks = [...this.#marks.filter(m => !stale.includes(m)), ...moved]
                if (this.token !== token) return
            }
            this.applyLayout()
            this.configureFor()
            // text and page views of a PDF number their places differently
            const sameView = !isPDF || (this.meta.cfiMode ?? 'pages') === this.mode
            let start = sameView && fraction == null ? this.meta.cfi : null
            const resume = fraction ?? (sameView ? null : this.meta.progress)
            // a finished book opens from the beginning, ready to read again
            if (this.meta.finished && this.meta.progress > 0.99) start = null
            if (resume > 0 && resume < 0.99) await view.goToFraction(resume)
            else await view.init({ lastLocation: start, showTextStart: !start && this.fixed })
            if (!view.lastLocation) await view.goTo(0)
            if (this.token !== token) return
            this.loading.hidden = true
            if (!localStorage.getItem('dogear:taught')) {
                localStorage.setItem('dogear:taught', '1')
                this.toggleChrome(true)
                toast('Tap the sides to turn pages, and the middle or top for controls and the way back to your library.')
            }
            else this.#peek()
            db.patch('books', id, b => b && { ...b, openedAt: Date.now(), fixed: this.fixed })
            this.#keepAwake()
        } catch (e) {
            await this.close()
            throw e
        }
    }

    async close() {
        this.token = null
        clearTimeout(this.peek)
        this.peek = null
        this.#unzoom()
        this.speaker?.stop()
        this.#countTime()
        this.#searchRun++
        try { this.view?.close() } catch (e) { console.warn(e) }
        this.view?.remove()
        this.book?.destroy?.()
        this.view = this.book = this.speaker = this.location = null
        this.#jumps = []
        this.#lastTurn = null
        this.#turnsSinceSearch = null
        this.#root.hidden = true
        this.#root.replaceChildren()
        document.body.classList.remove('reading')
        this.wakeLock?.release().catch(() => {})
        this.wakeLock = null
    }

    // Leaving a zoomed page mustn't leave the library zoomed in too.
    #unzoom() {
        if (visualViewport.scale <= 1.01) return
        const meta = document.querySelector('meta[name=viewport]'), was = meta.content
        meta.content = `${was}, maximum-scale=1`
        setTimeout(() => { meta.content = was }, 300)
    }

    // ---- interface -------------------------------------------------------
    #build() {
        this.stage = h('div', { class: 'stage' })
        this.loading = h('p', { class: 'loading', role: 'status' }, 'Opening…')
        this.head = h('div', { class: 'running-head' })
        this.footLeft = h('button', { class: 'foot-left', 'aria-label': 'Change reading info', onclick: () => this.#cycleFooter() })
        this.footRight = h('span', { class: 'foot-right' })
        this.corner = h('button', { class: 'corner', 'aria-label': 'Bookmark this page', 'aria-pressed': 'false', onclick: () => this.toggleBookmark() }, h('i'))
        this.titleEl = h('span', { class: 'bar-title' }, this.meta.title)
        this.speakButton = iconButton('speak', 'Read aloud', () => this.startSpeaking())
        this.searchButton = iconButton('search', 'Search in book', () => this.openSearch())
        this.top = h('header', { class: 'bar top' },
            h('button', { class: 'library-button', 'aria-label': 'Back to library', onclick: () => this.onexit?.() }, icon('back'), 'Library'),
            this.titleEl, this.searchButton, this.speakButton,
            h('button', { class: 'icon-button aa', 'aria-label': 'Text and theme', title: 'Text and theme', onclick: () => this.openLook() }, 'Aa'),
            iconButton('list', 'Contents, bookmarks and notes', () => this.openContents()))
        this.scrub = h('input', {
            type: 'range', min: 0, max: 1000, step: 1, 'aria-label': 'Position in book',
            oninput: () => { this.scrubLabel.textContent = percent(this.scrub.value / 1000) },
            onchange: () => { this.#remember(); this.view.goToFraction(this.scrub.value / 1000) },
        })
        this.scrubLabel = h('span', { class: 'scrub-label' })
        this.backTo = h('button', { class: 'back-to', hidden: true, onclick: () => this.#goBack() })
        this.bottom = h('footer', { class: 'bar bottom' }, this.backTo, this.scrub, this.scrubLabel)
        this.selectionBar = h('div', { class: 'selection-bar', hidden: true, role: 'toolbar', 'aria-label': 'Selected text' })
        this.speechBar = h('div', { class: 'speech-bar', hidden: true, role: 'toolbar', 'aria-label': 'Read aloud' })
        this.dimmer = h('div', { class: 'dimmer' })
        this.#root.replaceChildren(this.stage, this.head, this.footLeft, this.footRight, this.corner,
            this.loading, this.top, this.bottom, this.selectionBar, this.speechBar, this.dimmer)
        this.toggleChrome(false)
        // taps in the page margins, outside the book's own frame
        this.stage.onclick = e => this.#tap(e.clientX, e.clientY)
    }

    // Show the controls briefly as a book opens, so the way back is never hidden.
    #peek() {
        this.toggleChrome(true)
        this.peek = setTimeout(() => this.toggleChrome(false), 3500)
        this.#root.classList.add('peek')
    }
    // While zoomed in, keep the bars inside the part of the page you can see.
    #placeBars() {
        const v = visualViewport, s = this.#root.style
        s.setProperty('--zx', `${v.offsetLeft}px`)
        s.setProperty('--zy', `${v.offsetTop}px`)
        s.setProperty('--zb', `${v.offsetTop + v.height - innerHeight}px`)
        s.setProperty('--zs', 1 / v.scale)
    }
    toggleChrome(show = !this.chrome) {
        clearTimeout(this.peek)
        this.peek = null
        this.#root.classList.remove('peek')
        this.#placeBars()
        this.chrome = show
        this.#root.classList.toggle('chrome', show)
        this.top.inert = this.bottom.inert = !show
        if (show) this.#showBackTo()
    }

    applyTheme() {
        const t = THEMES[settings.theme]
        const s = this.#root.style
        s.setProperty('--page', t.bg)
        s.setProperty('--ink', t.fg)
        s.colorScheme = t.dark ? 'dark' : 'light'
        this.#root.classList.toggle('dark', !!t.dark)
        this.dimmer.style.opacity = settings.dim
        for (const m of document.querySelectorAll('meta[name=theme-color]')) {
            m.dataset.app ??= m.content
            m.content = t.bg
        }
    }
    static restoreThemeColor() {
        for (const m of document.querySelectorAll('meta[name=theme-color]')) if (m.dataset.app) m.content = m.dataset.app
    }

    applyLayout() {
        const r = this.view?.renderer
        if (!r) return
        this.#root.classList.toggle('scrolled', settings.scroll && !this.fixed)
        this.#root.classList.toggle('mono', !!this.fixed && !settings.colorFixed)
        if (this.fixed) return
        r.setAttribute('gap', `${MARGINS[settings.margin]}%`)
        r.setAttribute('margin', '44px')
        // lines stay a comfortable length whatever the text size
        r.setAttribute('max-inline-size', `${Math.min(760, Math.max(420, SIZES[settings.size] * 34))}px`)
        r.setAttribute('max-column-count', settings.columns === 'one' ? '1' : '2')
        const flow = settings.scroll ? 'scrolled' : 'paginated'
        if (r.getAttribute('flow') !== flow) r.setAttribute('flow', flow)
        r.toggleAttribute('animated', settings.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches)
        r.setStyles(bookCSS())
        if (!faces.has(settings.font)) loadFaces(settings.font)
            .then(() => this.view?.renderer === r && r.setStyles(bookCSS()))
            .catch(e => console.warn('Using a system font instead', e))
    }

    // ---- page events -----------------------------------------------------
    #listen(view) {
        view.addEventListener('load', ({ detail: { doc, index } }) => this.#onPage(doc, index))
        view.addEventListener('relocate', ({ detail }) => this.#onRelocate(detail))
        view.addEventListener('create-overlay', ({ detail: { index } }) => {
            for (const m of this.#marks) if (m.type === 'highlight' && m.index === index && this.#here(m)) this.#draw(m)
        })
        view.addEventListener('draw-annotation', ({ detail: { draw, annotation } }) =>
            draw(Overlayer.highlight, { color: COLORS[annotation.color]?.css ?? COLORS.yellow.css }))
        view.addEventListener('show-annotation', ({ detail: { value } }) => {
            const mark = this.#marks.find(m => m.type === 'highlight' && m.cfi === value)
            if (!mark || this.selected || document.querySelector('dialog[open]')) return
            this.annotationHit = true
            this.openHighlight(mark)
        })
        view.addEventListener('link', e => {
            if (this.#tryFootnote(e)) return
            this.#remember()
        })
        view.addEventListener('external-link', async e => {
            e.preventDefault()
            const href = e.detail.href_
            if (!/^(https?|mailto):/i.test(href)) return
            const ok = await confirmSheet('Leave the book?', href, [{ label: 'Open link', value: true }])
            if (ok) window.open(href, '_blank', 'noopener,noreferrer')
        })
    }

    #onPage(doc, index) {
        if (!this.fixed) markJustified(doc)
        const hold = new Hold({
            overlayer: () => this.view?.renderer.getContents()[0]?.overlayer,
            onstart: () => { hideToast(); this.toggleChrome(false); this.selectionBar.hidden = true },
            onselect: range => { this.selected = { doc, index, range, text: range.toString().trim(), hold }; this.#offerSelection() },
            onfixed: this.fixed ? () => toast(this.mode && !this.noText ? 'To highlight, switch off Original pages in the Aa menu.' : 'This book is made of page images, so it can’t be highlighted.') : null,
        })
        const tapAt = (cx, cy) => {
            const frame = doc.defaultView?.frameElement
            if (!frame) return
            const box = frame.getBoundingClientRect(), k = box.width / (frame.offsetWidth || box.width)
            this.#tap(box.left + cx * k, box.top + cy * k)
        }
        let touched = 0
        hold.ontap = (x, y) => {
            touched = Date.now()
            const hit = !this.selected && this.view?.renderer.getContents()[0]?.overlayer?.hitTest({ x, y })[0]
            const mark = hit && this.#marks.find(m => m.type === 'highlight' && m.cfi === hit)
            if (mark) this.openHighlight(mark)
            else tapAt(x, y)
        }
        hold.attach(doc)
        doc.addEventListener('keydown', e => this.onkey(e))
        doc.addEventListener('pointerdown', () => {
            this.#hadSelection = !!doc.getSelection()?.toString()
        })
        doc.addEventListener('click', e => {
            if (e.target.closest?.('a[href]')) return
            // already handled as a touch
            if (Date.now() - touched < 700) { this.annotationHit = false; return }
            this.annotationHit = false
            // highlights report their own taps right after this handler
            setTimeout(() => {
                if (this.annotationHit) return
                if (this.#hadSelection || doc.getSelection()?.toString()) return
                tapAt(e.clientX, e.clientY)
            })
        })
        let timer
        doc.addEventListener('selectionchange', () => {
            clearTimeout(timer)
            timer = setTimeout(() => this.#onSelection(doc, index), 300)
        })
        doc.addEventListener('contextmenu', e => {
            // long-press on images would open a system preview over the page
            if (e.target.localName === 'img') e.preventDefault()
        })
        if (this.fixed) this.#swipe(doc)
        else this.#pullPastEnd(doc)
    }

    #swipe(target) {
        let start
        target.addEventListener('touchstart', e => {
            start = e.touches.length === 1 && visualViewport.scale <= 1.01
                ? { x: e.touches[0].screenX, y: e.touches[0].screenY } : null
        }, { passive: true })
        target.addEventListener('touchend', e => {
            if (!start) return
            const dx = e.changedTouches[0].screenX - start.x, dy = e.changedTouches[0].screenY - start.y
            start = null
            if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5) dx < 0 ? this.view.goRight() : this.view.goLeft()
        }, { passive: true })
    }
    // In scrolling mode, pulling past the end of a chapter opens the next one.
    #pullPastEnd(doc) {
        let y, atEnd, atStart
        doc.addEventListener('touchstart', e => {
            const r = this.view?.renderer
            if (!r?.scrolled) return y = null
            y = e.touches[0].screenY
            atEnd = r.viewSize - r.end <= 2
            atStart = r.start <= 0
        }, { passive: true })
        doc.addEventListener('touchend', e => {
            if (y == null) return
            const dy = e.changedTouches[0].screenY - y
            if (atEnd && dy < -60) this.view.next()
            else if (atStart && dy > 60) this.view.prev()
        }, { passive: true })
    }

    #tap(x, y = innerHeight / 2) {
        if (!this.view) return
        hideToast()
        if (!this.selectionBar.hidden) return this.#endSelection()
        const peeking = this.peek
        if (this.chrome && !peeking) return this.toggleChrome(false)
        // zoomed in, or near the top edge: always bring up the controls
        if (visualViewport.scale > 1.01 || y < Math.max(70, innerHeight * 0.12)) return this.toggleChrome(true)
        if (peeking) this.toggleChrome(false)
        const at = x / innerWidth
        if (settings.scroll && !this.fixed) return this.toggleChrome(true)
        if (at < 0.3) this.view.goLeft()
        else if (at > 0.7) this.view.goRight()
        else this.toggleChrome(true)
    }

    onkey = e => {
        if (!this.view || document.querySelector('dialog[open]') || e.metaKey || e.ctrlKey || e.altKey) return
        if (e.target.matches?.('input, textarea')) return
        const act = {
            ArrowLeft: () => this.view.goLeft(), ArrowRight: () => this.view.goRight(),
            PageUp: () => this.view.prev(), PageDown: () => this.view.next(),
            ' ': () => e.shiftKey ? this.view.prev() : this.view.next(),
            Escape: () => this.toggleChrome(), b: () => this.toggleBookmark(),
            f: () => !this.searchButton.hidden && this.openSearch(),
        }[e.key]
        if (!act || e.key === ' ' && e.target.closest?.('button')) return
        e.preventDefault()
        act()
    }

    // ---- position --------------------------------------------------------
    #onRelocate(detail) {
        const previous = this.location
        this.location = detail
        this.#countTime(previous)
        this.#updateLabels()
        if (this.selected?.hold && previous?.cfi !== detail.cfi) this.#endSelection()
        const { cfi, fraction } = detail
        const atEnd = this.fixed ? fraction >= 0.999 : this.view.renderer.atEnd || fraction >= 0.999
        const progress = atEnd ? 1 : fraction ?? 0
        const wasFinished = this.meta.finished
        Object.assign(this.meta, { cfi, progress, finished: wasFinished || atEnd })
        this.saving = db.patch('books', this.meta.id, b => b && {
            ...b, cfi, cfiMode: this.mode, progress, finished: b.finished || atEnd, chapter: detail.tocItem?.label?.trim() ?? '',
            locTotal: detail.location?.total ?? 0, openedAt: Date.now(),
        }).catch(e => { console.error(e); toast('Your place couldn’t be saved. Storage may be full.') })
        if (this.#turnsSinceSearch != null && ++this.#turnsSinceSearch > 2) {
            this.#turnsSinceSearch = null
            this.view.clearSearch()
        }
        if (atEnd && !wasFinished) toast('You finished this book.')
    }

    #countTime(previous = this.location) {
        const now = Date.now()
        const last = this.#lastTurn
        this.#lastTurn = document.hidden ? null : now
        if (!last || !this.meta) return
        const secs = (now - last) / 1000
        if (secs < 1) return
        // a page left open for ages means the reader walked away
        const counted = Math.min(secs, 180)
        const key = `day:${dayKey()}`
        db.patch('kv', key, row => ({ key, value: (row?.value ?? 0) + counted }))
        db.patch('books', this.meta.id, b => b && { ...b, readSecs: (b.readSecs ?? 0) + counted })
        const total = previous?.location?.total
        const locs = total && this.location ? (this.location.fraction - previous.fraction) * total : 0
        if (secs > 4 && secs < 180 && locs > 1.5 && locs < 120) {
            const pace = Math.max(0.8, Math.min(24, secs / locs))
            saveSettings({ secsPerLoc: settings.secsPerLoc * 0.92 + pace * 0.08 })
        }
    }
    onvisibility() {
        if (document.hidden) { this.#countTime(); this.#lastTurn = null }
        else if (this.view) { this.#lastTurn = Date.now(); this.#keepAwake() }
    }
    async #keepAwake() {
        try { this.wakeLock = await navigator.wakeLock?.request('screen') } catch { /* low power mode */ }
    }

    #updateLabels() {
        const l = this.location
        if (!l) return
        const chapter = l.tocItem?.label?.trim() ?? ''
        this.head.textContent = chapter || this.meta.title
        const locs = secs => secs * 1600 / 150 * settings.secsPerLoc
        const page = `Page ${l.section?.current + 1} of ${l.section?.total}`
        const place = this.fixed ? page
            : l.pageItem?.label ? `Page ${l.pageItem.label}`
            : `Location ${l.location.current + 1} of ${Math.max(l.location.total, l.location.current + 1)}`
        const text = this.fixed ? (settings.footer === 'none' ? '' : page) : {
            location: place,
            chapter: `${duration(locs(l.time.section))} left in chapter`,
            book: `${duration(locs(l.time.total))} left in book`,
            none: '',
        }[settings.footer]
        this.footLeft.textContent = text
        this.footRight.textContent = settings.footer === 'none' ? '' : percent(l.fraction)
        this.scrub.value = Math.round((l.fraction ?? 0) * 1000)
        this.scrub.style.setProperty('--at', percent(l.fraction))
        this.scrubLabel.textContent = `${place}, ${percent(l.fraction)}`
        const marked = !!this.#bookmarkHere()
        this.corner.setAttribute('aria-pressed', marked)
        this.corner.setAttribute('aria-label', marked ? 'Remove bookmark' : 'Bookmark this page')
        if (this.chrome) this.#showBackTo()
    }
    #cycleFooter() {
        const modes = this.fixed ? ['location', 'none'] : ['location', 'chapter', 'book', 'none']
        saveSettings({ footer: modes[(modes.indexOf(settings.footer) + 1) % modes.length] })
        this.#updateLabels()
    }

    #remember() {
        const l = this.location
        if (l?.cfi && this.#jumps.at(-1)?.cfi !== l.cfi) this.#jumps.push({ cfi: l.cfi, fraction: l.fraction })
        if (this.#jumps.length > 20) this.#jumps.shift()
    }
    #showBackTo() {
        const j = this.#jumps.at(-1)
        this.backTo.hidden = !j
        if (j) this.backTo.textContent = `Back to ${percent(j.fraction)}`
    }
    async #goBack() {
        const j = this.#jumps.pop()
        if (j) await this.view.goTo(j.cfi)
        this.#showBackTo()
    }
    async jump(target) {
        this.#remember()
        this.toggleChrome(false)
        await this.view.goTo(target)
    }

    // Marks made in the other view of a PDF are found by how far in they are.
    #here(mark) { return !this.mode || (mark.mode ?? 'pages') === this.mode }
    jumpTo(mark) { return this.jump(this.#here(mark) ? mark.cfi : { fraction: mark.fraction }) }
    async switchView(view) {
        const { id } = this.meta, { fraction } = this.location
        await this.saving
        await db.patch('books', id, b => b && { ...b, view })
        await this.open(id, { fraction: Math.max(0, fraction - 0.001) })
    }

    // ---- bookmarks -------------------------------------------------------
    #bookmarkHere() {
        const here = this.location?.cfi
        if (!here) return
        return this.#marks.find(m => {
            if (m.type !== 'bookmark' || !this.#here(m)) return false
            if (this.fixed) return m.index === this.location.section.current
            try {
                return CFI.compare(m.cfi, CFI.collapse(here)) >= 0 && CFI.compare(m.cfi, CFI.collapse(here, true)) < 0
            } catch { return false }
        })
    }
    async toggleBookmark() {
        const l = this.location
        if (!l?.cfi) return
        const existing = this.#bookmarkHere()
        if (existing) await this.#deleteMark(existing)
        else await this.#addMark({
            type: 'bookmark', cfi: CFI.collapse(l.cfi), index: l.section.current,
            text: this.fixed ? '' : (l.range?.toString() ?? '').replace(/\s+/g, ' ').trim().slice(0, 140),
        })
        this.#updateLabels()
    }
    async #addMark(mark) {
        const l = this.location
        const full = {
            id: newId(), bookId: this.meta.id, bookTitle: this.meta.title, author: this.meta.author,
            chapter: l.tocItem?.label?.trim() ?? '', fraction: l.fraction ?? 0, created: Date.now(), note: '', mode: this.mode, textVersion: this.book.textVersion, ...mark,
        }
        this.#marks.push(full)
        try { await db.put('marks', full) }
        catch (e) { this.#marks.pop(); toast('That couldn’t be saved. Storage may be full.'); throw e }
        return full
    }
    async #deleteMark(mark) {
        this.#marks = this.#marks.filter(m => m.id !== mark.id)
        await db.del('marks', mark.id)
    }

    // ---- selection and highlights ----------------------------------------
    #draw(m, remove) { return this.view.addAnnotation({ value: m.cfi, color: m.color }, remove) }

    #onSelection(doc, index) {
        if (!this.view || this.fixed || this.selected?.hold) return
        const sel = doc.getSelection()
        const text = sel?.toString().trim()
        if (!text || !sel.rangeCount) { this.selectionBar.hidden = true; return }
        const range = sel.getRangeAt(0).cloneRange()
        this.selected = { doc, index, range, text }
        this.#offerSelection()
    }
    #offerSelection() {
        const { text } = this.selected
        this.toggleChrome(false)
        this.selectionBar.replaceChildren(
            ...Object.entries(COLORS).map(([key, c]) => h('button', {
                class: 'swatch', style: { '--c': c.css }, 'aria-label': `Highlight in ${c.label.toLowerCase()}`,
                onclick: () => this.highlight(key),
            })),
            h('button', { onclick: () => this.highlight(null, true) }, 'Note'),
            h('button', { onclick: () => this.#copy(text) }, 'Copy'),
            navigator.share && h('button', { onclick: () => this.#share(text) }, 'Share'))
        this.selectionBar.hidden = false
    }
    #endSelection() {
        this.selectionBar.hidden = true
        this.selected?.hold?.clear()
        this.selected?.doc.getSelection()?.removeAllRanges()
        this.selected = null
    }
    async highlight(color, withNote) {
        const s = this.selected
        if (!s) return
        const cfi = this.view.getCFI(s.index, s.range)
        this.#endSelection()
        let mark = this.#marks.find(m => m.type === 'highlight' && m.cfi === cfi)
        if (mark) { if (color) await this.#recolor(mark, color) }
        else {
            mark = await this.#addMark({ type: 'highlight', cfi, index: s.index, color: color ?? 'yellow', text: s.text.slice(0, 5000) })
            await this.#draw(mark)
        }
        if (withNote) await this.editNote(mark)
    }
    async #recolor(mark, color) {
        mark.color = color
        await db.put('marks', mark)
        await this.#draw(mark)
    }
    async editNote(mark) {
        const note = await promptSheet('Note', 'Your note on this passage', mark.note, { multiline: true })
        if (note == null) return
        mark.note = note
        await db.put('marks', mark)
        toast('Note saved')
    }
    openHighlight(mark) {
        const s = sheet('Highlight', [
            h('blockquote', { class: 'quote', style: { '--c': COLORS[mark.color]?.css } }, mark.text),
            mark.note && h('p', { class: 'note-text' }, mark.note),
            h('div', { class: 'swatches' }, Object.entries(COLORS).map(([key, c]) => h('button', {
                class: 'swatch', style: { '--c': c.css }, 'aria-label': c.label, 'aria-pressed': String(key === mark.color),
                onclick: () => { this.#recolor(mark, key); s.close() },
            }))),
            h('div', { class: 'row' },
                h('button', { class: 'button', onclick: () => { s.close(); this.editNote(mark) } }, mark.note ? 'Edit note' : 'Add note'),
                h('button', { class: 'button', onclick: () => this.#copy(mark.text) }, 'Copy'),
                h('button', { class: 'button danger', onclick: async () => { await this.#draw(mark, true); await this.#deleteMark(mark); s.close() } }, 'Delete')),
        ])
    }
    async #copy(text) {
        try { await navigator.clipboard.writeText(text); toast('Copied') }
        catch { toast('Copying isn’t allowed here') }
        this.#endSelection()
    }
    async #share(text) {
        const { title, author } = this.meta
        try { await navigator.share({ text: `“${text}”\n\n${title}${author ? `, ${author}` : ''}` }) } catch { /* closed */ }
        this.#endSelection()
    }

    // ---- footnotes -------------------------------------------------------
    #tryFootnote(e) {
        const { a, href } = e.detail
        const type = a.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ?? ''
        const role = a.getAttribute('role') ?? ''
        const raised = !!a.closest('sup') || !!a.querySelector('sup')
            || ['super', 'top', 'text-top'].includes(getComputedStyle(a).verticalAlign)
        const isRef = /noteref|biblioref|glossref/.test(type + role)
            || raised && !/backlink/.test(type + role)
        const target = isRef && this.book.resolveHref?.(href)
        if (!target?.anchor) return false
        e.preventDefault()
        ;(async () => {
            const doc = await this.book.sections[target.index]?.createDocument?.()
            let el = doc && target.anchor(doc)
            while (el?.matches?.('a, span, sup, sub, em, strong, i, b, small') && el.parentElement) el = el.parentElement
            const blocks = el && el !== doc.body ? [...el.querySelectorAll('p, li')] : []
            const texts = (blocks.length ? blocks : [el]).map(x => x?.textContent?.replace(/\s+/g, ' ').replace(/[↩↑︎]/g, '').trim()).filter(Boolean)
            if (!texts.length || el === doc.body || texts.join('').length > 6000) return this.jump(href)
            const s = sheet('Footnote', [
                h('div', { class: 'footnote' }, texts.map(t => h('p', {}, t))),
                !el.matches('aside') && h('button', { class: 'button', onclick: () => { s.close(); this.jump(href) } }, 'Go to note'),
            ])
        })().catch(err => { console.warn(err); this.jump(href) })
        return true
    }

    // ---- panels ----------------------------------------------------------
    openLook() {
        const look = h('div', { class: 'look' })
        const change = changes => { saveSettings(changes); this.applyTheme(); this.applyLayout(); this.#updateLabels(); render() }
        const choice = (label, key, options) => h('fieldset', {}, h('legend', {}, label),
            h('div', { class: 'segmented' }, options.map(([value, text]) => h('button', {
                'aria-pressed': String(settings[key] === value), onclick: () => change({ [key]: value }),
            }, text))))
        const toggle = (label, key) => h('label', { class: 'switch' }, h('span', {}, label),
            h('input', { type: 'checkbox', role: 'switch', checked: settings[key], onchange: e => change({ [key]: e.target.checked }) }))
        const render = () => {
            const focused = [...look.querySelectorAll('button, input')].indexOf(document.activeElement)
            look.replaceChildren(...[
                h('div', { class: 'themes', role: 'group', 'aria-label': 'Theme' }, Object.entries(THEMES).map(([key, t]) => h('button', {
                    style: { '--bg': t.bg, '--fg': t.fg }, 'aria-pressed': String(settings.theme === key), onclick: () => change({ theme: key }),
                }, t.label))),
                h('label', { class: 'slider' }, h('span', {}, 'Dim the page'), h('input', {
                    type: 'range', min: 0, max: 0.7, step: 0.05, value: settings.dim,
                    oninput: e => { this.dimmer.style.opacity = e.target.value },
                    onchange: e => saveSettings({ dim: +e.target.value }),
                })),
                this.mode && !this.noText && h('label', { class: 'switch' }, h('span', {}, 'Original pages'),
                    h('input', { type: 'checkbox', role: 'switch', checked: this.mode === 'pages', onchange: async e => {
                        const view = e.target.checked ? 'pages' : 'text'
                        panel.close()
                        try { await this.switchView(view) } catch (err) { console.error(err); toast('The view couldn’t be changed') }
                    } })),
                toggle('Show the book’s colours', this.fixed ? 'colorFixed' : 'color'),
                ...this.fixed ? [h('p', { class: 'hint' }, this.mode && !this.noText ? 'Switch off Original pages to change the text and to highlight.' : 'This book has fixed pages, so its text can’t be restyled.')] : [
                    h('div', { class: 'size-row' },
                        h('button', { 'aria-label': 'Smaller text', disabled: settings.size === 0, onclick: () => change({ size: settings.size - 1 }) }, h('span', { class: 'a-small' }, 'A')),
                        h('output', {}, `Size ${settings.size + 1} of ${SIZES.length}`),
                        h('button', { 'aria-label': 'Larger text', disabled: settings.size === SIZES.length - 1, onclick: () => change({ size: settings.size + 1 }) }, h('span', { class: 'a-large' }, 'A'))),
                    h('div', { class: 'fonts', role: 'group', 'aria-label': 'Font' }, Object.entries(FONTS).map(([key, f]) => h('button', {
                        style: { 'font-family': f.css ?? 'inherit' }, 'aria-pressed': String(settings.font === key), onclick: () => change({ font: key }),
                    }, f.label))),
                    choice('Line spacing', 'spacing', [['tight', 'Tight'], ['normal', 'Normal'], ['loose', 'Loose']]),
                    choice('Margins', 'margin', [['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Wide']]),
                    choice('Columns when turned sideways', 'columns', [['one', 'One'], ['auto', 'Two']]),
                    toggle('Justified text', 'justify'),
                    toggle('Slide between pages', 'animate'),
                    toggle('Continuous scrolling', 'scroll'),
                ]].filter(Boolean))
            look.querySelectorAll('button, input')[focused]?.focus({ preventScroll: true })
        }
        let panel = null
        render()
        this.toggleChrome(false)
        panel = sheet('Text and theme', look, { className: 'clear' })
    }

    openContents() {
        this.toggleChrome(false)
        const body = h('div')
        const s = sheet(this.meta.title, [], { className: 'tall' })
        const go = target => { s.close(); this.jump(target) }
        const current = this.location?.tocItem
        const tocList = items => h('ol', { class: 'toc' }, items.map(item => h('li', {},
            item.href ? h('button', { 'aria-current': item === current || current && item.id === current.id ? 'true' : null, onclick: () => go(item.href) }, item.label?.trim() || 'Untitled')
                : h('span', {}, item.label?.trim() ?? ''),
            item.subitems?.length ? tocList(item.subitems) : null)))
        const sorted = type => this.#marks.filter(m => m.type === type).sort((a, b) => {
            if (this.mode) return a.fraction - b.fraction
            try { return CFI.compare(a.cfi, b.cfi) } catch { return a.fraction - b.fraction }
        })
        const markList = (type, empty) => {
            const list = sorted(type)
            if (!list.length) return h('p', { class: 'hint' }, empty)
            return h('ul', { class: 'marks' }, list.map(m => {
                const row = h('li', { style: { '--c': COLORS[m.color]?.css ?? 'var(--fold)' } },
                    h('button', { class: 'mark-go', onclick: () => { s.close(); this.jumpTo(m) } },
                        h('span', { class: 'mark-text' }, m.text || `Page ${m.index + 1}`),
                        m.note && h('span', { class: 'note-text' }, m.note),
                        h('small', {}, [m.chapter, percent(m.fraction)].filter(Boolean).join(', '))),
                    iconButton('close', type === 'bookmark' ? 'Remove bookmark' : 'Delete highlight', async () => {
                        if (type === 'highlight' && this.#here(m)) await this.#draw(m, true)
                        await this.#deleteMark(m)
                        this.#updateLabels()
                        row.remove()
                    }))
                return row
            }))
        }
        const tabs = {
            Contents: () => this.book.toc?.length ? tocList(this.book.toc) : h('p', { class: 'hint' }, 'This book has no table of contents.'),
            Bookmarks: () => markList('bookmark', 'Tap the top-right corner of a page to bookmark it.'),
            Highlights: () => markList('highlight', 'Press and hold on some text, then pick a colour to highlight it.'),
        }
        const bar = h('div', { class: 'segmented' })
        const show = name => {
            bar.replaceChildren(...Object.keys(tabs).map(t => h('button', { 'aria-pressed': String(t === name), onclick: () => show(t) }, t)))
            body.replaceChildren(tabs[name]())
            $('[aria-current]', body)?.scrollIntoView({ block: 'center' })
        }
        s.body.append(bar, body)
        show('Contents')
    }

    openSearch() {
        this.toggleChrome(false)
        const results = h('div', { class: 'results' })
        const status = h('p', { class: 'hint', role: 'status' }, 'Finds words and phrases anywhere in this book.')
        const input = h('input', { type: 'search', 'aria-label': 'Search in this book', placeholder: 'Word or phrase', enterkeyhint: 'search', autocomplete: 'off', value: this.lastQuery ?? '' })
        const run = async e => {
            e?.preventDefault()
            const query = input.value.trim()
            if (!query) return
            input.blur()
            this.lastQuery = query
            const token = ++this.#searchRun
            results.replaceChildren()
            status.textContent = 'Searching…'
            let count = 0
            try {
                for await (const r of this.view.search({ query, drawOptions: { color: '#D79E00', width: 2 } })) {
                    if (token !== this.#searchRun) return
                    if (r === 'done') break
                    if (r.progress != null) { status.textContent = `Searching… ${percent(r.progress)}`; await new Promise(f => setTimeout(f)) }
                    if (!r.subitems) continue
                    results.append(h('section', {}, h('h3', {}, r.label || 'Untitled section'), r.subitems.map(({ cfi, excerpt }) =>
                        h('button', { class: 'result', onclick: () => { s.close(); this.#turnsSinceSearch = 0; this.jump(cfi) } },
                            excerpt.pre, h('mark', {}, excerpt.match), excerpt.post))))
                    if ((count += r.subitems.length) >= 500) break
                }
                status.textContent = count >= 500 ? 'Showing the first 500 matches.' : count ? `${count} ${count === 1 ? 'match' : 'matches'}` : `Nothing found for “${query}”.`
            } catch (err) { console.error(err); status.textContent = 'The search stopped because part of this book couldn’t be read.' }
        }
        const s = sheet('Search', [h('form', { onsubmit: run }, input), status, results], {
            className: 'tall', onclose: () => { this.#searchRun++; if (this.#turnsSinceSearch == null) this.view?.clearSearch() },
        })
        input.focus()
    }

    // ---- read aloud ------------------------------------------------------
    startSpeaking() {
        if (!('speechSynthesis' in window)) return toast('This browser can’t read aloud.')
        this.toggleChrome(false)
        this.speaker ??= new Speaker(this.view, {
            rate: () => settings.speechRate,
            onstate: () => this.#speechBar(),
            onfail: text => toast(text),
        })
        this.speaker.start(this.location?.range)
    }
    #speechBar() {
        const sp = this.speaker
        if (!sp) return
        this.speechBar.hidden = !sp.active
        this.#root.classList.toggle('speaking', sp.active)
        if (!sp.active) return
        const rates = [0.75, 1, 1.25, 1.5, 2]
        this.speechBar.replaceChildren(
            iconButton('prev', 'Previous sentence', () => sp.skip(-1)),
            iconButton(sp.playing ? 'pause' : 'play', sp.playing ? 'Pause' : 'Play', () => sp.playing ? sp.pause() : sp.play()),
            iconButton('next', 'Next sentence', () => sp.skip(1)),
            h('button', { 'aria-label': `Speed ${settings.speechRate}`, onclick: () => {
                saveSettings({ speechRate: rates[(rates.indexOf(settings.speechRate) + 1) % rates.length] })
                if (sp.playing) sp.play()
                this.#speechBar()
            } }, `${settings.speechRate}×`),
            iconButton('close', 'Stop reading aloud', () => sp.stop()))
    }

    // PDFs and comics have no text layer the search and speech tools can use.
    configureFor() {
        const noText = this.fixed || !this.book.sections.some(s => s.createDocument)
        this.searchButton.hidden = noText
        this.speakButton.hidden = noText
    }
}
export const reader = new Reader()
export const restoreThemeColor = Reader.restoreThemeColor
