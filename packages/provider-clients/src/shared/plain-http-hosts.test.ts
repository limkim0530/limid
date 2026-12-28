import { describe, expect, it } from 'vitest'
import { isLoopbackHost, isPlainHttpAllowedHost, isUnencryptedAddress } from './plain-http-hosts'

describe('isPlainHttpAllowedHost', () => {
    it.each([
        'localhost',
        '127.0.0.1',
        '10.0.0.1',
        '10.255.255.255',
        '172.16.0.1',
        '172.31.255.1',
        '192.168.1.20',
        '169.254.1.1',
        '100.64.0.1',
        '100.127.255.254',
        'nas',
        'NAS',
        'nas.local',
        'ollama.lan',
        'box.home.arpa',
        'gpu.corp.internal',
    ])('allows %s', (host) => {
        expect(isPlainHttpAllowedHost(host)).toBe(true)
    })

    it.each([
        '172.15.0.1',
        '172.32.0.1',
        '192.169.0.1',
        '100.63.255.255',
        '100.128.0.1',
        '8.8.8.8',
        '127.0.0.2',
        'nas.example.com',
        'example.com',
        '.local',
        '[::1]',
        '[fd00::1]',
        '::1',
        '010.0.0.1',
        '192.168.1',
        '192.168.1.256',
        '0xc0.168.1.1',
        '3232235777',
        '',
    ])('rejects %s', (host) => {
        expect(isPlainHttpAllowedHost(host)).toBe(false)
    })
})

describe('isLoopbackHost', () => {
    it('only loopback names count', () => {
        expect(isLoopbackHost('localhost')).toBe(true)
        expect(isLoopbackHost('127.0.0.1')).toBe(true)
        expect(isLoopbackHost('192.168.1.2')).toBe(false)
        expect(isLoopbackHost('[::1]')).toBe(false)
    })
})

describe('isUnencryptedAddress', () => {
    it.each(['http://192.168.1.20:11434/v1', ' HTTP://NAS.local/dav ', 'http://100.64.0.1'])('is true for %s', (address) => { expect(isUnencryptedAddress(address)).toBe(true) })
    // The last ones cannot be used at all, or are not finished yet.
    it.each(['http://localhost:11434', 'http://127.0.0.1/', 'https://192.168.1.20', 'http://api.example.com', 'http://', 'nas.local', ''])('is false for "%s"', (address) => { expect(isUnencryptedAddress(address)).toBe(false) })
})
