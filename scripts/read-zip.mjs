// @ts-check
import { inflateRawSync } from 'node:zlib'

/**
 * The files of a ZIP archive, read through its central directory. Handles what browser extensions use: stored and
 * deflated entries without encryption or ZIP64.
 * @param {Buffer} archive @returns {Map<string, Buffer>}
 */
export function readZip(archive) {
    const end = archive.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
    if (end < 0) throw Error('Not a ZIP archive.')
    /** @type {Map<string, Buffer>} */
    const files = new Map()
    let entry = archive.readUInt32LE(end + 16)
    for (let left = archive.readUInt16LE(end + 10); left > 0; left -= 1) {
        if (archive.readUInt32LE(entry) !== 0x02014b50) throw Error('The ZIP directory is damaged.')
        const method = archive.readUInt16LE(entry + 10)
        const size = archive.readUInt32LE(entry + 20)
        const nameEnd = entry + 46 + archive.readUInt16LE(entry + 28)
        const name = archive.toString('utf8', entry + 46, nameEnd)
        const local = archive.readUInt32LE(entry + 42)
        const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28)
        const data = archive.subarray(start, start + size)
        if (method !== 0 && method !== 8) throw Error(`${name} uses the unsupported compression method ${method}.`)
        if (files.has(name)) throw Error(`${name} is in the archive twice.`)
        if (!name.endsWith('/')) files.set(name, method === 8 ? inflateRawSync(data) : data)
        entry = nameEnd + archive.readUInt16LE(entry + 30) + archive.readUInt16LE(entry + 32)
    }
    return files
}
