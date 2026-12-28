export const HIGHLIGHT_NAME = 'limid-saved-word'
/** The light accent of `ui/palette.css` (locked by a test); mixed with the text color it also works on dark pages. */
export const DEFAULT_ACCENT = '#2563eb'

/**
 * Same signs as word lookup on hover: an underline and a light tint. The page keeps its text color, and the underline
 * takes part of it, so the mark stays visible on light and dark pages without knowing the background. The line does not
 * leave gaps at letters like g and p. A larger offset would be cut off in titles with a small line height.
 */
export function highlightCss(accentColor: string | null): string {
    const accent = accentColor ?? DEFAULT_ACCENT
    return `@media screen {
    ::highlight(${HIGHLIGHT_NAME}) {
        background-color: color-mix(in srgb, ${accent} 16%, transparent);
        text-decoration: underline 2px color-mix(in srgb, currentcolor 25%, ${accent});
        text-decoration-skip-ink: none;
        text-underline-offset: .1em;
    }
}
@media screen and (forced-colors: active) {
    ::highlight(${HIGHLIGHT_NAME}) { color: MarkText; background-color: Mark; text-decoration: none; }
}`
}
