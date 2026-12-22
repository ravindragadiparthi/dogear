// Reads the book aloud sentence by sentence with the device's own voices,
// which work offline on iPhone and iPad.
import { Overlayer } from '../vendor/foliate/overlayer.js'

const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, pre, td, th, figcaption, div, section'
const KEY = 'dogear-speech'

function* sentences(doc, lang) {
    const segmenter = new Intl.Segmenter(lang || undefined, { granularity: 'sentence' })
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
        acceptNode: n => !n.nodeValue.trim() || n.parentElement.closest('script, style, rt, aside, [hidden]')
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    })
    let block, nodes = []
    const flush = function* () {
        const text = nodes.map(n => n.nodeValue).join('')
        const locate = offset => {
            for (const n of nodes) {
                if (offset <= n.nodeValue.length) return [n, offset]
                offset -= n.nodeValue.length
            }
            return [nodes.at(-1), nodes.at(-1).nodeValue.length]
        }
        for (const { segment, index } of segmenter.segment(text)) {
            const words = segment.trim()
            if (!/[\p{L}\p{N}]/u.test(words)) continue
            const from = index + segment.indexOf(words)
            const range = doc.createRange()
            range.setStart(...locate(from))
            range.setEnd(...locate(from + words.length))
            yield { text: words.replace(/\s+/g, ' '), range }
        }
    }
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const b = n.parentElement.closest(BLOCKS) ?? doc.body
        if (b !== block && nodes.length) { yield* flush(); nodes = [] }
        block = b
        nodes.push(n)
    }
    if (nodes.length) yield* flush()
}

export class Speaker {
    active = false
    playing = false
    #list = []
    #at = 0
    #run = 0
    constructor(view, { rate, onstate, onfail }) { Object.assign(this, { view, rate, onstate, onfail }) }

    #content() { return this.view.renderer.getContents()[0] }
    #load() {
        const { doc } = this.#content()
        this.doc = doc
        this.lang = doc.documentElement.lang || this.view.language?.canonical || navigator.language
        this.#list = [...sentences(doc, this.lang)]
    }
    start(visible) {
        this.#load()
        this.#at = 0
        if (visible?.startContainer?.ownerDocument === this.doc) {
            const i = this.#list.findIndex(s => s.range.compareBoundaryPoints(Range.START_TO_START, visible) >= 0)
            if (i > 0) this.#at = i
        }
        this.active = true
        this.play()
    }
    async play() {
        const run = ++this.#run
        speechSynthesis.cancel()
        this.playing = true
        this.onstate()
        // the reader may have turned to another chapter while paused
        if (this.doc !== this.#content()?.doc) { this.#load(); this.#at = 0 }
        let failures = 0
        while (run === this.#run) {
            const s = this.#list[this.#at]
            if (!s) {
                if (!await this.#nextSection(run)) return
                continue
            }
            this.#show(s.range)
            const ok = await this.#say(s.text)
            if (run !== this.#run) return
            if (!ok && ++failures > 2) { this.onfail('The device voice stopped responding. Try again.'); return this.stop() }
            if (ok) failures = 0
            this.#at++
        }
    }
    #say(text) {
        return new Promise(resolve => {
            const u = this.utterance = new SpeechSynthesisUtterance(text)
            u.lang = this.lang
            u.rate = this.rate()
            u.onend = () => resolve(true)
            u.onerror = () => resolve(false)
            speechSynthesis.speak(u)
        })
    }
    async #nextSection(run) {
        const before = this.#content()?.index
        this.#clear()
        await this.view.renderer.nextSection().catch(() => {})
        if (run !== this.#run) return false
        if (this.#content()?.index === before) { this.stop(); return false }
        this.#load()
        this.#at = 0
        return true
    }
    #show(range) {
        const c = this.#content()
        c?.overlayer?.add(KEY, range, Overlayer.highlight, { color: '#F2B705' })
        this.view.renderer.scrollToAnchor(range)
    }
    #clear() { try { this.#content()?.overlayer?.remove(KEY) } catch { /* page already gone */ } }
    pause() {
        this.#run++
        speechSynthesis.cancel()
        this.playing = false
        this.onstate()
    }
    skip(n) {
        this.#at = Math.max(0, this.#at + n)
        if (this.playing) this.play()
        else if (this.#list[this.#at]) this.#show(this.#list[this.#at].range)
    }
    stop() {
        this.#run++
        speechSynthesis.cancel()
        this.active = this.playing = false
        this.#clear()
        this.onstate()
    }
}
