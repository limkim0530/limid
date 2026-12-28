// @ts-check
/**
 * Builds the package for the stores and stops at the first thing that is not right:
 *
 *   pnpm release:package               the release itself
 *   pnpm release:package --rehearse    the same, but only reports what a release would still need
 *
 * To release: set the version in apps/extension/package.json, name it in CHANGELOG.md, commit, run this once, then push
 * the tag `v<version>`. The release workflow runs this again and attaches the package to a draft GitHub release. That
 * file is the one to test and to upload to every store.
 */
import { exec, execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { changelogSection } from './changelog.mjs'
import { readZip } from './read-zip.mjs'

/**
 * What keeps the current commit from being released.
 * @param {{ version: string, changelog: string, changes: string, tag?: string | undefined }} state `changes` as `git status --porcelain` prints them
 */
export function releaseProblems({ version, changelog, changes, tag }) {
    const problems = []
    if (changes.trim()) problems.push(`There are uncommitted changes:\n${changes.trimEnd()}`)
    const section = changelogSection(changelog, version)
    if (!section?.date) problems.push(`CHANGELOG.md needs the heading "## [${version}] - YYYY-MM-DD".`)
    else if (!section.body) problems.push(`CHANGELOG.md says nothing about ${version}.`)
    if (tag !== undefined && tag !== `v${version}`) problems.push(`The tag is ${tag}, but the version is ${version}.`)
    return problems
}

/**
 * How the package differs from the build that was checked.
 * @param {Map<string, Buffer>} packed @param {Map<string, Buffer>} built @param {string} version
 */
export function packageProblems(packed, built, version) {
    const problems = []
    for (const [file, content] of built) {
        const copy = packed.get(file)
        if (!copy) problems.push(`${file} is missing from the package.`)
        else if (!copy.equals(content)) problems.push(`${file} differs from the build.`)
    }
    for (const file of packed.keys()) {
        if (!built.has(file)) problems.push(`${file} does not belong into the package.`)
        if (/\.(?:gz|zip|tar|tgz|rar|7z|bz2|xz)$/i.test(file)) problems.push(`${file} is a nested compressed file and is rejected by Edge Add-ons.`)
    }
    const manifest = packed.get('manifest.json')
    const packedVersion = manifest && JSON.parse(manifest.toString('utf8')).version
    if (packedVersion !== version) problems.push(`The package has version ${packedVersion}, expected ${version}.`)
    return problems
}

/**
 * Runs commands at the same time, prints the output of each one when it ends, and returns those that failed.
 * @param {string[]} commands @param {string} cwd @param {(output: string) => void} [print]
 */
export async function runTogether(commands, cwd, print = console.log) {
    print(`\nRunning at the same time: ${commands.join(', ')}`)
    const failed = await Promise.all(commands.map((command) => /** @type {Promise<string | undefined>} */ (new Promise((resolve) => {
        exec(command, { cwd, maxBuffer: Infinity }, (error, stdout, stderr) => {
            print(`\n> ${command}\n${stdout}${stderr}`)
            resolve(error ? command : undefined)
        })
    }))))
    return failed.filter((command) => command !== undefined)
}

/** @param {string} directory Everything in the build except the reports for our own checks. */
function builtFiles(directory) {
    return new Map(readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .map((path) => /** @type {[string, Buffer]} */ ([relative(directory, path).replaceAll('\\', '/'), readFileSync(path)]))
        .filter(([file]) => !file.startsWith('build-meta/')))
}

async function main() {
    const { values: { rehearse, 'skip-check': skipCheck } } = parseArgs({ options: { rehearse: { type: 'boolean', default: false }, 'skip-check': { type: 'boolean', default: false } } })
    const root = fileURLToPath(new URL('..', import.meta.url))
    const output = join(root, 'apps/extension/.output')
    /** @param {string} command */
    const run = (command) => { console.log(`\n> ${command}`); execSync(command, { cwd: root, stdio: 'inherit' }) }
    /** @param {string} command */
    const ask = (command) => execSync(command, { cwd: root, encoding: 'utf8' }).trimEnd()
    /** @param {string[]} problems */
    const stop = (problems) => {
        console.error(`\nNo package was released:\n${problems.map((problem) => `- ${problem}`).join('\n')}`)
        process.exit(1)
    }

    const { version } = JSON.parse(readFileSync(join(root, 'apps/extension/package.json'), 'utf8'))
    const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
    const problems = releaseProblems({ version, changelog, changes: ask('git status --porcelain'), tag: process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : undefined })
    if (problems.length > 0 && !rehearse) stop(problems)

    // A tag fixes the data together with the code, so the catalog is only updated before it.
    if (process.env.CI) console.log('The model catalog stays as committed.')
    else {
        run(`node scripts/sync-catalog.mjs${rehearse ? ' --dry-run' : ''}`)
        if (!rehearse && ask('git status --porcelain')) stop(['The model catalog was updated. Read the report above, commit the change and run this again.'])
    }

    // The parts of `pnpm check` do not depend on each other. The small machines of the CI still take them one by one.
    if (skipCheck) console.log('Skipping pnpm check (--skip-check).')
    else if (process.env.CI) run('pnpm check')
    else {
        const failures = await runTogether(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts.check.split(' && '), root)
        if (failures.length > 0) stop(failures.map((command) => `"${command}" failed, see above.`))
    }
    // Builds and packs in one go, so the checks below see exactly what was packed.
    run('pnpm --filter @limid/extension zip')
    run('pnpm check:bundle')
    const file = join(output, `limid-${version}-chrome.zip`)
    const archive = readFileSync(file)
    const packed = readZip(archive)
    const differences = packageProblems(packed, builtFiles(join(output, 'chrome-mv3')), version)
    if (differences.length > 0) stop(differences)

    writeFileSync(join(output, 'release-notes.md'), `${(changelogSection(changelog, version) ?? changelogSection(changelog, 'Unreleased'))?.body ?? ''}\n`)
    console.log(`\n${rehearse ? 'Rehearsal of' : 'Limid'} ${version}, commit ${ask('git rev-parse HEAD')}
${file}
${packed.size} files, ${archive.length} bytes
SHA-256 ${createHash('sha256').update(archive).digest('hex')}`)
    if (problems.length > 0) console.warn(`\nBefore a release:\n${problems.map((problem) => `- ${problem}`).join('\n')}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
