// Opening files, reading their metadata, and adding them to the library.
import { makeBook } from '../vendor/foliate/view.js'
import * as db from './db.js'
import { sha256 } from './ids.js'

const EXTS = ['epub', 'mobi', 'azw3', 'azw', 'prc', 'fb2', 'fbz', 'cbz', 'pdf', 'txt']
const extOf = name => {
    const n = name.toLowerCase()
    if (n.endsWith('.fb2.zip')) return 'fbz'
    return n.includes('.') ? n.split('.').pop() : ''
}

// File names decide some formats, so normalise case before the engine looks.
export const openBook = async file => {
    if (extOf(file.name) === 'txt') {
        const { makeTextBook } = await import('./txtbook.js')
        return makeTextBook(file)
    }
    const book = await makeBook(new File([file], file.name.toLowerCase(), { type: file.type }))
    // keep going when one stylesheet or image inside a book is broken
    book.transformTarget?.addEventListener('data', ({ detail }) => {
        detail.data = Promise.resolve(detail.data).catch(e => {
            console.warn(`Skipped ${detail.name}`, e)
            return ''
        }).then(data => typeof data === 'string' && /css|html/.test(detail.type) ? relativeFontSizes(data) : data)
    })
    return book
}
// PDFs open as flowing text when they contain any; scans stay as pages.
export const openPDFText = async (book, onprogress) => {
    const { extractPDF, bookFromText, VERSION } = await import('./pdftext.js')
    const key = `text:${book.id}`
    let text = await db.kv(key)
    // Newer versions rebuild the text better, but that would move highlights,
    // so a book that already has some keeps the text they were made in.
    const marked = text && (await db.marksOf(book.id)).some(m => m.mode === 'text')
    if (!text || text.version !== VERSION && !marked) {
        if (text) book.cfiMode = 'rebuilt' // find the place again by how far in it was
        text = await extractPDF(new Uint8Array(await (await db.getFile(book)).arrayBuffer()), onprogress)
        // kept so the book opens at once next time, and highlights stay put
        if (text) await db.setKv(key, text).catch(e => console.warn('Text not kept', e))
    }
    return text && bookFromText(text, book)
}
// Books that set type in px or pt would ignore the reader's text size.
const relativeFontSizes = text => text.replace(/(font-size\s*:\s*)(\d*\.?\d+)(px|pt)/gi,
    (_, prop, n, unit) => `${prop}${+(n / (unit.toLowerCase() === 'px' ? 16 : 12)).toFixed(3)}rem`)

const langText = x => !x ? '' : typeof x === 'string' ? x : String(Object.values(x)[0] ?? '')
const people = x => (Array.isArray(x) ? x : x ? [x] : [])
    .map(p => typeof p === 'string' ? p : langText(p?.name)).filter(Boolean).join(', ')
const tidy = s => s.replace(/\s+/g, ' ').trim().slice(0, 300)

const hashOf = async file => {
    const digest = await sha256(await file.arrayBuffer())
    return Array.from(new Uint8Array(digest).slice(0, 16), b => b.toString(16).padStart(2, '0')).join('')
}

const makeCover = async blob => {
    if (!blob?.size) return null
    const url = URL.createObjectURL(blob)
    try {
        const img = new Image()
        img.src = url
        await img.decode()
        const w = img.naturalWidth || 600, height = img.naturalHeight || 900
        const scale = Math.min(1, 640 / w)
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(w * scale)
        canvas.height = Math.round(height * scale)
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        const out = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85))
        return out && { data: await out.arrayBuffer(), type: out.type, ratio: canvas.width / canvas.height }
    } catch (e) {
        console.warn('No usable cover', e)
        return null
    } finally { URL.revokeObjectURL(url) }
}

export class ImportError extends Error {}

export const importFile = async file => {
    const ext = extOf(file.name)
    if (!file.size) throw new ImportError('The file is empty.')
    if (['kfx', 'acsm', 'ibooks'].includes(ext))
        throw new ImportError('This is a copy-protected store format, which can’t be opened.')
    const id = await hashOf(file)
    const existing = await db.get('books', id)
    if (existing) return { book: existing, duplicate: true }

    let parsed
    try { parsed = await openBook(file) }
    catch (e) {
        console.warn(e)
        if (/drm|encrypt|password/i.test(`${e?.name} ${e?.message}`))
            throw new ImportError('This book is copy-protected or locked with a password, so it can’t be opened.')
        throw new ImportError(EXTS.includes(ext)
            ? 'The file is damaged or copy-protected, so it can’t be opened.'
            : 'This kind of file isn’t supported. Try EPUB, MOBI, AZW3, FB2, CBZ, PDF or TXT.')
    }
    try {
        if (!parsed.sections?.length) throw new ImportError('There are no pages in this file.')
        if (await isProtected(file, ext))
            throw new ImportError('This book is copy-protected (DRM), so only the store’s own app can open it.')
        const fallback = file.name.replace(/(\.fb2)?\.[^.]+$/, '').replace(/_/g, ' ')
        const isComic = ext === 'cbz'
        const cover = await makeCover(await Promise.resolve(parsed.getCover?.()).catch(() => null))
        const kept = await db.kv(`kept:${id}`)
        const book = {
            progress: 0, cfi: null, openedAt: 0, finished: false, collections: [], readSecs: 0,
            ...kept,
            id,
            title: tidy(isComic ? '' : langText(parsed.metadata?.title)) || tidy(fallback) || 'Untitled',
            author: tidy(people(parsed.metadata?.author)),
            description: tidy(langText(parsed.metadata?.description).replace(/<[^>]+>/g, ' ')),
            format: (ext || 'book').toUpperCase(),
            fileName: file.name, type: file.type, size: file.size, addedAt: Date.now(),
            fixed: parsed.rendition?.layout === 'pre-paginated',
            coverRatio: cover?.ratio ?? null,
        }
        await db.addBook(book, file, cover)
        if (kept) await db.del('kv', `kept:${id}`)
        return { book }
    } catch (e) {
        if (e?.name === 'QuotaExceededError')
            throw new ImportError('There isn’t enough free storage. Delete a book or free up space, then try again.')
        throw e
    } finally { parsed.destroy?.() }
}

// An EPUB with a rights file has scrambled chapters, even though it opens.
const isProtected = async (file, ext) => {
    if (ext !== 'epub') return false
    const { ZipReader, BlobReader, configure } = await import('../vendor/foliate/vendor/zip.js')
    configure({ useWebWorkers: false })
    const entries = await new ZipReader(new BlobReader(file)).getEntries()
    return entries.some(e => /^META-INF\/(rights\.xml|sinf\.xml|license\.lcpl)$/i.test(e.filename))
}
