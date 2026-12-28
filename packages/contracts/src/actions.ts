import * as z from 'zod/mini'
import { generationPreferencesSchema } from './generation-preferences'
import { outputRenderingFormatSchema } from './output-rendering'

export const BUILTIN_ACTION_IDS = ['translate', 'polish', 'summarize', 'analyze', 'big-bang', 'make-sentences'] as const
export const BUILTIN_ACTION_NAMES = {
    translate: 'Translate',
    polish: 'Polish',
    summarize: 'Summarize',
    analyze: 'Analyze',
    'big-bang': 'Big Bang',
    'make-sentences': 'Make Sentences',
} as const satisfies Record<typeof BUILTIN_ACTION_IDS[number], string>
export const MAX_ACTIONS = 100
export const TEMPLATE_VARIABLES = ['text', 'source', 'target'] as const

export type TemplateIssueReason = 'template-unknown-placeholder' | 'template-text-in-system' | 'template-incomplete'

export interface TemplateIssue {
    /** Stable sub-code the Options page localizes. */
    reason: TemplateIssueReason
    message: string
}

const TEMPLATE_ISSUE_MESSAGES: Record<TemplateIssueReason, string> = {
    'template-unknown-placeholder': 'Use only {{text}}, {{source}} and {{target}} placeholders.',
    'template-text-in-system': 'Original text belongs in the user template, not the system template.',
    'template-incomplete': 'A template placeholder is incomplete.',
}

/** Validate syntax without interpreting expressions or recursively expanding input. */
export function templateIssues(template: string, allowText: boolean): TemplateIssue[] {
    const reasons = new Set<TemplateIssueReason>()
    const rest = template.replace(/\{\{([^{}]*)\}\}/g, (_match, variable: string) => {
        if (!(TEMPLATE_VARIABLES as readonly string[]).includes(variable)) {
            reasons.add('template-unknown-placeholder')
        } else if (variable === 'text' && !allowText) {
            reasons.add('template-text-in-system')
        }
        return ''
    })
    if (rest.includes('{{') || rest.includes('}}')) {
        reasons.add('template-incomplete')
    }
    return [...reasons].map((reason) => ({ reason, message: TEMPLATE_ISSUE_MESSAGES[reason] }))
}

export const actionOverrideSchema = z.object({
    providerId: z.string().check(z.minLength(1), z.maxLength(64)),
    modelId: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
    generationPreferences: generationPreferencesSchema,
})

export const actionSettingsSchema = z.object({
    id: z.string().check(z.minLength(1), z.maxLength(64)),
    name: z.string().check(z.trim(), z.minLength(1), z.maxLength(100)),
    kind: z.enum([...BUILTIN_ACTION_IDS, 'custom']),
    outputRenderingFormat: outputRenderingFormatSchema,
    systemTemplate: z.optional(z.string().check(z.maxLength(12_000))),
    userTemplate: z.optional(z.string().check(z.maxLength(12_000))),
    overrides: z.array(actionOverrideSchema).check(z.maxLength(200)),
}).check(z.superRefine((action, ctx) => {
    if (action.kind === 'custom') {
        if (!action.userTemplate?.includes('{{text}}')) {
            ctx.addIssue({ code: 'custom', path: ['userTemplate'], message: 'The user template must contain {{text}}.', params: { reason: 'user-template-needs-text' } })
        }
        for (const field of ['systemTemplate', 'userTemplate'] as const) {
            for (const issue of templateIssues(action[field] ?? '', field === 'userTemplate')) {
                ctx.addIssue({ code: 'custom', path: [field], message: issue.message, params: { reason: issue.reason } })
            }
        }
        if ((BUILTIN_ACTION_IDS as readonly string[]).includes(action.id)) {
            ctx.addIssue({ code: 'custom', path: ['id'], message: 'This ID is reserved for a built-in action.', params: { reason: 'builtin-id-reserved' } })
        }
    } else {
        if (action.id !== action.kind || action.systemTemplate !== undefined || action.userTemplate !== undefined) {
            ctx.addIssue({ code: 'custom', message: 'Built-in actions use a fixed ID and a Core-owned prompt.', params: { reason: 'builtin-fixed' } })
        }
        if (action.name !== BUILTIN_ACTION_NAMES[action.kind]) {
            ctx.addIssue({ code: 'custom', path: ['name'], message: 'Built-in action names are maintained by the extension.', params: { reason: 'builtin-name-fixed' } })
        }
    }
    const pairs = action.overrides.map((item) => JSON.stringify([item.providerId, item.modelId]))
    if (new Set(pairs).size !== pairs.length) {
        ctx.addIssue({ code: 'custom', path: ['overrides'], message: 'Each provider/model pair can have only one override.', params: { reason: 'override-pair-duplicate' } })
    }
}))

export type ActionSettings = z.infer<typeof actionSettingsSchema>

export function defaultActions(): ActionSettings[] {
    return BUILTIN_ACTION_IDS.map((kind) => ({
        id: kind,
        kind,
        name: BUILTIN_ACTION_NAMES[kind],
        outputRenderingFormat: 'inherit',
        overrides: [],
    }))
}
