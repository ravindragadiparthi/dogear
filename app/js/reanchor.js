// When a PDF's text is rebuilt, finds the words each mark was made on and
// gives the mark its new place.
const isKept = c => /[\p{L}\p{N}]/u.test(c)
const squash = s => [...s.toLowerCase()].filter(isKept).join('')

// letters and digits only, each remembering the text node it came from
const indexText = doc => {
    const chars = [], nodes = []
    const walker = doc.createTreeWalker(doc.body, 4)
    for (let n; (n = walker.nextNode());) for (let i = 0; i < n.nodeValue.length; i++) {
        const c = n.nodeValue[i].toLowerCase()
        if (c.length === 1 && isKept(c)) { chars.push(c); nodes.push([n, i]) }
    }
    return { text: chars.join(''), nodes }
}

export const reanchor = async (marks, book, toCFI) => {
    const total = book.sections.reduce((a, s) => a + s.size, 0) || 1
    const parts = []
    let before = 0
    for (const [index, s] of book.sections.entries()) {
        const doc = await s.createDocument()
        parts.push({ index, doc, start: before / total, share: s.size / total, ...indexText(doc) })
        before += s.size
    }
    const moved = []
    for (const m of marks) {
        // bookmarks only need the start of what they were made on
        const whole = squash(m.text ?? ''), want = m.type === 'highlight' ? whole : whole.slice(0, 40)
        let best = null
        if (want.length >= 3) for (const p of parts) for (let at = p.text.indexOf(want); at >= 0; at = p.text.indexOf(want, at + 1)) {
            const fraction = p.start + p.share * at / (p.text.length || 1), off = Math.abs(fraction - (m.fraction ?? 0))
            if (!best || off < best.off) best = { p, at, fraction, off }
        }
        if (!best) { moved.push({ ...m, mode: 'old' }); continue } // still listed; opens near where it was
        const [a, i] = best.p.nodes[best.at], [b, j] = best.p.nodes[best.at + want.length - 1]
        const range = best.p.doc.createRange()
        range.setStart(a, i)
        if (m.type === 'highlight') range.setEnd(b, j + 1)
        moved.push({ ...m, index: best.p.index, cfi: toCFI(best.p.index, range), fraction: best.fraction })
    }
    return moved
}
