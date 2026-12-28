/** Pure language primitives: no Schema construction in optional Worker code. */
export const LANGUAGE_CODE_PATTERN = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

export function primaryLanguage(code: string): string {
    return code.toLowerCase().split('-')[0] ?? code.toLowerCase()
}
