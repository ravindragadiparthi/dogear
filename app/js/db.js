// Everything lives in IndexedDB on the device. Nothing is ever uploaded.
const STORES = {
    books: { keyPath: 'id' },
    files: { keyPath: 'id' },
    covers: { keyPath: 'id' },
    marks: { keyPath: 'id' },
    kv: { keyPath: 'key' },
}
let opening
const open = () => opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('dogear', 1)
    req.onupgradeneeded = () => {
        for (const [name, opts] of Object.entries(STORES)) {
            const store = req.result.createObjectStore(name, opts)
            if (name === 'marks') store.createIndex('bookId', 'bookId')
        }
    }
    req.onsuccess = () => {
        // iOS can drop the connection while the app is in the background
        req.result.onclose = () => opening = null
        req.result.onversionchange = () => { req.result.close(); opening = null }
        resolve(req.result)
    }
    req.onerror = () => { opening = null; reject(req.error) }
})

const run = async (stores, mode, f, retry = true) => {
    const db = await open()
    let tx
    try { tx = db.transaction(stores, mode) }
    catch (e) {
        if (!retry || e.name !== 'InvalidStateError') throw e
        opening = null
        return run(stores, mode, f, false)
    }
    return new Promise((resolve, reject) => {
        const req = f(tx)
        tx.oncomplete = () => resolve(req?.result)
        tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Storage error'))
    })
}

export const get = (store, id) => run([store], 'readonly', tx => tx.objectStore(store).get(id))
export const all = store => run([store], 'readonly', tx => tx.objectStore(store).getAll())
export const put = (store, value) => run([store], 'readwrite', tx => tx.objectStore(store).put(value))
export const del = (store, id) => run([store], 'readwrite', tx => tx.objectStore(store).delete(id))
export const marksOf = bookId => run(['marks'], 'readonly', tx => tx.objectStore('marks').index('bookId').getAll(bookId))

export const kv = async (key, fallback) => (await get('kv', key))?.value ?? fallback
export const setKv = (key, value) => put('kv', { key, value })

// Read-modify-write in one transaction so quick page turns can't lose updates.
export const patch = (store, id, f) => run([store], 'readwrite', tx => {
    const s = tx.objectStore(store)
    s.get(id).onsuccess = e => {
        const next = f(e.target.result)
        if (next) s.put(next)
    }
})

export const addBook = async (book, file, cover) => {
    // Bytes, not a Blob: WebKit can fail to store Blobs in IndexedDB.
    const data = await file.arrayBuffer()
    await run(['books', 'files', 'covers'], 'readwrite', tx => {
        tx.objectStore('books').put(book)
        tx.objectStore('files').put({ id: book.id, data })
        if (cover) tx.objectStore('covers').put({ id: book.id, ...cover })
    })
}
export const getFile = async book => {
    const row = await get('files', book.id)
    if (!row) throw new Error('The file for this book is missing.')
    return new File([row.data], book.fileName, { type: book.type || '' })
}
export const removeBook = async (id, withMarks) => {
    const marks = withMarks ? await marksOf(id) : []
    await run(['books', 'files', 'covers', 'marks', 'kv'], 'readwrite', tx => {
        if (!withMarks) tx.objectStore('books').get(id).onsuccess = e => {
            // remembered so adding the same file again picks up where you left off
            if (e.target.result) tx.objectStore('kv').put({ key: `kept:${id}`, value: e.target.result })
            tx.objectStore('books').delete(id)
        }
        else tx.objectStore('books').delete(id)
        tx.objectStore('files').delete(id)
        tx.objectStore('covers').delete(id)
        tx.objectStore('kv').delete(`text:${id}`)
        for (const m of marks) tx.objectStore('marks').delete(m.id)
    })
}
