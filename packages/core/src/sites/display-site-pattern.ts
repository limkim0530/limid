/** RFC 3492 decoding for display only; URL re-encoding verifies the result. No Node or DOM dependencies. */
declare const URL: new (url: string) => { hostname: string }

function decodeLabel(label: string): string {
    if (!label.startsWith('xn--')) return label
    const input = label.slice(4)
    const output: number[] = []
    const delimiter = input.lastIndexOf('-')
    let position = delimiter < 0 ? 0 : delimiter + 1
    if (delimiter >= 0) for (const char of input.slice(0, delimiter)) output.push(char.codePointAt(0) ?? 0)
    let n = 128
    let index = 0
    let bias = 72
    while (position < input.length) {
        const old = index
        let weight = 1
        for (let k = 36; ; k += 36) {
            const code = input.charCodeAt(position++)
            const digit = code >= 97 && code <= 122 ? code - 97 : code >= 48 && code <= 57 ? code - 22 : 36
            if (digit >= 36 || !Number.isSafeInteger(index + digit * weight)) throw new Error('Invalid IDN')
            index += digit * weight
            const threshold = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias
            if (digit < threshold) break
            weight *= 36 - threshold
            if (!Number.isSafeInteger(weight)) throw new Error('Invalid IDN')
        }
        const length = output.length + 1
        let delta = Math.floor((index - old) / (old === 0 ? 700 : 2))
        delta += Math.floor(delta / length)
        let k = 0
        while (delta > 455) { delta = Math.floor(delta / 35); k += 36 }
        bias = k + Math.floor(36 * delta / (delta + 38))
        n += Math.floor(index / length)
        index %= length
        if (n > 0x10ffff || n >= 0xd800 && n <= 0xdfff) throw new Error('Invalid IDN')
        output.splice(index++, 0, n)
    }
    return String.fromCodePoint(...output)
}

export function displaySitePattern(pattern: string): string {
    if (pattern.length > 1_024) return pattern
    const slash = pattern.indexOf('/')
    const host = slash < 0 ? pattern : pattern.slice(0, slash)
    if (!host.includes('xn--')) return pattern
    try {
        const decoded = host.split('.').map(decodeLabel).join('.')
        if (/[\p{C}\p{Z}]/u.test(decoded) || new URL('https://' + decoded).hostname !== host) return pattern
        return decoded + (slash < 0 ? '' : pattern.slice(slash))
    } catch { return pattern }
}
