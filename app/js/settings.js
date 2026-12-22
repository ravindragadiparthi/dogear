import { kv, setKv } from './db.js'

export const THEMES = {
    white: { label: 'White', bg: '#FFFFFF', fg: '#14171F', link: '#1F4FA8' },
    sepia: { label: 'Sepia', bg: '#EFE3CB', fg: '#3E3021', link: '#7A4315' },
    mist: { label: 'Mist', bg: '#D9E2DD', fg: '#1F2B27', link: '#1C5B63' },
    dusk: { label: 'Dusk', bg: '#2A3042', fg: '#D5DAE6', link: '#9DBBF5', dark: true },
    black: { label: 'Black', bg: '#000000', fg: '#B9BDC7', link: '#8FAEEB', dark: true },
}
export const FONTS = {
    literata: { label: 'Literata', css: 'Literata, Georgia, serif' },
    bitter: { label: 'Bitter', css: 'Bitter, Rockwell, serif' },
    atkinson: { label: 'Atkinson', css: 'Atkinson, system-ui, sans-serif' },
    dyslexic: { label: 'OpenDyslexic', css: 'OpenDyslexic, system-ui, sans-serif' },
    system: { label: 'San Francisco', css: 'system-ui, sans-serif' },
    book: { label: 'Book’s own', css: null },
}
export const SIZES = [14, 16, 18, 20, 22, 24, 27, 30, 34, 40, 48]
export const SPACINGS = { tight: 1.3, normal: 1.55, loose: 1.85 }
export const MARGINS = { narrow: 5, normal: 9, wide: 15 }
export const COLORS = {
    yellow: { label: 'Yellow', css: '#F5C518' },
    green: { label: 'Green', css: '#4FBF67' },
    blue: { label: 'Blue', css: '#4C9BF0' },
    pink: { label: 'Pink', css: '#F06CA8' },
}

const DEFAULTS = {
    theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dusk' : 'white',
    font: 'literata', size: 3, spacing: 'normal', margin: 'normal',
    justify: true, columns: 'auto', animate: true, scroll: false, dim: 0,
    color: false, colorFixed: true, // black and white like e-ink; PDFs and comics keep their colour
    footer: 'location', speechRate: 1, sort: 'recent', goal: 20,
    secsPerLoc: 4.5, // seconds per location; learned as you read
}
const has = (o, k) => Object.hasOwn(o, k)
const VALID = {
    theme: v => has(THEMES, v), font: v => has(FONTS, v),
    size: v => Number.isInteger(v) && v >= 0 && v < SIZES.length,
    spacing: v => has(SPACINGS, v), margin: v => has(MARGINS, v),
    justify: v => typeof v === 'boolean', animate: v => typeof v === 'boolean', scroll: v => typeof v === 'boolean',
    color: v => typeof v === 'boolean', colorFixed: v => typeof v === 'boolean',
    columns: v => ['auto', 'one'].includes(v),
    dim: v => v >= 0 && v <= 0.7, footer: v => ['location', 'chapter', 'book', 'none'].includes(v),
    speechRate: v => v >= 0.5 && v <= 3, sort: v => ['recent', 'title', 'author', 'added'].includes(v),
    goal: v => v >= 1 && v <= 600, secsPerLoc: v => v >= 0.5 && v <= 30,
}
export const cleanSettings = raw => Object.fromEntries(Object.entries(DEFAULTS)
    .map(([k, d]) => [k, raw && has(raw, k) && VALID[k](raw[k]) ? raw[k] : d]))

export let settings = { ...DEFAULTS }
export const loadSettings = async () => { settings = cleanSettings(await kv('settings')) }
export const saveSettings = changes => {
    settings = cleanSettings({ ...settings, ...changes })
    return setKv('settings', settings)
}
