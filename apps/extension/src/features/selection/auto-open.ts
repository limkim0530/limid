/**
 * Translate on selection: which selections open the card without the trigger,
 * and how long the kernel waits for the selection to settle first. Pure
 * functions; the detector supplies the gesture facts and the kernel owns the
 * timer.
 */

/** Longer selections show the trigger, so a drag over the whole page never sends a long request on its own. */
export const AUTO_OPEN_MAX_CODE_POINTS = 2_000
/** How long an ordinary pointer selection must stay unchanged. */
export const AUTO_OPEN_SETTLE_MS = 300
/** A double-click word waits one Windows double-click interval, so a following triple click can replace it. */
export const AUTO_OPEN_DOUBLE_CLICK_SETTLE_MS = 500

export interface AutoOpenCandidate {
    /** How the selection was finalised. Keyboard selections are mostly for editing or copying. */
    source: 'pointer' | 'keyboard'
    /** The press-to-release gesture changed the selection; a click on an existing selection did not. */
    changed: boolean
    /** Inside a text field or text area. */
    inControl: boolean
    /** Inside a contenteditable region or a designMode document. */
    inEditable: boolean
    /** The normalised selection text. */
    text: string
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u

export function isAutoOpenEligible(candidate: AutoOpenCandidate): boolean {
    if (candidate.source !== 'pointer' || !candidate.changed || candidate.inControl || candidate.inEditable) return false
    if (!LETTER_OR_DIGIT.test(candidate.text)) return false
    let count = 0
    for (const _ of candidate.text) {
        count += 1
        if (count > AUTO_OPEN_MAX_CODE_POINTS) return false
    }
    return true
}

export function settleDelay(gesture: { doubleClick: boolean }): number {
    return gesture.doubleClick ? AUTO_OPEN_DOUBLE_CLICK_SETTLE_MS : AUTO_OPEN_SETTLE_MS
}
