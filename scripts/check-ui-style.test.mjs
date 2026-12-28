// @ts-check
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { checkCssSource, checkUiStyles, STYLE_GUIDE_PATH } from './check-ui-style.mjs'

const SAMPLE = 'apps/extension/src/features/example/sample.css'

describe('check-ui-style', () => {
    it('accepts valid design token values across all six rules', () => {
        const css = `
            .panel {
                border-radius: var(--ui-radius-md);
                box-shadow: var(--ui-shadow-popover);
                gap: var(--ui-space-2);
                row-gap: var(--ui-space-1);
                column-gap: 0;
                font-size: var(--ui-text-base);
                transition: background-color var(--ui-motion-fast), color var(--ui-motion-spring);
            }
            .tab { border-radius: var(--ui-radius-sm) var(--ui-radius-sm) 0 0; }
            .dot { border-radius: 50%; box-shadow: none; font-size: inherit; transition: none; }
            .inline { font-size: 0.92em; gap: var(--reading-tools-gap) var(--ui-space-2-5); transition: var(--btn-transition); }
            .relative { font-size: .85em; border-radius: inherit; }
        `
        assert.deepEqual(checkCssSource(css, SAMPLE), [])
    })

    it('rejects hardcoded border-radius, box-shadow, gap, font-size, and transition durations', () => {
        const css = [
            '.a { border-radius: 6px; }',
            '.b { border-radius: var(--ui-radius-sm) 4px; }',
            '.c { box-shadow: 0 4px 12px rgba(0, 0, 0, .15); }',
            '.d { gap: 8px; }',
            '.e { row-gap: 4px; column-gap: calc(8px * var(--ui-spacing-scale)); }',
            '.f { font-size: 13px; }',
            '.g { font-size: calc(12px * var(--ui-font-scale)); }',
            '.h { transition: background-color 120ms ease; }',
            '.i { transition: opacity .2s linear; }',
            '.j { transition-duration: 0.15s; }',
        ].join('\n')
        const violations = checkCssSource(css, SAMPLE)
        assert.equal(violations.length, 11)
        assert.deepEqual(
            violations.map((v) => [v.line, v.property]),
            [
                [1, 'border-radius'],
                [2, 'border-radius'],
                [3, 'box-shadow'],
                [4, 'gap'],
                [5, 'row-gap'],
                [5, 'column-gap'],
                [6, 'font-size'],
                [7, 'font-size'],
                [8, 'transition'],
                [9, 'transition'],
                [10, 'transition-duration'],
            ],
        )
        for (const violation of violations) {
            assert.match(violation.message, new RegExp(STYLE_GUIDE_PATH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        }
    })

    it('enforces token ownership outside tokens.css and surface.css', () => {
        const css = `
            :root {
                --ui-radius-md: 10px;
                --ui-space-2: 10px;
                --ui-text-base: 14px;
                --ui-weight-medium: 550;
                --ui-shadow-sm: none;
                --ui-motion-fast: 100ms ease;
                --ui-glass-surface: rgba(255, 255, 255, .9);
                --ui-ambient-bg: #fff;
            }
        `
        const sampleViolations = checkCssSource(css, SAMPLE)
        assert.equal(sampleViolations.length, 8)

        // surface.css may define --ui-glass-* and --ui-ambient-bg, but not core scale tokens
        const surfaceViolations = checkCssSource(css, 'apps/extension/src/features/translation/surface.css')
        assert.equal(surfaceViolations.length, 6)
        assert.ok(surfaceViolations.every((v) => !v.property.startsWith('--ui-glass-') && v.property !== '--ui-ambient-bg'))

        // Exempt files pass unconditionally
        assert.deepEqual(checkCssSource(css, 'apps/extension/src/ui/tokens.css'), [])
        assert.deepEqual(checkCssSource(css, 'apps/extension/src/ui/palette.css'), [])
        assert.deepEqual(checkCssSource('.t { border-radius: 999px; }', 'apps/extension/src/features/selection/trigger.css'), [])
    })

    it('honors ui-style-allow comments with a concrete reason and rejects empty ones', () => {
        const allowed = `
            .crop { box-shadow: 0 0 0 200vmax #0f172a59; /* ui-style-allow: fullscreen crop dimming backdrop */ }
            /* ui-style-allow: slider hover halo */
            .thumb { box-shadow: 0 0 0 5px rgba(37, 99, 235, .16); }
        `
        assert.deepEqual(checkCssSource(allowed, SAMPLE), [])

        const missingReason = `
            .bad1 { box-shadow: 0 1px 2px #000; /* ui-style-allow */ }
            /* ui-style-allow:   */
            .bad2 { border-radius: 6px; }
        `
        const violations = checkCssSource(missingReason, SAMPLE)
        assert.deepEqual(
            violations.map((v) => v.property),
            ['ui-style-allow', 'ui-style-allow', 'box-shadow', 'border-radius'],
        )
    })

    it('passes on the real repository stylesheets', () => {
        const violations = checkUiStyles(process.cwd())
        assert.deepEqual(violations, [])
    })
})
