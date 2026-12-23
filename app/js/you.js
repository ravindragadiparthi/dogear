import * as db from './db.js'
import { settings, saveSettings, cleanSettings, COLORS } from './settings.js'
import { h, dayKey, duration, saveFile, toast, $ } from './util.js'
import { isInstalled } from './library.js'

const root = $('#you')
const daysAgo = n => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() - n); return d }

const readingDays = async () => new Map((await db.all('kv')).filter(r => r.key.startsWith('day:')).map(r => [r.key.slice(4), r.value]))
const streakOf = days => {
    // a day counts from one minute; today not being read yet doesn't break it
    const read = n => (days.get(dayKey(daysAgo(n))) ?? 0) >= 60
    let n = read(0) ? 0 : 1, count = 0
    while (read(n)) { count++; n++ }
    return count
}

export const renderYou = async rerender => {
    const [days, books, estimate, persisted] = await Promise.all([readingDays(), db.all('books'),
        navigator.storage?.estimate?.().catch(() => null), navigator.storage?.persisted?.().catch(() => false)])
    const today = days.get(dayKey()) ?? 0
    const week = Array.from({ length: 7 }, (_, i) => daysAgo(6 - i)).map(d => ({ d, secs: days.get(dayKey(d)) ?? 0 }))
    const goal = settings.goal * 60
    const top = Math.max(goal, ...week.map(w => w.secs))
    const streak = streakOf(days)
    const offline = !!navigator.serviceWorker?.controller
    const fact = (term, value) => h('div', {}, h('dt', {}, term), h('dd', {}, value))
    root.replaceChildren(
        h('header', { class: 'screen-head' }, h('h1', {}, 'You')),
        h('section', { class: 'panel' },
            h('h2', {}, today >= goal ? `You’ve met today’s goal, with ${duration(today)} read` : today < 30 ? `${settings.goal} minutes to read today` : `${duration(today)} read today, ${duration(goal - today)} to go`),
            h('div', { class: 'week', role: 'img', 'aria-label': week.map(w => `${w.d.toLocaleDateString(undefined, { weekday: 'long' })}: ${w.secs < 30 ? 'none' : duration(w.secs)}`).join(', ') },
                h('i', { class: 'goal-line', style: { '--h': goal / top } }),
                week.map(w => h('div', { class: w.secs >= goal ? 'met' : '' }, h('i', { style: { '--h': w.secs / top } }), h('span', {}, w.d.toLocaleDateString(undefined, { weekday: 'short' }))))),
            h('label', { class: 'field' }, h('span', {}, 'Daily goal'), h('select', { onchange: async e => { await saveSettings({ goal: +e.target.value }); rerender() } },
                [...new Set([5, 10, 15, 20, 30, 45, 60, 90, 120, settings.goal])].sort((a, b) => a - b).map(n => h('option', { value: n, selected: n === settings.goal }, `${n} minutes`)))),
            h('dl', { class: 'facts' },
                fact('Current streak', `${streak} ${streak === 1 ? 'day' : 'days'}`),
                fact('Books finished', String(books.filter(b => b.finished).length)),
                fact('Total reading time', duration([...days.values()].reduce((a, b) => a + b, 0))))),
        h('section', { class: 'panel' }, h('h2', {}, 'Back up notes and progress'),
            h('p', {}, 'Saves your highlights, notes, bookmarks, reading places and settings to one file. Books aren’t included, so keep the original files. After restoring, add a book again and it opens where you left off.'),
            h('div', { class: 'row' }, h('button', { class: 'button primary', onclick: backup }, 'Back up'),
                h('button', { class: 'button', onclick: () => restore(rerender) }, 'Restore from a file'))),
        h('section', { class: 'panel' }, h('h2', {}, 'This device'),
            h('dl', { class: 'facts' },
                fact('Works without internet', offline ? 'Yes, ready' : 'Not yet: reopen Dogear once while online'),
                fact('On the Home Screen', isInstalled() ? 'Yes' : 'No, running in a browser'),
                fact('Storage used', estimate?.usage != null ? `${(estimate.usage / 1048576).toFixed(0)} MB` : 'Unknown'),
                fact('Protected from automatic clean-up', persisted ? 'Yes' : 'Not confirmed')),
            persisted ? '' : h('p', { class: 'hint' }, 'The system may clear books from apps that go unused for a long time. Keep a backup.'),
            h('p', { class: 'hint' }, 'Your books and notes stay on this device. Dogear has no account, no tracking and no server.')))
}

const backup = async () => {
    const [books, marks, rows] = await Promise.all([db.all('books'), db.all('marks'), db.all('kv')])
    const kept = rows.filter(r => r.key.startsWith('kept:')).map(r => r.value)
    const data = {
        app: 'dogear', version: 1, saved: new Date().toISOString(), settings,
        books: [...books, ...kept], marks,
        days: Object.fromEntries(rows.filter(r => r.key.startsWith('day:')).map(r => [r.key.slice(4), Math.round(r.value)])),
    }
    try { if (await saveFile(`dogear-backup-${dayKey()}.json`, JSON.stringify(data), 'application/json')) toast('Backup saved') }
    catch (e) { console.error(e); toast('The backup couldn’t be saved') }
}

// A backup is a file like any other, so check every field before storing it.
const str = (x, max = 500) => typeof x === 'string' ? x.slice(0, max) : ''
const num = (x, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isFinite(x) ? Math.max(min, Math.min(max, x)) : min
const isId = x => typeof x === 'string' && /^[\w-]{8,64}$/.test(x)
const cfiOf = x => typeof x === 'string' && /^epubcfi\(.*\)$/.test(x) ? x.slice(0, 4000) : null

export const applyBackup = async text => {
    let data
    try { data = JSON.parse(text) } catch { data = null }
    if (data?.app !== 'dogear' || data.version !== 1 || !Array.isArray(data.marks) || !Array.isArray(data.books))
        throw new Error('That isn’t a Dogear backup file')
    let count = 0
    for (const m of data.marks) {
        if (!isId(m?.id) || !isId(m.bookId) || !cfiOf(m.cfi) || !['bookmark', 'highlight'].includes(m.type)) continue
        await db.put('marks', {
            id: m.id, bookId: m.bookId, type: m.type, cfi: cfiOf(m.cfi), index: num(m.index), text: str(m.text, 5000), note: str(m.note, 20000),
            color: Object.hasOwn(COLORS, m.color) ? m.color : 'yellow', chapter: str(m.chapter), fraction: num(m.fraction, 0, 1), created: num(m.created),
            mode: ['text', 'pages', 'old'].includes(m.mode) ? m.mode : m.mode === '' ? '' : undefined, bookTitle: str(m.bookTitle) || 'Untitled', author: str(m.author),
        })
        count++
    }
    for (const b of data.books) {
        if (!isId(b?.id)) continue
        const place = {
            progress: num(b.progress, 0, 1), cfi: cfiOf(b.cfi), cfiMode: ['text', 'pages'].includes(b.cfiMode) ? b.cfiMode : undefined, openedAt: num(b.openedAt), finished: b.finished === true,
            readSecs: num(b.readSecs), chapter: str(b.chapter), locTotal: num(b.locTotal),
            collections: (Array.isArray(b.collections) ? b.collections : []).filter(c => typeof c === 'string').map(c => c.slice(0, 40)),
        }
        const mine = await db.get('books', b.id)
        // never move a book back to an older place than the one on this device
        if (mine) { if (place.openedAt > mine.openedAt) await db.put('books', { ...mine, ...place }) }
        else await db.setKv(`kept:${b.id}`, place)
    }
    for (const [day, secs] of Object.entries(data.days ?? {}))
        if (/^\d{4}-\d\d-\d\d$/.test(day)) await db.patch('kv', `day:${day}`, row => ({ key: `day:${day}`, value: Math.max(row?.value ?? 0, num(secs, 0, 86400)) }))
    await saveSettings(cleanSettings(data.settings))
    return count
}
const restore = rerender => {
    const input = h('input', { type: 'file' })
    input.onchange = async () => {
        if (!input.files[0]) return
        try { toast(`Restored ${await applyBackup(await input.files[0].text())} highlights and bookmarks`); rerender() }
        catch (e) { toast(e.message) }
    }
    input.click()
}
