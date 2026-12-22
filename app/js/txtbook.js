// Turns a plain text file into a foliate-js "book" object.

const SECTION_BYTES = 40 * 1024
const PARAGRAPH_CHARS = 8000
const XHTML = 'application/xhtml+xml'

const decode = buffer => {
    const bytes = new Uint8Array(buffer)
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
    try {
        // TextDecoder strips a UTF-8 BOM by itself
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
        return new TextDecoder('windows-1252').decode(bytes)
    }
}

// normalise newlines and drop characters that are not allowed in XML
const clean = text => text
    .replace(/\r\n?|\u2028|\u2029|\f/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/\p{Surrogate}/gu, '\ufffd')

const escapeHTML = str => str.replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const isHardWrapped = lines => {
    const lengths = []
    const continued = []
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trimEnd()
        if (!line) continue
        lengths.push(line.length)
        if (lines[i + 1]?.trim()) continued.push(line.length)
    }
    if (lengths.length < 4) return false
    lengths.sort((a, b) => a - b)
    continued.sort((a, b) => a - b)
    return lengths[Math.floor(lengths.length * 0.95)] <= 100
        && continued.length / lengths.length > 0.5
        && continued[continued.length >> 1] >= 40
}

const NUMBER_WORDS = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve'
    + '|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen'
    + '|(?:twenty|thirty|forty|fifty)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?'
const NUMBERED = new RegExp(
    `^(chapter|part|book)\\s+(\\d{1,3}|[ivxlc]{1,7}|${NUMBER_WORDS})(?![\\p{L}\\p{N}])(.*)$`, 'iu')
const NAMED = /^(prologue|epilogue|preface|foreword|introduction|afterword)[.:]?$/i

const isHeading = line => {
    if (line.length > 80) return false
    if (NAMED.test(line)) return true
    const match = line.match(NUMBERED)
    if (!match) return false
    const rest = match[3].trim()
    if (!rest) return true
    // "Chapter 4. Title", "Chapter 4: Title", or "CHAPTER IV THE TITLE";
    // not "Part one of the plan was simple."
    if (/^[.:\u2013\u2014-]/.test(rest)) return !/[,;]$/.test(rest)
    return rest === rest.toUpperCase() && /\p{Lu}/u.test(rest)
}

// split a very long paragraph at sentence or word boundaries
const chop = text => {
    const out = []
    while (text.length > PARAGRAPH_CHARS * 1.5) {
        const head = text.slice(0, PARAGRAPH_CHARS)
        let cut = Math.max(...['. ', '! ', '? ', '\u3002'].map(s => head.lastIndexOf(s))) + 1
        if (cut < PARAGRAPH_CHARS / 2) cut = head.lastIndexOf(' ')
        if (cut < PARAGRAPH_CHARS / 2) {
            cut = PARAGRAPH_CHARS
            // don't cut a surrogate pair in half
            if (/[\ud800-\udbff]/.test(text[cut - 1])) cut--
        }
        out.push(text.slice(0, cut).trim())
        text = text.slice(cut).trim()
    }
    if (text) out.push(text)
    return out
}

// returns [{ text, heading }]
const parseBlocks = text => {
    const lines = text.split('\n')
    const wrapped = isHardWrapped(lines)
    const blocks = []
    let paragraph = []
    const flush = () => {
        if (!paragraph.length) return
        for (const part of chop(paragraph.join(' '))) blocks.push({ text: part })
        paragraph = []
    }
    // without blank lines, a short line ending a sentence closes a paragraph
    const noBlankLines = wrapped && lines.filter(l => !l.trim()).length < lines.length / 50
    const widths = lines.map(l => l.trim().length).filter(n => n).sort((a, b) => a - b)
    const typical = widths[widths.length >> 1] ?? 0

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim()
        if (!line) {
            flush()
            continue
        }
        const standalone = !wrapped || noBlankLines || !lines[i - 1]?.trim()
        if (standalone && isHeading(line)) {
            flush()
            blocks.push({ text: line, heading: true })
            continue
        }
        // an indented line starts a new paragraph
        if (wrapped && /^(\t| {2,})/.test(lines[i])) flush()
        paragraph.push(line)
        if (!wrapped || noBlankLines
        && line.length < typical * 0.75 && /[.!?]["'\u201d\u2019)]?$/.test(line)) flush()
    }
    flush()
    ignoreContentsList(blocks)
    return blocks
}

// three or more headings with hardly any text between them are a table of
// contents, not chapters
const ignoreContentsList = blocks => {
    const headings = blocks.filter(b => b.heading)
    const keys = headings.map(b => b.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim())
    const last = new Map(keys.map((key, i) => [key, i]))

    // characters of ordinary text after each heading
    const following = []
    for (const block of blocks) {
        if (block.heading) following.push(0)
        else if (following.length) following[following.length - 1] += block.text.length
    }

    let run = []
    headings.forEach((heading, i) => {
        if (following[i] < 200) {
            run.push(i)
            if (i < headings.length - 1) return
        } else {
            // The heading closing a run is either the first real chapter or,
            // when a preface follows the list, the list's last entry. It is the
            // latter if it is new and the entries before it show up again.
            const repeated = run.filter(j => last.get(keys[j]) > i).length
            if (repeated >= 2 && !run.some(j => keys[j] === keys[i])) run.push(i)
        }
        if (run.length >= 3) for (const j of run) headings[j].heading = false
        run = []
    })
}

const encoder = new TextEncoder()
const byteLength = str => encoder.encode(str).length

// group blocks into sections: one per chapter, long ones split by size
const makeChunks = blocks => {
    const chunks = []
    let chunk = []
    let size = 0
    let hasText = false
    const push = () => {
        if (chunk.length) chunks.push(chunk)
        chunk = []
        size = 0
        hasText = false
    }
    for (const block of blocks) {
        const bytes = byteLength(block.text)
        // a heading directly after another ("Part One", "Chapter 1") stays with it
        if (block.heading && hasText) push()
        else if (size + bytes > SECTION_BYTES && hasText) push()
        chunk.push(block)
        size += bytes
        if (!block.heading) hasText = true
    }
    push()
    return chunks
}

export async function makeTextBook(file) {
    const text = clean(decode(await file.arrayBuffer()))
    if (!text.trim()) throw new Error('This text file is empty')
    const title = (file.name ?? 'Untitled').replace(/\.[^.]*$/, '') || 'Untitled'

    const toc = []
    const urls = new Set()
    const sections = makeChunks(parseBlocks(text)).map((chunk, index) => {
        const id = `s${index}`
        const body = chunk.map(block => {
            if (!block.heading) return `<p>${escapeHTML(block.text)}</p>`
            const anchor = `h${toc.length}`
            toc.push({ label: block.text, href: `${id}#${anchor}` })
            return `<h2 id="${anchor}">${escapeHTML(block.text)}</h2>`
        }).join('\n')
        const source = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><meta charset="utf-8"/><title>${escapeHTML(title)}</title></head>
<body>
${body}
</body>
</html>`
        let url = null
        const unload = () => {
            if (!url) return
            URL.revokeObjectURL(url)
            urls.delete(url)
            url = null
        }
        return {
            id,
            load: () => {
                if (!url) {
                    url = URL.createObjectURL(new Blob([source], { type: `${XHTML};charset=utf-8` }))
                    urls.add(url)
                }
                return url
            },
            unload,
            createDocument: () => new DOMParser().parseFromString(source, XHTML),
            size: byteLength(body),
            linear: 'yes',
        }
    })

    const splitTOCHref = href => href?.split('#') ?? []
    return {
        sections,
        toc,
        metadata: { title, author: '' },
        dir: 'ltr',
        resolveHref: href => {
            const [id, fragment] = splitTOCHref(href)
            const index = sections.findIndex(s => s.id === id)
            if (index < 0) return null
            return { index, anchor: fragment ? doc => doc.getElementById(fragment) : () => 0 }
        },
        splitTOCHref,
        getTOCFragment: (doc, id) => doc.getElementById(id),
        isExternal: uri => /^(?!blob)\w+:/i.test(uri),
        destroy: () => {
            for (const url of urls) URL.revokeObjectURL(url)
            urls.clear()
        },
    }
}
