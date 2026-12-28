import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { GENERAL_GROUPS, GENERAL_OPERATION_GROUPS, type GeneralGroup, type GeneralOperationKey, type GeneralOperationPhase } from './general-groups'
import type { GeneralOperationReport, GeneralSectionScope } from './general-section-context'
import type { useSettingsReadOwner } from './settings-read-owner'

interface GeneralSources {
    owner: ReturnType<typeof useSettingsReadOwner>['owner']
    history: unknown
    vocabulary: unknown
    backup: unknown
    speech: unknown
    /** A read failure blocks starts, without retiring existing operations or their reports. */
    canStart?: () => boolean
}
interface GeneralActivity {
    operation: object
    phase: GeneralOperationPhase
    unread: boolean
}
export interface GeneralNavigationView {
    visible: boolean
    selected: GeneralGroup
    visited: readonly GeneralGroup[]
    activation: object | undefined
    activities: Partial<Record<GeneralOperationKey, GeneralActivity>>
}
let nextHostKey = 0

function createGeneralNavigation(sources: GeneralSources, sourceCurrent: () => boolean, redraw: () => void) {
    const key = ++nextHostKey
    let lifecycle: object | undefined
    let view: GeneralNavigationView = { visible: false, selected: 'translation', visited: [], activation: undefined, activities: {} }
    const current = (): boolean => lifecycle !== undefined && sourceCurrent() && sources.owner.current()
    const canNavigate = (): boolean => current() && !sources.owner.busy() && sources.canStart?.() !== false
    const leaveListeners = Object.fromEntries(GENERAL_GROUPS.map(group => [group, new Set<() => void>()])) as Record<GeneralGroup, Set<() => void>>
    const adoptListeners = Object.fromEntries(GENERAL_GROUPS.map(group => [group, new Set<() => void>()])) as Record<GeneralGroup, Set<() => void>>
    const bindings = Object.fromEntries(GENERAL_GROUPS.map(group => [group, {
        onLeave: (listener: () => void) => { leaveListeners[group].add(listener); return () => { leaveListeners[group].delete(listener) } },
        onAdopt: (listener: () => void) => { adoptListeners[group].add(listener); return () => { adoptListeners[group].delete(listener) } },
    }])) as Record<GeneralGroup, Pick<GeneralSectionScope, 'onLeave' | 'onAdopt'>>
    const publish = (next: GeneralNavigationView): void => { view = next; redraw() }
    const retireVisible = (): void => {
        if (!view.visible) return
        const group = view.selected
        // Invalidate the old activation before callbacks can run or React commits hidden.
        view = { ...view, visible: false, activation: undefined }
        for (const listener of leaveListeners[group]) listener()
    }
    const scope = (group: GeneralGroup): GeneralSectionScope => {
        const activation = view.visible && view.selected === group ? view.activation : undefined
        const visible = (): boolean => current() && activation !== undefined && view.activation === activation && view.visible && view.selected === group
        const canStart = (): boolean => visible() && !sources.owner.busy() && sources.canStart?.() !== false
        return {
            identity: activation, current: visible, canStart, ...bindings[group],
            beginOperation(operationKey): GeneralOperationReport | undefined {
                // The caller already checked canStart before reserving its original operation/Settings lease.
                if (!visible() || GENERAL_OPERATION_GROUPS[operationKey] !== group) return undefined
                const operation = {}, lifetime = lifecycle
                publish({ ...view, activities: { ...view.activities, [operationKey]: { operation, phase: 'running', unread: false } } })
                return { complete(phase): void {
                    const activity = view.activities[operationKey]
                    if (!current() || lifecycle !== lifetime || activity?.operation !== operation || activity.phase !== 'running') return
                    publish({ ...view, activities: { ...view.activities, [operationKey]: {
                        operation, phase, unread: !view.visible || view.selected !== group,
                    } } })
                } }
            },
        }
    }
    const enter = (group: GeneralGroup): boolean => {
        if (!canNavigate()) return false
        if (view.visible && view.selected === group) return true
        retireVisible()
        const activities = { ...view.activities }
        for (const operationKey of Object.keys(activities) as GeneralOperationKey[]) {
            const activity = activities[operationKey]
            if (activity && GENERAL_OPERATION_GROUPS[operationKey] === group) activities[operationKey] = { ...activity, unread: false }
        }
        publish({ ...view, visible: true, selected: group, activation: {}, activities,
            visited: view.visited.includes(group) ? view.visited : [...view.visited, group] })
        return true
    }
    return {
        key, current, canNavigate, scope, view: () => view, enter,
        interruptTransient(): void {
            if (view.visible) for (const listener of leaveListeners[view.selected]) listener()
        },
        leave(): void {
            if (!canNavigate() || !view.visible) return
            retireVisible()
            redraw()
        },
        settingsAdopted(): void {
            if (!current()) return
            for (const group of GENERAL_GROUPS) for (const listener of adoptListeners[group]) listener()
        },
        activate(): () => void {
            const lifetime = {}
            lifecycle = lifetime
            return () => {
                if (lifecycle !== lifetime) return
                retireVisible()
                lifecycle = undefined
                view = { visible: false, selected: 'translation', visited: [], activation: undefined, activities: {} }
            }
        },
    }
}
export type GeneralNavigation = ReturnType<typeof createGeneralNavigation>

/** Draft/revision/style and newly allocated client containers are deliberately not sources. */
export function useGeneralNavigation(sources: GeneralSources, activeGroup: GeneralGroup | undefined) {
    const sourceRef = useRef(sources)
    sourceRef.current = sources
    const activeGroupRef = useRef(activeGroup)
    activeGroupRef.current = activeGroup
    const [, redraw] = useState(0)
    const { owner, history, vocabulary, backup, speech } = sources
    const navigation = useMemo(() => createGeneralNavigation({ owner, history, vocabulary, backup, speech, canStart: () => sourceRef.current.canStart?.() !== false }, () => {
        const latest = sourceRef.current
        return latest.owner === owner && latest.history === history && latest.vocabulary === vocabulary && latest.backup === backup && latest.speech === speech
    }, () => redraw(version => version + 1)), [owner, history, vocabulary, backup, speech])
    useLayoutEffect(() => {
        const stop = navigation.activate()
        if (activeGroupRef.current) navigation.enter(activeGroupRef.current)
        return stop
    }, [navigation])
    return { navigation, view: navigation.view() }
}

export function generalGroupStatus(view: GeneralNavigationView, group: GeneralGroup): 'running' | 'failed' | 'unread' | undefined {
    const activities = (Object.entries(view.activities) as [GeneralOperationKey, GeneralActivity][])
        .filter(([key]) => GENERAL_OPERATION_GROUPS[key] === group).map(([, activity]) => activity)
    if (activities.some(activity => activity.phase === 'running')) return 'running'
    if (activities.some(activity => activity.phase === 'failed')) return 'failed'
    if (activities.some(activity => activity.unread)) return 'unread'
    return undefined
}
