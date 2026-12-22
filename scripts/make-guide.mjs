// Builds app/guide.epub from the sources in guide/.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { makeZip } from './zip.mjs'

const root = new URL('../', import.meta.url)
const read = name => readFileSync(new URL(`guide/${name}`, root), 'utf8')

const chapters = readdirSync(new URL('guide/', root))
    .filter(name => /^\d\d-.*\.xhtml$/.test(name))
    .sort()
    .map(name => {
        const body = read(name)
        const title = body.match(/<h1>(.*?)<\/h1>/)?.[1]
        if (!title) throw new Error(`guide/${name} has no <h1>`)
        return { name, title, body }
    })

const page = (title, body) => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
<head>
<meta charset="utf-8"/>
<title>${title}</title>
<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
${body.trim()}
</body>
</html>
`

const nav = page('Contents', `<nav epub:type="toc">
<h1>Contents</h1>
<ol>
${chapters.map(c => `<li><a href="${c.name}">${c.title}</a></li>`).join('\n')}
</ol>
</nav>
<nav epub:type="landmarks" hidden="hidden">
<ol>
<li><a epub:type="cover" href="cover.xhtml">Cover</a></li>
<li><a epub:type="bodymatter" href="${chapters[0].name}">Start reading</a></li>
</ol>
</nav>`)

const cover = page('Cover', '<div style="text-align: center"><img src="cover.svg" alt="The Dogear Guide"/></div>')

const item = (id, href, type, properties) =>
    `<item id="${id}" href="${href}" media-type="${type}"${properties ? ` properties="${properties}"` : ''}/>`

const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="en">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">urn:dogear:guide</dc:identifier>
<dc:title>The Dogear Guide</dc:title>
<dc:creator>Dogear</dc:creator>
<dc:language>en</dc:language>
<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
<meta name="cover" content="cover-image"/>
</metadata>
<manifest>
${item('nav', 'nav.xhtml', 'application/xhtml+xml', 'nav')}
${item('css', 'style.css', 'text/css')}
${item('cover-image', 'cover.svg', 'image/svg+xml', 'cover-image')}
${item('cover', 'cover.xhtml', 'application/xhtml+xml')}
${chapters.map((c, i) => item(`ch${i + 1}`, c.name, 'application/xhtml+xml')).join('\n')}
</manifest>
<spine>
<itemref idref="cover"/>
${chapters.map((_, i) => `<itemref idref="ch${i + 1}"/>`).join('\n')}
</spine>
</package>
`

const container = `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles>
<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
</rootfiles>
</container>
`

const out = fileURLToPath(new URL('app/guide.epub', root))
writeFileSync(out, makeZip([
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: container },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/nav.xhtml', data: nav },
    { name: 'OEBPS/style.css', data: read('style.css') },
    { name: 'OEBPS/cover.svg', data: read('cover.svg') },
    { name: 'OEBPS/cover.xhtml', data: cover },
    ...chapters.map(c => ({ name: `OEBPS/${c.name}`, data: page(c.title, c.body) })),
]))

const words = chapters.map(c => c.body.replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length)
console.log(`${out}: ${chapters.length} chapters, ${words.reduce((a, b) => a + b, 0)} words`)
