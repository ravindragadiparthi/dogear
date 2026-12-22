// Builds a foliate-js "book" from chunks of ready-made, already escaped XHTML.
const XHTML = 'application/xhtml+xml'
export const escapeHTML = str => str.replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const encoder = new TextEncoder()
export const byteLength = str => encoder.encode(str).length

// chunks: [{ body, size? }]; toc and pageList: [{ label, href: 's0#id', subitems? }]
export const makeHtmlBook = ({ chunks, toc, pageList, title, author = '', lang = '', css = '' }) => {
    const urls = new Set()
    const sections = chunks.map(({ body, size }, index) => {
        const source = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"${lang ? ` lang="${escapeHTML(lang)}"` : ''}>
<head><meta charset="utf-8"/><title>${escapeHTML(title)}</title><style>${css}</style></head>
<body>
${body}
</body>
</html>`
        let url = null
        return {
            id: `s${index}`,
            load: () => {
                if (!url) {
                    url = URL.createObjectURL(new Blob([source], { type: `${XHTML};charset=utf-8` }))
                    urls.add(url)
                }
                return url
            },
            unload: () => {
                if (!url) return
                URL.revokeObjectURL(url)
                urls.delete(url)
                url = null
            },
            createDocument: () => new DOMParser().parseFromString(source, XHTML),
            size: size ?? byteLength(body),
            linear: 'yes',
        }
    })
    const splitTOCHref = href => href?.split('#') ?? []
    return {
        sections, toc, pageList,
        metadata: { title, author, language: lang || undefined },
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
