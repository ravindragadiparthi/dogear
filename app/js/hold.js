// Press and hold a word, drag to extend, lift to choose: done here rather than
// with the system's text selection, which is unreliable inside book frames on iOS.
import { Overlayer } from '../vendor/foliate/overlayer.js'

const KEY = 'dogear-selection'
const HOLD_MS = 420, SLOP = 10, GRAB = 36
const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, pre, td, th, figcaption, div, section, body'

// The character nearest a point, worked out from the text's own geometry.
const caretAt = (doc, x, y, strict) => {
    const el = doc.elementFromPoint(x, y)
    if (!el) return null
    const walker = doc.createTreeWalker(el.closest(BLOCK) ?? doc.body, NodeFilter.SHOW_TEXT)
    const range = doc.createRange()
    let best = null
    const gap = r => {
        const dx = Math.max(r.left - x, 0, x - r.right), dy = Math.max(r.top - y, 0, y - r.bottom)
        return dx + dy * 4
    }
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.nodeValue.trim()) continue
        range.selectNodeContents(n)
        for (const r of range.getClientRects()) {
            const d = gap(r)
            if (r.width && (!best || d < best.d)) best = { n, d }
        }
    }
    if (!best || strict && best.d > 24) return null
    let at = 0, near = Infinity
    for (let i = 0; i < best.n.nodeValue.length; i++) {
        range.setStart(best.n, i)
        range.setEnd(best.n, i + 1)
        const r = range.getBoundingClientRect()
        const d = r.width ? gap(r) : Infinity
        if (d < near) { near = d; at = i; if (!d) break }
    }
    return { node: best.n, offset: at }
}

const wordAt = (doc, caret) => {
    const text = caret.node.nodeValue
    const range = doc.createRange()
    let from = caret.offset, to = caret.offset + 1
    for (const s of new Intl.Segmenter(doc.documentElement.lang || undefined, { granularity: 'word' }).segment(text)) {
        if (caret.offset < s.index + s.segment.length) { from = s.index; to = s.index + s.segment.length; break }
    }
    range.setStart(caret.node, from)
    range.setEnd(caret.node, to)
    return range
}
const span = (a, b) => {
    const r = a.cloneRange()
    if (b.compareBoundaryPoints(Range.START_TO_START, r) < 0) r.setStart(b.startContainer, b.startOffset)
    if (b.compareBoundaryPoints(Range.END_TO_END, r) > 0) r.setEnd(b.endContainer, b.endOffset)
    return r
}
const edge = (range, end) => {
    const r = range.cloneRange()
    const rects = [...r.getClientRects()].filter(x => x.width)
    return rects.length ? end ? rects.at(-1) : rects[0] : null
}
const draw = rects => {
    const g = Overlayer.highlight(rects, { color: '#F2B705' })
    const shown = [...rects].filter(r => r.width)
    const outer = document.createElementNS(g.namespaceURI, 'g')
    outer.append(g)
    for (const [r, end] of shown.length ? [[shown[0], false], [shown.at(-1), true]] : []) {
        const dot = document.createElementNS(g.namespaceURI, 'circle')
        dot.setAttribute('cx', end ? r.right : r.left)
        dot.setAttribute('cy', end ? r.bottom + 4 : r.top - 4)
        dot.setAttribute('r', 6)
        dot.setAttribute('fill', '#D79E00')
        outer.append(dot)
    }
    return outer
}

export class Hold {
    constructor({ overlayer, onselect, onstart, onfixed, ontap }) { Object.assign(this, { overlayer, onselect, onstart, onfixed, ontap }) }

    clear() {
        this.range = null
        try { this.overlayer()?.remove(KEY) } catch { /* page already gone */ }
    }
    #show(range) {
        this.range = range
        this.overlayer()?.add(KEY, range, draw)
    }

    attach(doc) {
        let start, timer, active = false, anchor, frame, press
        const block = e => { if (e.cancelable) e.preventDefault(); e.stopPropagation() }
        const point = e => e.changedTouches[0] ?? e.touches[0]
        const begin = fixed => {
            active = true
            this.onstart?.()
            anchor = fixed
        }
        doc.addEventListener('touchstart', e => {
            clearTimeout(timer)
            const p = point(e)
            press = e.touches.length === 1 && !active ? { x: p.clientX, y: p.clientY, t: Date.now(), target: e.target } : null
            if (active || e.touches.length !== 1 || visualViewport.scale > 1.01) { start = null; return }
            const t = point(e)
            start = { x: t.clientX, y: t.clientY }
            // dragging either end of an existing selection adjusts it
            if (this.range && this.range.startContainer.ownerDocument === doc) {
                const a = edge(this.range, false), b = edge(this.range, true)
                const da = a ? Math.hypot(a.left - start.x, a.top - start.y) : Infinity
                const db = b ? Math.hypot(b.right - start.x, b.bottom - start.y) : Infinity
                if (Math.min(da, db) < GRAB) {
                    const r = this.range.cloneRange()
                    r.collapse(db > da ? false : true)
                    begin(r)
                    block(e)
                    return
                }
            }
            timer = setTimeout(() => {
                if (!start) return
                if (this.onfixed) { active = true; anchor = null; return this.onfixed() }
                const caret = caretAt(doc, start.x, start.y, true)
                if (!caret) return
                begin(wordAt(doc, caret))
                this.#show(anchor)
            }, HOLD_MS)
        }, { capture: true, passive: false })

        doc.addEventListener('touchmove', e => {
            const moved = point(e)
            if (press && Math.hypot(moved.clientX - press.x, moved.clientY - press.y) > SLOP) press = null
            if (active) {
                block(e)
                if (!anchor) return
                const t = point(e)
                cancelAnimationFrame(frame)
                frame = requestAnimationFrame(() => {
                    if (!active || !anchor) return
                    const caret = caretAt(doc, t.clientX, t.clientY)
                    if (caret) this.#show(span(anchor, wordAt(doc, caret)))
                })
                return
            }
            if (!start) return
            const t = point(e)
            if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > SLOP) { clearTimeout(timer); start = null }
            // a finger is never perfectly still: don't let the page creep
            else e.stopPropagation()
        }, { capture: true, passive: false })

        const finish = e => {
            clearTimeout(timer)
            start = null
            if (!active) {
                // Taps are read from the touch itself: iOS doesn't send clicks
                // for plain page content. Links keep their normal click.
                const tap = press
                press = null
                if (e.type !== 'touchend' || !tap || Date.now() - tap.t > HOLD_MS || tap.target.closest?.('a[href]')) return
                if (e.cancelable) e.preventDefault()
                this.ontap?.(tap.x, tap.y)
                return
            }
            block(e)
            active = false
            if (anchor && this.range?.toString().trim()) this.onselect(this.range.cloneRange())
            else if (anchor) this.clear()
            anchor = null
        }
        doc.addEventListener('touchend', finish, { capture: true, passive: false })
        doc.addEventListener('touchcancel', finish, { capture: true, passive: false })
    }
}
