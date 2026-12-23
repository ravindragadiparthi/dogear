// Text view for PDFs: reads the text out of the page layout and rebuilds
// paragraphs, headings and pictures, so a PDF reads like any other book.
// Everything happens on the device.
import '../vendor/foliate/pdf.js'
import { makeHtmlBook, escapeHTML } from './htmlbook.js'

const pdfjs = globalThis.pdfjsLib
const base = new URL('../vendor/foliate/vendor/pdfjs/', import.meta.url).href
export const VERSION = 2
const SECTION_CHARS = 40000
const MAX_PICTURES = 300

const median = xs => { const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1] ?? 0 }
const mostCommon = pairs => {
    const n = new Map()
    for (const [k, w] of pairs) n.set(k, (n.get(k) ?? 0) + w)
    return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]
}
const multiply = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]

// Diagrams and ruled tables are drawn from many small lines and shapes.
// Shapes that sit close together make one figure.
const figuresFrom = shapes => {
    // prose rarely runs between shapes side by side, so reach further across than down
    const across = 40, down = 14, groups = []
    for (const s of shapes) {
        const g = { ...s, n: 1 }
        for (let i = groups.length - 1; i >= 0; i--) {
            const o = groups[i]
            if (o.x0 - across > g.x1 || o.x1 + across < g.x0 || o.y0 - down > g.y1 || o.y1 + down < g.y0) continue
            Object.assign(g, { x0: Math.min(o.x0, g.x0), x1: Math.max(o.x1, g.x1), y0: Math.min(o.y0, g.y0), y1: Math.max(o.y1, g.y1), n: o.n + g.n })
            groups.splice(i, 1)
            i = groups.length // the group grew, so look again
        }
        groups.push(g)
    }
    return groups.filter(g => g.n >= 6 && g.x1 - g.x0 > 90 && g.y1 - g.y0 > 45)
}

const picturesOn = (ops, view) => {
    const { OPS } = pdfjs, stack = [], found = [], shapes = []
    const pageArea = (view[2] - view[0]) * (view[3] - view[1])
    let m = [1, 0, 0, 1, 0, 0]
    ops.fnArray.forEach((fn, i) => {
        const args = ops.argsArray[i]
        if (fn === OPS.save) stack.push(m)
        else if (fn === OPS.restore) m = stack.pop() ?? m
        else if (fn === OPS.transform) m = multiply(m, args)
        else if (fn === OPS.paintFormXObjectBegin) { stack.push(m); if (args?.[0]) m = multiply(m, args[0]) }
        else if (fn === OPS.paintFormXObjectEnd) m = stack.pop() ?? m
        else if (fn === OPS.constructPath && args[2] && args[0] !== OPS.endPath) {
            const [a, b, c, d] = args[2]
            const pts = [[a, b], [c, b], [a, d], [c, d]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]])
            const xs = pts.map(p => p[0]), ys = pts.map(p => p[1])
            const s = { x0: Math.max(view[0], Math.min(...xs)), x1: Math.min(view[2], Math.max(...xs)), y0: Math.max(view[1], Math.min(...ys)), y1: Math.min(view[3], Math.max(...ys)) }
            // skip page backgrounds and anything off the page
            if (s.x1 >= s.x0 && s.y1 >= s.y0 && (s.x1 - s.x0) * (s.y1 - s.y0) < pageArea * 0.6 && shapes.length < 3000) shapes.push(s)
        }
        else if ([OPS.paintImageXObject, OPS.paintInlineImageXObject].includes(fn)) {
            const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]], ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]]
            const box = { x0: Math.max(view[0], Math.min(...xs)), x1: Math.min(view[2], Math.max(...xs)), y0: Math.max(view[1], Math.min(...ys)), y1: Math.min(view[3], Math.max(...ys)) }
            box.share = Math.max(0, box.x1 - box.x0) * Math.max(0, box.y1 - box.y0) / pageArea
            if (box.share > 0.015) found.push(box)
        }
    })
    return { found, figures: figuresFrom(shapes) }
}

const snapshot = async (page, box) => {
    const [x0, y0, x1, y1] = page.view
    const b = box ?? { x0, y0, x1, y1 }
    const scale = Math.min(3, 1000 / (b.x1 - b.x0))
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil((b.x1 - b.x0) * scale)
    canvas.height = Math.ceil((b.y1 - b.y0) * scale)
    const viewport = page.getViewport({ scale, rotation: 0, offsetX: -(b.x0 - x0) * scale, offsetY: -(y1 - b.y1) * scale })
    await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#fff' }).promise
    const url = canvas.toDataURL('image/jpeg', 0.82)
    canvas.width = canvas.height = 0 // iOS frees canvas memory only when it is resized away
    return url
}

const linesOf = (items, fonts) => {
    const lines = []
    let line
    for (const it of items) {
        if (it.str == null) continue
        const [a, b, , , x, y] = it.transform
        if (Math.abs(b) > Math.abs(a)) continue // sideways text is margin decoration
        const size = Math.round((Math.hypot(a, b) || it.height || 10) * 2) / 2
        const same = line && Math.abs(y - line.y) < Math.max(size, line.size) * 0.45 && x >= line.x1 - size * 2
        if (!it.str.trim()) {
            if (same && line.runs.length && it.str) line.space = true
            continue
        }
        if (!same) {
            line = { y, x0: x, x1: x, size, runs: [], sizes: [] }
            lines.push(line)
        }
        const f = fonts.get(it.fontName) ?? {}
        const gap = line.runs.length && (line.space || x - line.x1 > size * 0.18) && !/\s$/.test(line.runs.at(-1).text)
        const wide = f.m && it.width / it.str.length // code keeps its spacing
        const text = (gap ? ' '.repeat(wide ? Math.max(1, Math.min(60, Math.round((x - line.x1) / wide))) : 1) : '') + (f.m ? it.str : it.str.replace(/\s+/g, ' '))
        if (wide) line.wide = wide
        // the space before inline code belongs to the sentence
        const before = f.m && line.runs.length && !line.runs.at(-1).m && /^\s+/.test(text)
        if (before) line.runs.at(-1).text += ' '
        line.space = false
        line.runs.push({ text: before ? text.trimStart() : text, b: !!f.b, i: !!f.i, ...(f.m && { m: true }) })
        line.sizes.push([size, it.str.length])
        line.x1 = Math.max(line.x1, x + it.width)
        line.size = mostCommon(line.sizes)
    }
    for (const l of lines) { l.mono = l.runs[0].m && l.runs.reduce((a, r) => a + (r.m ? 1 : -1) * r.text.length, 0) > 0; l.text = l.runs.map(r => r.text).join('').trim(); l.bold = l.runs.every(r => r.b || !r.text.trim()) }
    return lines.filter(l => l.text)
}

const furniture = l => l.text.replace(/\d+/g, '#').toLowerCase()
const BULLET = /^([•◦▪‣●○■–]|\(?\d{1,3}[.)]|[a-z][.)])\s*/

// Returns { version, pages, blocks, outline } or null when there is no usable text (a scan).
export const extractPDF = async (data, onprogress = () => {}) => {
    const pdf = await pdfjs.getDocument({ data, cMapUrl: `${base}cmaps/`, standardFontDataUrl: `${base}standard_fonts/`, isEvalSupported: false }).promise
    try {
        // look at a sample first, so a long scan is recognised quickly
        const count = pdf.numPages
        const sample = [...new Set(Array.from({ length: Math.min(12, count) }, (_, i) => 1 + Math.floor(i * count / Math.min(12, count))))]
        let chars = 0
        for (const n of sample) chars += (await (await pdf.getPage(n)).getTextContent()).items.reduce((a, x) => a + (x.str?.trim().length ?? 0), 0)
        if (chars / sample.length < 250) return null

        const fonts = new Map(), pages = []
        let pictures = 0
        for (let n = 1; n <= count; n++) {
            onprogress(n / count)
            const page = await pdf.getPage(n)
            const content = await page.getTextContent()
            const ops = await page.getOperatorList()
            for (const name of Object.keys(content.styles)) if (!fonts.has(name)) {
                let real = ''
                try { real = page.commonObjs.get(name)?.name ?? '' } catch { /* not loaded */ }
                fonts.set(name, { b: /bold|black|heavy|semibd/i.test(real), i: /italic|oblique/i.test(real), m: /mono|courier|consol|menlo|typewriter|code|cmtt/i.test(real) || content.styles[name].fontFamily === 'monospace' })
            }
            const lines = linesOf(content.items, fonts)
            const length = lines.reduce((a, l) => a + l.text.length, 0)
            let images = []
            const { found: boxes, figures } = picturesOn(ops, page.view)
            if (pictures < MAX_PICTURES) {
                if (length < 40 && boxes.length) { images = [{ y: Infinity, src: await snapshot(page) }]; lines.length = 0; pictures++ }
                // a picture behind the whole page is a background, not a figure
                else for (const b of boxes.filter(b => b.share < 0.85)) { images.push({ y: b.y0, src: await snapshot(page, b) }); pictures++ }
            }
            // a figure takes its labels with it; boxes drawn around prose or code stay text
            for (const g of images.length && images[0].y === Infinity ? [] : figures) {
                const inside = l => l.x0 + l.x1 > 2 * (g.x0 - 6) && l.x0 + l.x1 < 2 * (g.x1 + 6) && l.y > g.y0 - 4 && l.y < g.y1 + 4
                const labels = lines.filter(inside), wide = g.x1 - g.x0
                if (pictures >= MAX_PICTURES || labels.filter(l => l.mono || l.x1 - l.x0 > wide * 0.7 && l.text.length > 45).length > labels.length * 0.35) continue
                const box = { x0: Math.max(page.view[0], Math.min(g.x0, ...labels.map(l => l.x0)) - 6), x1: Math.min(page.view[2], Math.max(g.x1, ...labels.map(l => l.x1)) + 6), y0: Math.max(page.view[1], g.y0 - 6), y1: Math.min(page.view[3], g.y1 + 8) }
                // pictures inside the figure are already part of it
                images = images.filter(im => im.y < box.y0 || im.y > box.y1)
                images.push({ y: g.y0, src: await snapshot(page, box), drawn: true })
                pictures++
                for (const l of labels) lines.splice(lines.indexOf(l), 1)
            }
            images.sort((a, b) => b.y - a.y)
            pages.push({ lines, images, top: page.view[3], bottom: page.view[1] })
            page.cleanup()
        }

        // running heads and page numbers repeat in the margins
        const seen = new Map()
        const inMargin = (l, p) => { const at = (l.y - p.bottom) / (p.top - p.bottom); return at > 0.9 || at < 0.1 }
        for (const p of pages) for (const l of new Set(p.lines.filter(l => inMargin(l, p)).map(furniture))) seen.set(l, (seen.get(l) ?? 0) + 1)
        for (const p of pages) p.lines = p.lines.filter(l => !inMargin(l, p) || !(/^[\divxlc\s|–-]{1,9}$/i.test(l.text) || seen.get(furniture(l)) > Math.max(2, count * 0.2)))

        const bodySize = mostCommon(pages.flatMap(p => p.lines.map(l => [l.size, l.text.length]))) ?? 10
        // words the book hyphenates mid-line keep their hyphen when a line ends on it
        const hyphenated = new Set(pages.flatMap(p => p.lines.flatMap(l => l.text.toLowerCase().match(/\p{L}+-\p{L}+/gu) ?? [])))
        const blocks = []
        let last = null // the line before, across pages
        pages.forEach((p, index) => {
            const left = median(p.lines.map(l => l.x0)), right = Math.max(...p.lines.map(l => l.x1), 0)
            const gaps = p.lines.slice(1).map((l, i) => p.lines[i].y - l.y).filter(g => g > 0 && g < bodySize * 3)
            const leading = median(gaps.filter(g => g < bodySize * 2)) || bodySize * 1.2
            const images = [...p.images]
            let newPage = true
            const numbered = p.lines.filter(l => /\s\d{1,4}$/.test(l.text)).length
            const contents = numbered >= 5 && numbered > p.lines.length * 0.35
            const picture = im => { blocks.push({ page: index, img: im.src, drawn: im.drawn }); last = null; newPage = false }
            for (const l of p.lines) {
                while (images.length && images[0].y > l.y) picture(images.shift())
                if (l.mono) {
                    const row = { x: l.x0, wide: l.wide, text: l.runs.map(r => r.text).join('').trimEnd() }
                    // a blank line in the listing
                    const skipped = last?.mono && !newPage ? Math.min(2, Math.max(0, Math.round((last.y - l.y) / leading) - 1)) : 0
                    if (last?.mono && blocks.at(-1)?.code) blocks.at(-1).code.push(...Array(skipped).fill({ x: Infinity, text: '' }), row)
                    else blocks.push({ page: index, code: [row] })
                    last = { ...l, left, right }
                    newPage = false
                    continue
                }
                const heading = !contents && l.text.length < 140 && (l.size >= bodySize * 1.15 || l.bold && !/[,;]$/.test(l.text))
                    ? l.size >= bodySize * 1.45 ? 1 : l.size >= bodySize * 1.15 ? 2 : 3 : 0
                const block = blocks.at(-1)
                let join = false
                if (last && block?.runs && block.heading === heading) {
                    const short = last.x1 < last.right - (last.right - last.left) * 0.12
                    const ended = /[.!?:…]["'”’)\]]?$/.test(last.text)
                    const indented = l.x0 > left + bodySize * 0.8 && last.x0 <= last.left + bodySize * 0.4
                    if (contents && (/\s\d{1,4}$/.test(last.text) || /^\d+(\.\d+)*\s/.test(l.text))) join = false
                    else if (heading) join = !newPage && last.y - l.y < l.size * 1.7 && last.y > l.y && last.size === l.size
                    else if (BULLET.test(l.text) && !/^\d+[.)]\s*$/.test(last.text) && (short || ended)) join = false
                    else if (newPage || l.y > last.y) join = !(ended && short) && !indented && (!ended || /^\p{Ll}/u.test(l.text) || !short && !indented)
                    else join = last.y - l.y < leading * 1.3 && !indented && !(short && ended)
                }
                if (join) {
                    const prev = block.runs.at(-1)
                    const mark = newPage ? { page: index } : null
                    const word = /\p{L}[-\u00ad]$/u.test(prev.text) && /^\p{Ll}/u.test(l.text)
                        && `${prev.text.match(/\p{L}+(?=.$)/u)[0]}-${l.text.match(/^\p{L}+/u)[0]}`.toLowerCase()
                    if (word) { if (!hyphenated.has(word) && !/-(based|driven|oriented|aware|specific)$/.test(word)) prev.text = prev.text.slice(0, -1) }
                    else prev.text += ' '
                    if (mark) block.runs.push({ text: '', page: index })
                    block.runs.push(...l.runs)
                } else blocks.push({ page: index, start: newPage, heading, runs: l.runs.map(r => ({ ...r })) })
                last = { ...l, left, right }
                newPage = false
            }
            images.forEach(picture)
        })
        for (const b of blocks) if (b.code) {
            const left = Math.min(...b.code.map(r => r.x))
            b.runs = [{ text: b.code.map(r => r.text && ' '.repeat(Math.max(0, Math.round((r.x - left) / r.wide))) + r.text).join('\n') }]
            b.code = true
        }

        const outline = []
        const visit = async (items, depth) => {
            for (const it of items ?? []) {
                try {
                    const dest = typeof it.dest === 'string' ? await pdf.getDestination(it.dest) : it.dest
                    if (dest) outline.push({ label: it.title.trim(), page: typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]), depth })
                } catch { /* a broken entry shouldn't lose the rest */ }
                await visit(it.items, depth + 1)
            }
        }
        await visit(await pdf.getOutline(), 0)
        let lang = ''
        try { lang = Intl.getCanonicalLocales((await pdf.getMetadata()).info?.Language ?? '')[0] ?? '' } catch { /* none given */ }
        return { version: VERSION, pages: count, blocks, outline, lang }
    } finally { await pdf.destroy() }
}

const norm = s => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const textOf = b => (b.runs ?? []).map(r => r.text).join('').replace(/\s+/g, ' ').trim()

export const bookFromText = ({ blocks, outline, pages, lang }, { title, author }) => {
    // tie each contents entry to its heading, or failing that to its page
    const entries = outline.map(o => {
        const want = norm(o.label)
        let at = blocks.findIndex(b => b.page >= o.page && b.page <= o.page + 1 && b.heading && want && (norm(textOf(b)) === want || norm(textOf(b)).includes(want)))
        if (at < 0) at = blocks.findIndex(b => b.page >= o.page)
        return { ...o, at }
    }).filter(e => e.at >= 0)
    if (!entries.length) blocks.forEach((b, at) => { if (b.heading && b.heading < 3 && textOf(b).length > 1) entries.push({ label: textOf(b), depth: 0, at }) })
    const starts = new Set(entries.filter(e => e.depth === 0).map(e => e.at))

    const chunks = [], where = [], pageAt = new Map()
    let html = '', size = 0
    const push = () => { if (html) chunks.push({ body: html, size: Math.max(size, 200) }); html = ''; size = 0 }
    const pageMark = n => { if (pageAt.has(n)) return ''; pageAt.set(n, `s${chunks.length}#p${n}`); return `<span id="p${n}"></span>` }
    const inline = runs => {
        let out = '', text = '', b = false, i = false, m = false
        const flush = () => { if (text) { const t = escapeHTML(text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|\p{Surrogate}/gu, '')); out += `${b ? '<b>' : ''}${i ? '<i>' : ''}${m ? '<code>' : ''}${t}${m ? '</code>' : ''}${i ? '</i>' : ''}${b ? '</b>' : ''}` } text = '' }
        for (const r of runs) {
            if (r.page != null) { flush(); out += pageMark(r.page); continue }
            if ((!!r.b !== b || !!r.i !== i || !!r.m !== m) && r.text.trim()) { flush(); b = !!r.b; i = !!r.i; m = !!r.m }
            text += r.text
        }
        flush()
        return out
    }
    blocks.forEach((b, at) => {
        if (size && (starts.has(at) || size > SECTION_CHARS)) push()
        where[at] = `s${chunks.length}#b${at}`
        const mark = pageMark(b.page)
        if (b.img) html += `<p class="picture" id="b${at}">${mark}<img alt=""${b.drawn ? ' class="drawn"' : ''} src="${b.img}"/></p>\n`
        else {
            const tag = b.code ? 'pre' : b.heading ? `h${b.heading}` : 'p'
            html += `<${tag} id="b${at}">${mark}${inline(b.heading ? b.runs.map(r => ({ ...r, b: false })) : b.runs)}</${tag}>\n`
        }
        size += b.img ? 200 : textOf(b).length
    })
    push()

    const toc = [], stack = []
    for (const e of entries) {
        const item = { label: e.label, href: where[e.at] }
        stack.length = Math.min(stack.length, e.depth)
        const parent = stack.at(-1)
        if (parent) (parent.subitems ??= []).push(item)
        else toc.push(item)
        stack.push(item)
    }
    return makeHtmlBook({
        chunks, toc, title, author, lang: lang || 'en',
        pageList: Array.from({ length: pages }, (_, n) => pageAt.has(n) && { label: String(n + 1), href: pageAt.get(n) }).filter(Boolean),
        css: 'p { margin: 0 0 .7em } pre { margin: 1em 0; padding-inline-start: .7em; border-inline-start: 2px solid #8886 } code { font-size: .88em } h1, h2, h3 { text-align: center; line-height: 1.3; margin: 1.4em 0 .9em } h3 { text-align: start; font-size: 1.05em } .picture { text-align: center !important } .picture img { max-width: 100% }',
    })
}
