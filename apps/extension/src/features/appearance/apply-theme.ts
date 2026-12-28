import type { Theme } from '@limid/contracts'

/**
 * Theme attribute for every surface. `light` and `dark` set `data-theme`;
 * `system` removes it so the stylesheet's `prefers-color-scheme` fallback
 * decides. Documents put it on `<html>`, Shadow surfaces on their host element.
 * No `matchMedia` listening: the browser re-evaluates the media query itself
 * when the system changes.
 *
 * `THEMES` is mirrored here so the kernel imports only types from contracts;
 * a test asserts both lists agree.
 */
const THEMES: readonly Theme[] = ['system', 'light', 'dark']

export function isTheme(value: unknown): value is Theme {
    return typeof value === 'string' && (THEMES as readonly string[]).includes(value)
}

export function applyTheme(target: Element, theme: Theme): void {
    if (theme === 'system') target.removeAttribute('data-theme')
    else target.setAttribute('data-theme', theme)
}
