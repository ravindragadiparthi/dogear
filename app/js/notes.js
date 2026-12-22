import * as db from './db.js'
import { COLORS } from './settings.js'
import { h, percent, saveFile, toast, $ } from './util.js'

const root = $('#notes')
let query = ''

const grouped = async () => {
    const marks = (await db.all('marks')).filter(m => m.type === 'highlight')
    const groups = new Map()
    for (const m of marks) {
        if (!groups.has(m.bookId)) groups.set(m.bookId, { id: m.bookId, title: m.bookTitle, author: m.author, marks: [], last: 0 })
        const g = groups.get(m.bookId)
        g.marks.push(m)
        g.last = Math.max(g.last, m.created)
    }
    for (const g of groups.values()) g.marks.sort((a, b) => a.fraction - b.fraction || a.created - b.created)
    return [...groups.values()].sort((a, b) => b.last - a.last)
}
const line = s => s.replace(/\s+/g, ' ').trim()
const toMarkdown = groups => groups.map(g => [`# ${line(g.title)}`, g.author && line(g.author), ...g.marks.map(m =>
    [`> ${line(m.text)}`, m.note, `${[m.chapter && line(m.chapter), percent(m.fraction)].filter(Boolean).join(', ')}`].filter(Boolean).join('\n\n'))]
    .filter(Boolean).join('\n\n')).join('\n\n---\n\n') + '\n'

const exportNotes = async (groups, name) => {
    try { await saveFile(`${name.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60) || 'notes'}.md`, toMarkdown(groups), 'text/markdown') }
    catch (e) { console.error(e); toast('The notes couldn’t be exported') }
}

export const renderNotes = async onopen => {
    const groups = await grouped()
    const owned = new Set((await db.all('books')).map(b => b.id))
    const list = h('div')
    const draw = () => {
        const q = query.toLocaleLowerCase()
        const shown = groups.map(g => ({ ...g, marks: g.marks.filter(m => !q || `${m.text} ${m.note} ${g.title}`.toLocaleLowerCase().includes(q)) })).filter(g => g.marks.length)
        list.replaceChildren(...shown.length ? shown.map(g => h('section', { class: 'note-group' },
            h('header', {}, h('div', {}, h('h2', {}, g.title), h('p', {}, g.author)),
                h('button', { class: 'button quiet', onclick: () => exportNotes([g], `${g.title} notes`) }, 'Export')),
            h('ul', { class: 'marks' }, g.marks.map(m => h('li', { style: { '--c': COLORS[m.color]?.css } },
                h('button', { class: 'mark-go', disabled: !owned.has(g.id), onclick: () => onopen(g.id, m.cfi) },
                    h('span', { class: 'mark-text' }, m.text), m.note && h('span', { class: 'note-text' }, m.note),
                    h('small', {}, [m.chapter, percent(m.fraction), !owned.has(g.id) && 'book not on this device'].filter(Boolean).join(', '))))))))
            : [h('p', { class: 'hint' }, `No notes match “${query}”.`)])
    }
    root.replaceChildren(
        h('header', { class: 'screen-head' }, h('h1', {}, 'Notes'),
            groups.length ? h('button', { class: 'button', onclick: () => exportNotes(groups, 'Dogear notes') }, 'Export all') : ''),
        groups.length ? h('input', { type: 'search', class: 'wide-search', 'aria-label': 'Search your notes', placeholder: 'Search highlights and notes', value: query, oninput: e => { query = e.target.value.trim(); draw() } }) : '',
        groups.length ? list : h('section', { class: 'empty' }, h('h2', {}, 'Nothing highlighted yet'),
            h('p', {}, 'Press and hold on a passage while you read, then pick a colour. Everything you mark, in every book, gathers here.')))
    if (groups.length) draw()
}
