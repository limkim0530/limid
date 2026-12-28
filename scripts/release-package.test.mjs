import assert from 'node:assert/strict'
import test from 'node:test'
import { crc32, deflateRawSync } from 'node:zlib'
import { readZip } from './read-zip.mjs'
import { packageProblems, releaseProblems, runTogether } from './release-package.mjs'

const changelog = '# Changelog\n\n## [1.0.0] - 2027-01-20\n\n- First\n\n## [0.9.0] - 2027-01-01\n'
const ready = { version: '1.0.0', changelog, changes: '' }

/** A small archive writer, so that the reader is tested against the format and not against itself. */
function zip(files, { comment = '', copies = 1 } = {}) {
    const locals = [], directory = []
    let offset = 0
    for (const [name, content, deflate] of Array.from({ length: copies }, () => files).flat()) {
        const data = deflate ? deflateRawSync(content) : content
        const path = Buffer.from(name)
        const common = Buffer.alloc(26)
        common.writeUInt16LE(20, 0)
        common.writeUInt16LE(deflate ? 8 : 0, 4)
        common.writeUInt32LE(crc32(content), 10)
        common.writeUInt32LE(data.length, 14)
        common.writeUInt32LE(content.length, 18)
        common.writeUInt16LE(path.length, 22)
        const extra = Buffer.from([1, 0, 2, 0, 7, 7])
        const localHeader = Buffer.from(common)
        localHeader.writeUInt16LE(extra.length, 24)
        const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), localHeader, path, extra, data])
        const rest = Buffer.alloc(14)
        rest.writeUInt32LE(offset, 10)
        directory.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, rest, path]))
        locals.push(local)
        offset += local.length
    }
    const entries = Buffer.concat(directory)
    const end = Buffer.alloc(18)
    end.writeUInt16LE(directory.length, 4)
    end.writeUInt16LE(directory.length, 6)
    end.writeUInt32LE(entries.length, 8)
    end.writeUInt32LE(offset, 12)
    end.writeUInt16LE(comment.length, 16)
    return Buffer.concat([...locals, entries, Buffer.from('PK\x05\x06', 'latin1'), end, Buffer.from(comment)])
}
const manifest = Buffer.from(JSON.stringify({ version: '1.0.0' }))
const script = Buffer.from('console.log("a")\n'.repeat(40))
const built = new Map([['manifest.json', manifest], ['chunks/a.js', script]])

test('a finished commit can be released, with or without its tag', () => {
    assert.deepEqual(releaseProblems(ready), [])
    assert.deepEqual(releaseProblems({ ...ready, tag: 'v1.0.0' }), [])
})

test('each missing condition is named', () => {
    assert.match(releaseProblems({ ...ready, changes: ' M package.json\n?? new.ts\n' }).join(), /uncommitted changes:\n M package\.json\n\?\? new\.ts$/)
    assert.match(releaseProblems({ ...ready, version: '1.1.0' }).join(), /needs the heading "## \[1\.1\.0\] - YYYY-MM-DD"/)
    assert.match(releaseProblems({ ...ready, changelog: changelog.replace(' - 2027-01-20', '') }).join(), /needs the heading/)
    assert.match(releaseProblems({ ...ready, version: '0.9.0' }).join(), /says nothing about 0\.9\.0/)
    assert.match(releaseProblems({ ...ready, tag: 'v1.0.1' }).join(), /tag is v1\.0\.1, but the version is 1\.0\.0/)
    assert.equal(releaseProblems({ version: '2.0.0', changelog, changes: ' M a', tag: 'v1' }).length, 3)
})

test('reads stored and deflated files of an archive, also behind a comment', () => {
    for (const comment of ['', 'note']) {
        const files = readZip(zip([['manifest.json', manifest, false], ['chunks/', Buffer.alloc(0), false], ['chunks/a.js', script, true]], { comment }))
        assert.deepEqual(files, built)
    }
    assert.throws(() => readZip(Buffer.from('not an archive')), /Not a ZIP archive/)
    assert.throws(() => readZip(zip([['manifest.json', manifest, false]], { copies: 2 })), /twice/)
})

test('the package has to equal the checked build', () => {
    assert.deepEqual(packageProblems(new Map(built), built, '1.0.0'), [])
    assert.deepEqual(packageProblems(new Map([['manifest.json', manifest]]), built, '1.0.0'), ['chunks/a.js is missing from the package.'])
    assert.deepEqual(packageProblems(new Map([...built, ['chunks/a.js', Buffer.from('other')]]), built, '1.0.0'), ['chunks/a.js differs from the build.'])
    assert.deepEqual(packageProblems(new Map([...built, ['build-meta/content.json', script]]), built, '1.0.0'), ['build-meta/content.json does not belong into the package.'])
    assert.deepEqual(packageProblems(new Map([...built, ['ocr/eng.traineddata.gz', script]]), new Map([...built, ['ocr/eng.traineddata.gz', script]]), '1.0.0'), ['ocr/eng.traineddata.gz is a nested compressed file and is rejected by Edge Add-ons.'])
    assert.deepEqual(packageProblems(new Map(built), built, '1.0.1'), ['The package has version 1.0.0, expected 1.0.1.'])
})

test('checks run together, and every failed one is named', async () => {
    const printed = []
    const good = 'node -e "console.log(1 + 1)"', bad = 'node -e "console.error(3 + 4); process.exit(2)"'
    assert.deepEqual(await runTogether([bad, good, 'limid-no-such-command'], process.cwd(), (output) => printed.push(output)), [bad, 'limid-no-such-command'])
    assert.ok(printed.includes(`\n> ${good}\n2\n`))
    assert.ok(printed.includes(`\n> ${bad}\n7\n`))
    assert.deepEqual(await runTogether([good], process.cwd(), () => undefined), [])
})
