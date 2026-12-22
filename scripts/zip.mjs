// Minimal deterministic ZIP writer (enough for EPUB and CBZ test files).
import { deflateRawSync, crc32 } from 'node:zlib'

// 2026-01-01 00:00:00 in MS-DOS format, so output never depends on the clock
const DOS_TIME = 0
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1

export const makeZip = entries => {
    const locals = []
    const central = []
    let offset = 0
    for (const { name, data, store } of entries) {
        const nameBytes = Buffer.from(name, 'utf8')
        const raw = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
        // EPUB requires `mimetype` to be stored uncompressed
        const stored = store || name === 'mimetype'
        const body = stored ? raw : deflateRawSync(raw, { level: 9 })
        const crc = crc32(raw)
        const flags = /^[\x20-\x7e]*$/.test(name) ? 0 : 0x800

        // fields shared by the local and central headers
        const common = Buffer.alloc(26)
        common.writeUInt16LE(20, 0) // version needed
        common.writeUInt16LE(flags, 2)
        common.writeUInt16LE(stored ? 0 : 8, 4)
        common.writeUInt16LE(DOS_TIME, 6)
        common.writeUInt16LE(DOS_DATE, 8)
        common.writeUInt32LE(crc, 10)
        common.writeUInt32LE(body.length, 14)
        common.writeUInt32LE(raw.length, 18)
        common.writeUInt16LE(nameBytes.length, 22)

        const local = Buffer.alloc(4)
        local.writeUInt32LE(0x04034b50)
        locals.push(local, common, nameBytes, body)

        const head = Buffer.alloc(6)
        head.writeUInt32LE(0x02014b50, 0)
        head.writeUInt16LE(20, 4) // version made by
        const tail = Buffer.alloc(14)
        tail.writeUInt32LE(offset, 10)
        central.push(head, common, tail, nameBytes)

        offset += 30 + nameBytes.length + body.length
    }
    const directory = Buffer.concat(central)
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(entries.length, 8)
    end.writeUInt16LE(entries.length, 10)
    end.writeUInt32LE(directory.length, 12)
    end.writeUInt32LE(offset, 16)
    return Buffer.concat([...locals, directory, end])
}
