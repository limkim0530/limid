const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1'])

const LAN_SUFFIXES = ['.local', '.lan', '.home.arpa', '.internal']

/** [first octet, second-octet min, second-octet max] for private / link-local / CGNAT IPv4 ranges. */
const PRIVATE_IPV4_RANGES: readonly (readonly [number, number, number])[] = [
    [10, 0, 255], // 10.0.0.0/8
    [172, 16, 31], // 172.16.0.0/12
    [192, 168, 168], // 192.168.0.0/16
    [169, 254, 254], // 169.254.0.0/16 link-local
    [100, 64, 127], // 100.64.0.0/10 CGNAT (Tailscale and similar)
]

/** True for loopback hosts only; these never get the plain-http warning. */
export function isLoopbackHost(hostname: string): boolean {
    return LOOPBACK_HOSTS.has(hostname.toLowerCase())
}

/**
 * Hosts that may be reached over plain http: loopback, private IPv4, CGNAT and
 * local-network names. Guards against typos only — a LAN name can resolve
 * anywhere; the real boundary is the per-origin permission grant.
 * IPv6 literals are never allowed.
 */
export function isPlainHttpAllowedHost(hostname: string): boolean {
    const host = hostname.toLowerCase()
    if (LOOPBACK_HOSTS.has(host)) return true
    if (host.startsWith('[') || host.includes(':')) return false
    const octets = parseDottedDecimalIpv4(host)
    if (octets) {
        const [a, b] = octets
        return PRIVATE_IPV4_RANGES.some(([first, min, max]) => a === first && b >= min && b <= max)
    }
    if (/^[\d.]+$/.test(host)) return false
    if (!/^[a-z0-9.-]+$/.test(host)) return false
    if (!host.includes('.')) return host.length > 0
    return LAN_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length)
}

/** Plain http to another device of the local network: what is sent there travels unencrypted. Half-typed addresses are not. */
export function isUnencryptedAddress(address: string): boolean {
    let url: URL
    try {
        url = new URL(address.trim())
    } catch {
        return false
    }
    return url.protocol === 'http:' && !isLoopbackHost(url.hostname) && isPlainHttpAllowedHost(url.hostname)
}

function parseDottedDecimalIpv4(host: string): [number, number, number, number] | undefined {
    const parts = host.split('.')
    if (parts.length !== 4) return undefined
    const octets: number[] = []
    for (const part of parts) {
        if (!/^(0|[1-9]\d{0,2})$/.test(part)) return undefined
        const value = Number(part)
        if (value > 255) return undefined
        octets.push(value)
    }
    return octets as [number, number, number, number]
}
