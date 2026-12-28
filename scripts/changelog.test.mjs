import assert from 'node:assert/strict'
import test from 'node:test'
import { changelogSection } from './changelog.mjs'

const changelog = `# Changelog

## [Unreleased]

- Later

## [1.1.0] - 2027-01-20

### Added

- Second

## [1.0.0]

- First

[1.1.0]: https://example.com/compare
`

test('reads a section up to the next one, whatever the line ending', () => {
    for (const text of [changelog, changelog.replaceAll('\n', '\r\n')]) {
        assert.deepEqual(changelogSection(text, '1.1.0'), { date: '2027-01-20', body: '### Added\n\n- Second' })
        assert.deepEqual(changelogSection(text, 'Unreleased'), { date: undefined, body: '- Later' })
    }
})

test('leaves out the link list after the last section', () => {
    assert.deepEqual(changelogSection(changelog, '1.0.0'), { date: undefined, body: '- First' })
})

test('does not take one version for another', () => {
    assert.equal(changelogSection(changelog, '1.1'), undefined)
    assert.equal(changelogSection(changelog, '11.0.0'), undefined)
})
