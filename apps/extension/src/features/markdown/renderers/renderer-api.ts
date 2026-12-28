/** Pure presentation adapters, shared by the isolated Quick UI and extension pages. */
export interface MathRenderer {
    render(element: HTMLElement, text: string, display: boolean): boolean
}

export interface CodeRenderer {
    render(element: HTMLElement, text: string, language: string): boolean
}

export const MATH_RENDERER_KEY = '__limidMathRenderer__'
export const CODE_RENDERER_KEY = '__limidCodeRenderer__'
export const MAX_MATH_LENGTH = 4_000
export const MAX_CODE_LENGTH = 20_000
export const MAX_ENHANCED_BLOCKS = 40

const languageAliases: Record<string, string> = {
    javascript: 'javascript', js: 'javascript', jsx: 'javascript',
    typescript: 'typescript', ts: 'typescript', tsx: 'typescript',
    python: 'python', py: 'python',
    json: 'json', css: 'css',
    xml: 'xml', html: 'xml', svg: 'xml',
    bash: 'bash', sh: 'bash', shell: 'bash',
    sql: 'sql', yaml: 'yaml', yml: 'yaml',
    java: 'java', c: 'c', cpp: 'cpp', 'c++': 'cpp',
    csharp: 'csharp', cs: 'csharp', 'c#': 'csharp',
    go: 'go', golang: 'go', rust: 'rust', rs: 'rust',
}

export function codeLanguage(language: string | undefined): string | undefined {
    const name = language?.trim().split(/\s+/)[0]?.toLowerCase()
    return name && Object.hasOwn(languageAliases, name) ? languageAliases[name] : undefined
}
