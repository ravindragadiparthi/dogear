// Small DOM helpers. All text goes through textContent, never innerHTML,
// because titles, chapter names and notes come from untrusted files.
export const $ = (sel, root = document) => root.querySelector(sel)

export const h = (tag, props = {}, ...children) => {
    const el = document.createElement(tag)
    for (const [k, v] of Object.entries(props ?? {})) {
        if (v == null || v === false) continue
        if (k === 'class') el.className = v
        else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x)
        else if (k === 'dataset') Object.assign(el.dataset, v)
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
        else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden') el[k] = v
        else el.setAttribute(k, v === true ? '' : v)
    }
    if (tag === 'button' && !props?.type) el.type = 'button'
    el.append(...children.flat(Infinity).filter(x => x != null && x !== false))
    return el
}

const ICONS = {
    back: 'M15 5l-7 7 7 7',
    search: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM15.5 15.5L20 20',
    list: 'M4 6h16M4 12h16M4 18h10',
    speak: 'M4 10v4h4l5 4V6L8 10zM16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    plus: 'M12 5v14M5 12h14',
    close: 'M6 6l12 12M18 6L6 18',
    play: 'M8 5l11 7-11 7z',
    pause: 'M8 5v14M16 5v14',
    prev: 'M18 6l-8 6 8 6zM6 6v12',
    next: 'M6 6l8 6-8 6zM18 6v12',
}
export const icon = name => {
    const NS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(NS, 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    svg.classList.add('icon', `icon-${name}`)
    const path = document.createElementNS(NS, 'path')
    path.setAttribute('d', ICONS[name])
    svg.append(path)
    return svg
}
export const iconButton = (name, label, onclick, props = {}) =>
    h('button', { class: 'icon-button', 'aria-label': label, title: label, onclick, ...props }, icon(name))

let toastTimer
export const hideToast = () => $('#toast').classList.remove('show')
export const toast = (text, action) => {
    const el = $('#toast')
    clearTimeout(toastTimer)
    // a modal dialog hides everything outside it, so show the message inside it
    const host = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body
    if (el.parentNode !== host) host.append(el)
    el.replaceChildren(h('span', {}, text), action
        ? h('button', { onclick: () => { el.classList.remove('show'); action.run() } }, action.label) : '')
    el.classList.add('show')
    toastTimer = setTimeout(() => el.classList.remove('show'), action ? 12000 : 3500)
}

// Bottom sheet on a native <dialog>: focus trap and Escape come for free.
export const sheet = (title, content, { className = '', onclose } = {}) => {
    const dialog = h('dialog', { class: `sheet ${className}`, 'aria-label': title })
    const close = () => dialog.open && dialog.close()
    dialog.append(
        h('header', { class: 'sheet-head' }, h('h2', {}, title), iconButton('close', 'Close', close)),
        h('div', { class: 'sheet-body' }, content))
    dialog.addEventListener('click', e => { if (e.target === dialog) close() })
    dialog.addEventListener('close', () => {
        const message = $('#toast', dialog)
        if (message) document.body.append(message)
        dialog.remove()
        onclose?.()
    })
    document.body.append(dialog)
    hideToast()
    // focus the sheet itself, so no button looks pre-selected
    dialog.tabIndex = -1
    dialog.autofocus = true
    dialog.showModal()
    return { dialog, close, body: $('.sheet-body', dialog) }
}

export const confirmSheet = (title, message, actions) => new Promise(resolve => {
    let result = null
    const s = sheet(title, [
        h('p', {}, message),
        h('div', { class: 'stack' }, actions.map(({ label, value, danger }) => h('button', {
            class: `button wide ${danger ? 'danger' : ''}`,
            onclick: () => { result = value; s.close() },
        }, label)),
        h('button', { class: 'button wide quiet', onclick: () => s.close() }, 'Cancel')),
    ], { onclose: () => resolve(result) })
})

export const promptSheet = (title, label, value = '', { multiline, save = 'Save' } = {}) => new Promise(resolve => {
    let result = null
    const input = h(multiline ? 'textarea' : 'input', { id: 'prompt-input', rows: 5, value, autocomplete: 'off' })
    const s = sheet(title, h('form', {
        class: 'stack',
        onsubmit: e => { e.preventDefault(); result = input.value.trim(); s.close() },
    }, h('label', { for: 'prompt-input' }, label), input,
    h('button', { class: 'button wide', type: 'submit' }, save)), { onclose: () => resolve(result) })
    input.focus()
})

export const debounce = (f, ms) => {
    let t
    return (...args) => { clearTimeout(t); t = setTimeout(() => f(...args), ms) }
}
export const percent = x => `${Math.floor(Math.max(0, Math.min(1, x || 0)) * 100)}%`
export const duration = secs => {
    const mins = Math.round(secs / 60)
    if (mins < 1) return 'less than a minute'
    if (mins < 60) return `${mins} min`
    const m = mins % 60
    return `${Math.floor(mins / 60)} h${m ? ` ${m} min` : ''}`
}
export const dayKey = (d = new Date()) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// Hand a file to the person: the share sheet on iOS, a download elsewhere.
export const saveFile = async (name, text, type) => {
    const file = new File([text], name, { type })
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file] }) }
        catch (e) { if (e.name !== 'AbortError') throw e; return false }
        return true
    }
    const url = URL.createObjectURL(file)
    h('a', { href: url, download: name }).click()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
    return true
}
