import { BUILTIN_ACTION_IDS, BUILTIN_ACTION_NAMES, defaultActions } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { BUILTIN_ACTION_DISPLAY_NAMES, displayActionName, displayHistoryActionName, matchesActionName } from './action-names'

const chineseNames = ['翻译', '润色', '总结', '分析', '趣味短文', '逐词造句']

describe('reserved action names across display and history search', () => {
    it('agrees with the actual six Contracts IDs and canonical English defaults', () => {
        const actions = defaultActions()
        expect(Object.keys(BUILTIN_ACTION_DISPLAY_NAMES.en)).toEqual(BUILTIN_ACTION_IDS)
        expect(Object.keys(BUILTIN_ACTION_DISPLAY_NAMES['zh-CN'])).toEqual(BUILTIN_ACTION_IDS)
        expect(actions.map(action => action.id)).toEqual(BUILTIN_ACTION_IDS)
        expect(actions.map(action => displayActionName(action, 'en'))).toEqual(actions.map(action => BUILTIN_ACTION_NAMES[action.kind as typeof BUILTIN_ACTION_IDS[number]]))
        expect(actions.map(action => displayActionName(action, 'zh-CN'))).toEqual(chineseNames)
        actions.forEach((action, index) => {
            const row = Object.freeze({ actionId: action.id, actionName: 'Recorded metadata' })
            expect(displayHistoryActionName(row, 'en')).toBe(action.name)
            expect(displayHistoryActionName(row, 'zh-CN')).toBe(chineseNames[index])
            expect(matchesActionName(action.id, row.actionName, action.name.toLowerCase())).toBe(true)
            expect(matchesActionName(action.id, row.actionName, chineseNames[index]!)).toBe(true)
            expect(matchesActionName(action.id, row.actionName, 'recorded')).toBe(true)
            expect(row.actionName).toBe('Recorded metadata')
        })
    })

    it.each(['custom', 'translate-copy', 'Translate', '__proto__', 'constructor', 'toString'])('keeps the user name for custom ID %s even when it resembles a built-in', id => {
        for (const name of ['Translate', '翻译', 'Big Bang', 'MiXeD 中文']) {
            const action = Object.freeze({ id, name })
            expect(displayActionName(action, 'en')).toBe(name)
            expect(displayActionName(action, 'zh-CN')).toBe(name)
            expect(displayHistoryActionName({ actionId: id, actionName: name }, 'zh-CN')).toBe(name)
            expect(matchesActionName(id, name, '趣味短文')).toBe(false)
        }
        expect(matchesActionName(id, 'Archived custom name', 'archived')).toBe(true)
        expect(matchesActionName(id, 'Translate', '翻译')).toBe(false)
    })
})
