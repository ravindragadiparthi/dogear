import { loadSettings } from './settings.js'
import * as db from './db.js'
import { reader, restoreThemeColor } from './reader.js'
import { refresh, setOpenHandler, addFiles } from './library.js'
import { importFile } from './books.js'
import { renderNotes } from './notes.js'
import { renderYou } from './you.js'
import { $, toast } from './util.js'

const LAST = 'dogear:open'
let tab = 'library'

const show = async name => {
    tab = name
    for (const id of ['library', 'notes', 'you']) $(`#${id}`).hidden = id !== name
    for (const b of document.querySelectorAll('#tabs button'))
        b.dataset.tab === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')
    if (name === 'library') await refresh()
    if (name === 'notes') await renderNotes(openBook)
    if (name === 'you') await renderYou(() => show('you'))
}

const openBook = async (id, mark) => {
    $('#app').inert = true
    // set only once the book has opened, so a broken book can't trap you on launch
    localStorage.removeItem(LAST)
    try {
        await reader.open(id)
        if (!reader.isOpen) return
        localStorage.setItem(LAST, id)
        if (mark) await reader.jumpTo(mark)
    } catch (e) {
        console.error(e)
        $('#app').inert = false
        restoreThemeColor()
        await show(tab)
        toast('This book couldn’t be opened. The file may be damaged.')
    }
}
const closeBook = async () => {
    localStorage.removeItem(LAST)
    await reader.saving
    await reader.close()
    restoreThemeColor()
    $('#app').inert = false
    await show(tab)
}
reader.onexit = closeBook
setOpenHandler(openBook)

$('#tabs').addEventListener('click', e => { if (e.target.dataset.tab) { show(e.target.dataset.tab); scrollTo(0, 0) } })
addEventListener('keydown', e => reader.onkey(e))
document.addEventListener('visibilitychange', () => reader.onvisibility())
addEventListener('pagehide', () => reader.onvisibility())

// Drop files on iPad or desktop
addEventListener('dragover', e => e.preventDefault())
addEventListener('drop', e => {
    e.preventDefault()
    if (!reader.isOpen && e.dataTransfer?.files.length) addFiles([...e.dataTransfer.files])
})

const registerWorker = async () => {
    if (!('serviceWorker' in navigator)) return
    const hadController = !!navigator.serviceWorker.controller
    const reg = await navigator.serviceWorker.register('sw.js')
    const offer = worker => toast('A new version of Dogear is ready.', { label: 'Update', run: () => worker.postMessage({ type: 'SKIP_WAITING' }) })
    if (reg.waiting && hadController) offer(reg.waiting)
    reg.addEventListener('updatefound', () => {
        const worker = reg.installing
        worker?.addEventListener('statechange', () => { if (worker.state === 'installed' && navigator.serviceWorker.controller) offer(worker) })
    })
    let reloading = false
    navigator.serviceWorker.addEventListener('controllerchange', async () => {
        if (!hadController) { if (tab === 'you' && !reader.isOpen) show('you'); return }
        if (reloading) return
        reloading = true
        await reader.saving
        location.reload()
    })
}

const start = async () => {
    try { await loadSettings() }
    catch (e) {
        console.error(e)
        toast('Dogear can’t store books here. Private browsing may be turned on.')
    }
    registerWorker().catch(e => console.warn('Offline support unavailable', e))
    if (!await db.kv('seeded')) {
        try {
            const res = await fetch('guide.epub')
            if (res.ok) {
                await importFile(new File([await res.blob()], 'guide.epub', { type: 'application/epub+zip' }))
                await db.setKv('seeded', true)
            }
        } catch (e) { console.warn('Guide not added', e) }
    }
    const last = localStorage.getItem(LAST)
    await show('library')
    // iOS closes background apps without warning; reopen the page you were on
    if (last && await db.get('books', last)) await openBook(last)
}
start().catch(e => { console.error(e); toast('Dogear couldn’t start. Close it and open it again.') })
