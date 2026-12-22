// crypto.subtle and randomUUID are missing on plain http:// addresses (such as a
// Wi-Fi preview), so both have fallbacks that give the same kind of result.
const K = [], H0 = []
for (let n = 2; K.length < 64; n++) {
    let prime = true
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break }
    if (!prime) continue
    const frac = x => ((x - Math.floor(x)) * 2 ** 32) | 0
    if (H0.length < 8) H0.push(frac(Math.sqrt(n)))
    K.push(frac(Math.cbrt(n)))
}
export const sha256js = buffer => {
    const src = new Uint8Array(buffer), length = src.length
    const total = Math.ceil((length + 9) / 64) * 64
    const tail = new Uint8Array(total - Math.floor(length / 64) * 64)
    const tailAt = total - tail.length
    tail.set(src.subarray(tailAt))
    tail[length - tailAt] = 0x80
    const tv = new DataView(tail.buffer)
    tv.setUint32(tail.length - 8, Math.floor(length / 2 ** 29))
    tv.setUint32(tail.length - 4, (length << 3) >>> 0)
    const sv = new DataView(src.buffer, src.byteOffset, length)
    const h = Int32Array.from(H0), w = new Int32Array(64)
    const rot = (x, n) => x >>> n | x << 32 - n
    for (let at = 0; at < total; at += 64) {
        const [view, base] = at < tailAt ? [sv, at] : [tv, at - tailAt]
        for (let i = 0; i < 16; i++) w[i] = view.getInt32(base + i * 4)
        for (let i = 16; i < 64; i++) {
            const a = w[i - 15], b = w[i - 2]
            w[i] = w[i - 16] + w[i - 7] + (rot(a, 7) ^ rot(a, 18) ^ a >>> 3) + (rot(b, 17) ^ rot(b, 19) ^ b >>> 10)
        }
        let [a, b, c, d, e, f, g, k] = h
        for (let i = 0; i < 64; i++) {
            const t1 = k + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + (e & f ^ ~e & g) + K[i] + w[i] | 0
            const t2 = (rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + (a & b ^ a & c ^ b & c) | 0
            k = g; g = f; f = e; e = d + t1 | 0; d = c; c = b; b = a; a = t1 + t2 | 0
        }
        ;[a, b, c, d, e, f, g, k].forEach((x, i) => { h[i] += x })
    }
    const out = new DataView(new ArrayBuffer(32))
    h.forEach((x, i) => out.setInt32(i * 4, x))
    return out.buffer
}
export const sha256 = async buffer => globalThis.crypto?.subtle ? crypto.subtle.digest('SHA-256', buffer) : sha256js(buffer)
export const newId = () => crypto.randomUUID?.()
    ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
