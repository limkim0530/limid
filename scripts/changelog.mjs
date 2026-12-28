// @ts-check
/**
 * One section of CHANGELOG.md: `## [1.2.0] - 2026-12-27`, or `## [Unreleased]` without a date.
 * @param {string} changelog @param {string} version
 * @returns {{ date: string | undefined, body: string } | undefined}
 */
export function changelogSection(changelog, version) {
    const lines = changelog.replace(/\r\n?/g, '\n').split('\n')
    const start = lines.findIndex((line) => line.startsWith(`## [${version}]`))
    if (start < 0) return undefined
    const end = lines.findIndex((line, index) => index > start && (line.startsWith('## ') || /^\[[^\]]+\]: /.test(line)))
    return {
        date: /^## \[[^\]]+\] - (\d{4}-\d{2}-\d{2})$/.exec(/** @type {string} */ (lines[start]).trimEnd())?.[1],
        body: lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim(),
    }
}
