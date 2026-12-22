// Builds test books on demand. All prose here is generated or made up.
//   node tests/fixtures.mjs <dir>
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { deflateSync, crc32 } from 'node:zlib'
import { makeZip } from '../scripts/zip.mjs'

// ---- deterministic prose ----

const random = seed => () => {
    seed = (seed + 0x6d2b79f5) >>> 0
    let t = seed
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const SUBJECTS = ['the gardener', 'a quiet clerk', 'the ferry captain', 'my neighbour', 'the young surveyor',
    'an old baker', 'the schoolteacher', 'her cousin', 'the night porter', 'a travelling tinker']
const VERBS = ['counted', 'mended', 'carried', 'described', 'painted', 'measured', 'forgot', 'borrowed',
    'examined', 'folded', 'labelled', 'admired']
const ADJECTIVES = ['narrow', 'blue', 'weathered', 'small', 'silent', 'curious', 'heavy', 'pale', 'crooked',
    'ordinary', 'warm', 'distant']
const OBJECTS = ['ladder', 'map', 'teapot', 'window', 'ledger', 'bicycle', 'lamp', 'basket', 'staircase',
    'clock', 'orchard gate', 'rowing boat']
const ENDINGS = ['before the rain arrived', 'while the town slept', 'near the edge of the harbour',
    'without saying a word', 'for the third time that week', 'as the kettle began to sing',
    'under a patient sky', 'although nobody had asked', 'in the long light of evening', 'and then went home']

const capitalise = s => s[0].toUpperCase() + s.slice(1)

const prose = seed => {
    const next = random(seed)
    const pick = list => list[Math.floor(next() * list.length)]
    const sentence = () => capitalise(
        `${pick(SUBJECTS)} ${pick(VERBS)} the ${pick(ADJECTIVES)} ${pick(OBJECTS)} ${pick(ENDINGS)}.`)
    const paragraph = () => Array.from({ length: 4 + Math.floor(next() * 4) }, sentence).join(' ')
    const paragraphs = words => {
        const out = []
        for (let n = 0; n < words; n += out.at(-1).split(' ').length) out.push(paragraph())
        return out
    }
    return { sentence, paragraph, paragraphs }
}

// ---- tiny PNG encoder ----

const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
}

const png = (width, height, pixel) => {
    const rows = Buffer.alloc((width * 3 + 1) * height)
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
            rows.set(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3)
    const header = Buffer.alloc(13)
    header.writeUInt32BE(width, 0)
    header.writeUInt32BE(height, 4)
    header.set([8, 2, 0, 0, 0], 8)
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

const coverImage = () => png(600, 900, (x, y) =>
    x > 450 && y < x - 450 ? [242, 183, 5]
        : y > 200 && y < 215 && x > 80 && x < 520 ? [251, 252, 254]
            : [29, 43, 79])

// page n has n dark bars, so pages can be told apart
const comicPage = n => png(600, 900, (x, y) => {
    if (x < 20 || x > 579 || y < 20 || y > 879) return [29, 43, 79]
    const bar = Math.floor((y - 100) / 120)
    if (bar >= 0 && bar < n && (y - 100) % 120 < 60 && x > 100 && x < 500) return [29, 43, 79]
    return [[251, 232, 190], [205, 228, 214], [226, 214, 240]][n - 1]
})

// ---- EPUB ----

const escape = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')

const xhtml = (title, body, attrs = 'xml:lang="en" lang="en"') => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" ${attrs}>
<head><meta charset="utf-8"/><title>${escape(title)}</title></head>
<body>
${body}
</body>
</html>
`

const navList = items => `<ol>${items.map(({ label, href, subitems }) =>
    `<li><a href="${href}">${escape(label)}</a>${subitems ? navList(subitems) : ''}</li>`).join('\n')}</ol>`

const epub = ({ id, title, author = 'Test Author', language = 'en', direction, documents, toc,
    assets = [], attrs }) => {
    const items = [
        { id: 'nav', href: 'nav.xhtml', type: 'application/xhtml+xml', properties: 'nav' },
        ...documents.map((d, i) => ({ id: `doc${i}`, href: d.href, type: 'application/xhtml+xml',
            properties: d.properties, data: xhtml(d.title, d.body, attrs) })),
        ...assets.map((a, i) => ({ id: `asset${i}`, ...a })),
    ]
    items[0].data = xhtml(title, `<nav epub:type="toc"><h1>Contents</h1>${navList(toc)}</nav>`, attrs)
    const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${language}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">urn:dogear:test:${id}</dc:identifier>
<dc:title>${escape(title)}</dc:title>
<dc:creator>${escape(author)}</dc:creator>
<dc:language>${language}</dc:language>
<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
</metadata>
<manifest>
${items.map(i => `<item id="${i.id}" href="${i.href}" media-type="${i.type}"${
        i.properties ? ` properties="${i.properties}"` : ''}/>`).join('\n')}
</manifest>
<spine${direction ? ` page-progression-direction="${direction}"` : ''}>
${documents.map((_, i) => `<itemref idref="doc${i}"/>`).join('\n')}
</spine>
</package>
`
    return makeZip([
        { name: 'mimetype', data: 'application/epub+zip', store: true },
        { name: 'META-INF/container.xml', data: `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
` },
        { name: 'OEBPS/content.opf', data: opf },
        ...items.map(i => ({ name: `OEBPS/${i.href}`, data: i.data })),
    ])
}

const novel = () => {
    const titles = ['The Harbour Road', 'A Borrowed Ladder', 'Letters from the Orchard', 'The Night Ferry',
        'What the Porter Saw', 'Low Tide', 'The Second Ledger', 'A Window Left Open', 'The Long Staircase',
        'Rain on the Slates', 'The Crooked Gate', 'Home by Evening']
    const href = i => `chapter${i + 1}.xhtml`
    const documents = titles.map((title, i) => {
        const number = i + 1
        const gen = prose(1000 + number)
        const paragraphs = gen.paragraphs(2500).map(p => `<p>${p}</p>`)
        if ([2, 5, 9].includes(number))
            paragraphs.splice(Math.floor(paragraphs.length / 2), 0,
                '<p>Nobody had moved the brass heron since the spring, and it was not going to move now.</p>')
        if (number === 1) {
            paragraphs.splice(1, 0, `<p>The town kept an unusual calendar.<a epub:type="noteref" role="doc-noteref" href="#fn1"><sup>1</sup></a> Visitors were warned about it at the station.</p>`,
                `<p>Some of this is explained later, <a id="forward" href="chapter7.xhtml#ledger-note">in the note about the second ledger</a>.</p>`)
            paragraphs.splice(Math.floor(paragraphs.length / 3), 0, '<h2 id="morning">Morning</h2>')
            paragraphs.splice(Math.floor(paragraphs.length * 2 / 3), 0, '<h2 id="evening">Evening</h2>')
            paragraphs.push('<aside epub:type="footnote" role="doc-footnote" id="fn1"><p>1. Every week had a spare afternoon, which belonged to whoever noticed it first.</p></aside>')
        }
        if (number === 7)
            paragraphs.splice(Math.floor(paragraphs.length / 2), 0,
                '<p id="ledger-note">The second ledger recorded only the things that had been returned.</p>')
        return { href: href(i), title, body: `<h1>${title}</h1>\n${paragraphs.join('\n')}` }
    })
    const chapter = i => ({ label: titles[i], href: href(i), ...i === 0 ? { subitems: [
        { label: 'Morning', href: `${href(0)}#morning` },
        { label: 'Evening', href: `${href(0)}#evening` },
    ] } : {} })
    const toc = ['Part One: Arriving', 'Part Two: Staying', 'Part Three: Returning'].map((label, p) => ({
        label, href: href(p * 4), subitems: [0, 1, 2, 3].map(i => chapter(p * 4 + i)),
    }))
    return { documents, toc }
}

const withCover = cover => {
    const { documents, toc } = novel()
    return epub({
        id: cover ? 'novel' : 'nocover',
        title: cover ? 'The Harbour Ledger' : 'A Book Without a Cover',
        documents, toc,
        assets: cover ? [{ href: 'cover.png', type: 'image/png', properties: 'cover-image', data: coverImage() }] : [],
    })
}

// every one of these tries to set top.__pwned; a safe reader runs none of them
const hostile = () => epub({
    id: 'hostile',
    title: 'Hostile Test Book',
    documents: [{
        href: 'chapter1.xhtml', title: 'Hostile', properties: 'scripted remote-resources',
        body: `<h1>Hostile content</h1>
<p>This page tries several ways to run code. None of them should work.</p>
<script>top.__pwned = true</script>
<p><img src="missing.png" alt="broken" onerror="top.__pwned = true"/></p>
<script src="evil.js"></script>
<p><a id="jslink" href="javascript:void(top.__pwned = true)">A link that runs a script</a></p>
<p><img src="https://example.com/x.png" alt="remote"/></p>
<p>The end of the hostile page.</p>`,
    }],
    toc: [{ label: 'Hostile content', href: 'chapter1.xhtml' }],
    assets: [{ href: 'evil.js', type: 'text/javascript', data: 'top.__pwned = true\n' }],
})

const rtl = () => {
    const sentences = ['הגנן ספר את החלונות הכחולים לפני שהגשם הגיע.', 'בבוקר פתחה השכנה את השער הישן.',
        'הספן רשם ביומן קטן כל סירה שחזרה.', 'איש לא שאל למה המנורה נשארה דולקת.',
        'בערב ישבנו ליד המזח ושתינו תה חם.']
    const documents = [1, 2].map(n => ({
        href: `chapter${n}.xhtml`, title: `פרק ${n}`,
        body: `<h1>פרק ${n}</h1>\n` + Array.from({ length: 24 }, (_, i) =>
            `<p>${[0, 1, 2, 3].map(j => sentences[(i + j * n) % sentences.length]).join(' ')}</p>`).join('\n'),
    }))
    return epub({
        id: 'rtl', title: 'ימים ליד המזח', author: 'מחבר בדיקה', language: 'he', direction: 'rtl',
        attrs: 'xml:lang="he" lang="he" dir="rtl"', documents,
        toc: documents.map(d => ({ label: d.title, href: d.href })),
    })
}

// ---- plain text ----

const wrap = (text, width = 70) => text.split(' ').reduce((lines, word) => {
    if (lines.at(-1) && lines.at(-1).length + word.length + 1 > width) lines.push(word)
    else lines[lines.length - 1] += lines.at(-1) ? ` ${word}` : word
    return lines
}, ['']).join('\n')

const wrapped = () => {
    const headings = ['Prologue', 'Part One', 'Chapter 1', 'CHAPTER II. The Tide Tables', 'Chapter Three',
        'Part Two', 'Chapter 4: A Short Walk', 'Epilogue']
    const blocks = ['The Keeper of Small Hours', 'Contents', ...headings]
    headings.forEach((heading, i) => {
        blocks.push(heading)
        if (heading.startsWith('Part')) return
        const paragraphs = prose(2000 + i).paragraphs(900)
        if (i === 3) paragraphs.splice(2, 0, 'She set a violet lantern on the step, where it stayed all winter.')
        blocks.push(...paragraphs.map(p => wrap(p)))
    })
    return blocks.join('\n\n') + '\n'
}

const longLines = () => {
    const paragraphs = prose(3000).paragraphs(26000)
    paragraphs.splice(Math.floor(paragraphs.length / 2), 0,
        'She set a violet lantern on the step, where it stayed all winter.')
    return paragraphs.join('\n') + '\n'
}

// ---- PDF ----

const pdf = () => {
    const pages = [
        ['Dogear sample PDF', 'Page one of three.', 'The gardener counted the blue windows.', 'Nothing here can be resized.'],
        ['The second page', 'A quiet clerk folded the narrow map.', 'He put it away before the rain arrived.'],
        ['The third page', 'The ferry captain mended a small lamp.', 'This is the last page.'],
    ]
    // 1 catalog, 2 page tree, 3 font, 4 info, 5 outlines, 6-8 outline items, then page/content pairs
    const pageRef = i => 9 + i * 2
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R >>',
        `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageRef(i)} 0 R`).join(' ')}] /Count ${pages.length} >>`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
        '<< /Title (Dogear sample PDF) /Author (Test Author) >>',
        '<< /Type /Outlines /First 6 0 R /Last 8 0 R /Count 3 >>',
        ...pages.map((lines, i) => `<< /Title (${lines[0]}) /Parent 5 0 R /Dest [${pageRef(i)} 0 R /Fit]${
            i > 0 ? ` /Prev ${5 + i} 0 R` : ''}${i < pages.length - 1 ? ` /Next ${7 + i} 0 R` : ''} >>`),
        ...pages.flatMap((lines, i) => {
            const stream = lines.map((line, j) =>
                `BT /F1 ${j ? 14 : 24} Tf 60 ${760 - (j ? 30 + j * 28 : 0)} Td (${line}) Tj ET`).join('\n')
            return [
                `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageRef(i) + 1} 0 R >>`,
                `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
            ]
        }),
    ]
    let out = '%PDF-1.4\n'
    const offsets = objects.map((object, i) => {
        const offset = out.length
        out += `${i + 1} 0 obj\n${object}\nendobj\n`
        return offset
    })
    const xref = out.length
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
        + offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
        + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`
    return Buffer.from(out, 'latin1')
}

const corrupt = () => {
    const next = random(4000)
    const bytes = Buffer.from(Array.from({ length: 4096 }, () => Math.floor(next() * 256)))
    bytes[0] = 0 // never looks like a ZIP or a PDF
    return bytes
}

const FIXTURES = {
    'novel.epub': () => withCover(true),
    'nocover.epub': () => withCover(false),
    'hostile.epub': hostile,
    'rtl.epub': rtl,
    'wrapped.txt': wrapped,
    'long-lines.txt': longLines,
    'sample.pdf': pdf,
    'comic.cbz': () => makeZip([1, 2, 3].map(n => ({ name: `page${n}.png`, data: comicPage(n) }))),
    'corrupt.epub': corrupt,
}

/** Writes every fixture into `dir` and returns an object of file name to path. */
export const buildFixtures = async dir => {
    mkdirSync(dir, { recursive: true })
    return Object.fromEntries(Object.entries(FIXTURES).map(([name, make]) => {
        const path = resolve(join(dir, name))
        writeFileSync(path, make())
        return [name, path]
    }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    if (!process.argv[2]) {
        console.error('Usage: node tests/fixtures.mjs <dir>')
        process.exit(1)
    }
    for (const path of Object.values(await buildFixtures(process.argv[2]))) console.log(path)
}
