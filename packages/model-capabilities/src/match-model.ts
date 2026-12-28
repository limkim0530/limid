/**
 * Model id normalisation and glob matching shared by every catalog layer.
 */

export function normalizeModelId(modelId: string): string {
    return modelId.trim().toLowerCase()
}

function escapeRegex(literal: string): string {
    return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function matchesModelPattern(pattern: string, modelId: string): boolean {
    const normalizedPattern = normalizeModelId(pattern)
    const normalizedModel = normalizeModelId(modelId)
    if (!normalizedPattern.includes('*')) {
        return normalizedPattern === normalizedModel
    }
    const source = normalizedPattern.split('*').map(escapeRegex).join('.*')
    return new RegExp(`^${source}$`).test(normalizedModel)
}

/** Specificity: exact match beats wildcard; longer literal prefix beats shorter. */
export function patternSpecificity(pattern: string): number {
    const normalized = normalizeModelId(pattern)
    if (!normalized.includes('*')) {
        return Number.MAX_SAFE_INTEGER
    }
    return normalized.indexOf('*')
}

export function findBestMatch<T extends { modelPattern: string }>(entries: readonly T[], modelId: string): T | undefined {
    let best: T | undefined
    let bestScore = -1
    for (const entry of entries) {
        if (!matchesModelPattern(entry.modelPattern, modelId)) {
            continue
        }
        const score = patternSpecificity(entry.modelPattern)
        if (score > bestScore) {
            best = entry
            bestScore = score
        }
    }
    return best
}
