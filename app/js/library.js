import * as db from './db.js'
import { importFile, ImportError } from './books.js'
import { settings, saveSettings } from './settings.js'
import { h, icon, iconButton, sheet, toast, promptSheet, confirmSheet, percent, duration, $ } from './util.js'

const root = $('#library')
const urls = new Map()
let books = [], filter = 'all', query = '', onopen = () => {}, busy = false
export const setOpenHandler = f => onopen = f

const CLOTH = ['#1D2B4F', '#5B2338', '#23504A', '#6A4A1C', '#46386F', '#2F5D86', '#7A3322', '#3B4A32']
const clothFor = id => CLOTH[parseInt(id.slice(0, 6), 16) % CLOTH.length]

const cover = (book, big) => {
    const url = urls.get(book.id)
    // the folded corner grows as you read
    const started = book.progress > 0 && !book.finished
    const fold = started ? 14 + book.progress * 26 : 0
    return h('div', {
        class: `cover ${big ? 'big' : ''} ${started ? 'started' : ''}`,
        style: { '--fold-size': `${fold}%`, '--ratio': url ? Math.max(0.55, Math.min(1.1, book.coverRatio || 0.66)) : 0.66 },
    }, h('div', { class: 'cover-face', style: { '--cloth': clothFor(book.id) } }, url
        ? h('img', { src: url, alt: '', decoding: 'async' })
        : h('div', { class: 'cloth' }, h('strong', {}, book.title), h('span', {}, book.author))),
    started && h('i', { class: 'fold' }))
}

const state = b => b.finished ? 'Finished' : b.progress > 0 ? `${percent(b.progress)} read` : 'Not started'

const visible = () => {
    const q = query.toLocaleLowerCase()
    const list = books.filter(b =>
        (filter === 'all' || filter === 'unread' && !b.progress && !b.finished || filter === 'finished' && b.finished
            || filter.startsWith('c:') && b.collections?.includes(filter.slice(2)))
        && (!q || `${b.title} ${b.author}`.toLocaleLowerCase().includes(q)))
    const text = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    return list.sort({
        recent: (a, b) => Math.max(b.openedAt, b.addedAt) - Math.max(a.openedAt, a.addedAt),
        added: (a, b) => b.addedAt - a.addedAt,
        title: (a, b) => text(a.title, b.title),
        author: (a, b) => text(a.author || '\uffff', b.author || '\uffff') || text(a.title, b.title),
    }[settings.sort])
}

export const refresh = async () => {
    books = await db.all('books')
    const have = new Set(books.map(b => b.id))
    for (const [id, url] of urls) if (!have.has(id)) { URL.revokeObjectURL(url); urls.delete(id) }
    for (const b of books) {
        if (!b.coverRatio || urls.has(b.id)) continue
        const c = await db.get('covers', b.id)
        if (c) urls.set(b.id, URL.createObjectURL(new Blob([c.data], { type: c.type })))
    }
    render()
}

const current = () => books.filter(b => b.openedAt && !b.finished && b.progress > 0).sort((a, b) => b.openedAt - a.openedAt)[0]

const grid = h('div', { class: 'shelf' })
const drawGrid = () => {
    const list = visible()
    grid.replaceChildren(...list.length ? list.map(b => h('article', { class: 'book' },
        h('button', { class: 'book-open', 'aria-label': `Open ${b.title}${b.author ? ` by ${b.author}` : ''}, ${state(b)}`, onclick: () => onopen(b.id) }, cover(b)),
        h('div', { class: 'book-meta' },
            h('div', {}, h('p', { class: 'book-title' }, b.title), h('p', { class: 'book-state' }, state(b))),
            iconButton('more', `Options for ${b.title}`, () => options(b)))))
        : [h('p', { class: 'hint' }, query ? `No books match “${query}”.` : 'No books here yet.')])
}

export const render = () => {
    const now = current()
    const collections = [...new Set(books.flatMap(b => b.collections ?? []))].sort()
    if (filter.startsWith('c:') && !collections.includes(filter.slice(2))) filter = 'all'
    const chip = (key, label) => h('button', { 'aria-pressed': String(filter === key), onclick: () => { filter = key; render() } }, label)
    root.replaceChildren(
        h('header', { class: 'screen-head' }, h('h1', {}, 'Library'),
            h('button', { class: 'button primary', disabled: busy, onclick: pick }, icon('plus'), busy ? 'Adding…' : 'Add books')),
        ...installHint(),
        books.length ? '' : h('section', { class: 'empty' }, h('h2', {}, 'Your shelf is empty'),
            h('p', {}, 'Add an EPUB, MOBI, AZW3, PDF, comic or text file from the Files app. Books stay on this device and open without internet.'),
            h('button', { class: 'button primary', onclick: pick }, 'Add books')),
        now ? h('section', { class: 'current', 'aria-label': 'Continue reading' },
            h('button', { class: 'book-open', 'aria-label': `Continue ${now.title}`, tabindex: '-1', onclick: () => onopen(now.id) }, cover(now, true)),
            h('div', { class: 'current-text' }, h('h2', {}, now.title), h('p', {}, now.author),
                h('p', { class: 'where' }, [now.chapter, `${percent(now.progress)} read`,
                    !now.fixed && now.locTotal ? `about ${duration((1 - now.progress) * now.locTotal * settings.secsPerLoc)} left` : ''].filter(Boolean).map(t => h('span', {}, t))),
                h('button', { class: 'button marigold', onclick: () => onopen(now.id) }, 'Continue reading'))) : '',
        books.length ? h('div', { class: 'tools' },
            h('input', { type: 'search', 'aria-label': 'Search your library', placeholder: 'Title or author', value: query, oninput: e => { query = e.target.value.trim(); drawGrid() } }),
            h('label', { class: 'sort' }, h('span', {}, 'Sort by'), h('select', { onchange: e => { saveSettings({ sort: e.target.value }); drawGrid() } },
                [['recent', 'Recent'], ['title', 'Title'], ['author', 'Author'], ['added', 'Date added']].map(([v, l]) => h('option', { value: v, selected: settings.sort === v }, l)))),
            h('div', { class: 'chips', role: 'group', 'aria-label': 'Filter' }, chip('all', 'All'), chip('unread', 'Not started'), chip('finished', 'Finished'),
                collections.map(c => chip(`c:${c}`, c)))) : '',
        books.length ? grid : '')
    drawGrid()
}

// ---- adding -------------------------------------------------------------
const input = $('#file-input')
// No `accept` filter: iOS greys out EPUB and MOBI files when one is set.
const pick = () => { input.value = ''; input.click() }
input.addEventListener('change', () => { const files = [...input.files]; input.value = ''; addFiles(files) })

export const addFiles = async files => {
    if (!files.length || busy) return
    busy = true
    render()
    const added = [], failed = []
    let known = 0
    try {
        for (const file of files) {
            if (files.length > 1) toast(`Adding ${added.length + failed.length + known + 1} of ${files.length}`)
            try {
                const { book, duplicate } = await importFile(file)
                if (duplicate) known++
                else added.push(book)
            } catch (e) {
                if (!(e instanceof ImportError)) console.error(e)
                failed.push([file.name, e instanceof ImportError ? e.message : 'Something went wrong while saving this file.'])
            }
        }
    } finally { busy = false }
    if (added.length) navigator.storage?.persist?.().catch(() => {})
    await refresh()
    if (failed.length) sheet(failed.length === 1 ? 'One file wasn’t added' : `${failed.length} files weren’t added`,
        failed.map(([name, why]) => h('p', { class: 'failed' }, h('strong', {}, name), h('span', {}, why))))
    else if (added.length) toast(added.length === 1 ? `Added ${added[0].title}` : `Added ${added.length} books`)
    else toast(known === 1 ? 'That book is already in your library' : 'Those books are already in your library')
}

// ---- one book -----------------------------------------------------------
const update = async (book, changes) => { await db.patch('books', book.id, b => b && { ...b, ...changes }); await refresh() }
const options = book => {
    const s = sheet(book.title, h('div', { class: 'stack' },
        h('p', { class: 'hint' }, [book.author, book.format, `${(book.size / 1048576).toFixed(1)} MB`, book.readSecs > 60 ? `${duration(book.readSecs)} spent reading` : ''].filter(Boolean).join(', ')),
        book.description && h('p', { class: 'description' }, book.description),
        h('button', { class: 'button wide primary', onclick: () => { s.close(); onopen(book.id) } }, 'Open'),
        h('button', { class: 'button wide', onclick: () => { s.close(); collect(book) } }, 'Collections'),
        h('button', { class: 'button wide', onclick: async () => {
            s.close()
            await update(book, book.finished ? { finished: false, progress: 0, cfi: null } : { finished: true })
        } }, book.finished ? 'Mark as not started' : 'Mark as finished'),
        h('button', { class: 'button wide danger', onclick: async () => {
            s.close()
            const choice = await confirmSheet(`Delete ${book.title}?`, 'The file is removed from this device. Your bookmarks, highlights and notes can stay, and will reappear if you add the same file again.', [
                { label: 'Delete book, keep notes', value: 'keep', danger: true }, { label: 'Delete book and notes', value: 'all', danger: true }])
            if (!choice) return
            await db.removeBook(book.id, choice === 'all')
            await refresh()
            toast('Book deleted')
        } }, 'Delete')))
}
const collect = book => {
    const mine = new Set(book.collections ?? [])
    const names = [...new Set(books.flatMap(b => b.collections ?? []))].sort()
    const s = sheet('Collections', h('div', { class: 'stack' },
        names.length ? names.map(n => h('label', { class: 'switch' }, h('span', {}, n), h('input', { type: 'checkbox', checked: mine.has(n), onchange: e => {
            e.target.checked ? mine.add(n) : mine.delete(n)
            update(book, { collections: [...mine] })
        } }))) : h('p', { class: 'hint' }, 'Group books any way you like, such as “Book club” or “Cookery”.'),
        h('button', { class: 'button wide', onclick: async () => {
            s.close()
            const name = await promptSheet('New collection', 'Name', '', { save: 'Create collection' })
            if (name) await update(book, { collections: [...new Set([...mine, name.slice(0, 40)])] })
        } }, 'New collection')))
}

// ---- installing ---------------------------------------------------------
export const isInstalled = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
let installPrompt
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; if (!document.body.classList.contains('reading')) render() })
addEventListener('appinstalled', () => { installPrompt = null; render() })

const installHint = () => {
    if (isInstalled() || localStorage.getItem('dogear:no-install-hint') || !(isIOS || installPrompt)) return []
    return [h('aside', { class: 'install' },
        h('div', {}, h('h2', {}, 'Put Dogear on your Home Screen first'),
            h('p', {}, isIOS ? 'Tap the Share button in Safari, then “Add to Home Screen”. Open Dogear from its new icon and add your books there: the installed app keeps its own library, separate from Safari.'
                : 'Installed, Dogear opens in its own window and works without internet.')),
        h('div', { class: 'row' }, installPrompt && h('button', { class: 'button primary', onclick: () => installPrompt.prompt() }, 'Install'),
            h('button', { class: 'button quiet', onclick: () => { localStorage.setItem('dogear:no-install-hint', '1'); render() } }, 'Not now')))]
}
