import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import { BookIcon, LockIcon, ScanTextIcon, SpeakerIcon, type IconProps } from '../../ui/icons'
import { CloudIcon, GlobeIcon, InfoIcon, KeyboardIcon, PaletteIcon, PointerIcon, ResetIcon, ShieldIcon, SlidersIcon, SparklesIcon } from '../../ui/nav-icons'
import { PageSelect } from '../../ui/page-controls/PageSelect'
import { CONFIGURATION_DESTINATIONS, GENERAL_GROUPS, isGeneralGroup, isSettingsDestination, settingsDestinationLabel, type SettingsDestination } from './general-groups'
import { generalGroupStatus, type GeneralNavigationView } from './general-navigation'
import { canFocusSettingsTarget } from './use-settings-focus'

const NARROW_OPTIONS = '(max-width: 760px)'

const DESTINATION_ICONS: Record<SettingsDestination, (props: IconProps) => ReactElement> = {
    providers: SlidersIcon,
    actions: SparklesIcon,
    translation: GlobeIcon,
    appearance: PaletteIcon,
    selection: PointerIcon,
    ocr: ScanTextIcon,
    speech: SpeakerIcon,
    learning: BookIcon,
    sites: ShieldIcon,
    data: CloudIcon,
    shortcuts: KeyboardIcon,
    privacy: LockIcon,
    reset: ResetIcon,
    about: InfoIcon,
}

export function currentSettingsNavigation(root: HTMLElement | null): HTMLElement | null | undefined {
    return root?.querySelector<HTMLElement>(window.matchMedia?.(NARROW_OPTIONS).matches ? '[data-settings-picker]' : '[aria-current="page"]')
}

interface OptionsNavigationProps {
    element: RefObject<HTMLDivElement | null>
    destination: SettingsDestination
    hasDraft?: boolean
    disabled: boolean
    general: GeneralNavigationView
    issues: readonly SettingsDestination[]
    onChoose: (destination: SettingsDestination) => void
}

export function OptionsNavigation({ element, destination, hasDraft = true, disabled, general, issues, onChoose }: OptionsNavigationProps) {
    const t = useMessages(optionsMessages)
    const wide = useRef<HTMLElement>(null)
    const narrow = useRef<HTMLButtonElement>(null)
    const [narrowVisible, setNarrowVisible] = useState(() => window.matchMedia?.(NARROW_OPTIONS).matches ?? false)
    const previousFocus = useRef<HTMLElement | undefined>(undefined)
    const pendingFocus = useRef<HTMLElement | undefined>(undefined)
    const ownsMenu = (target: EventTarget | null): boolean => target instanceof Element
        && target.closest('[role="listbox"]')?.id === narrow.current?.getAttribute('aria-controls')

    useLayoutEffect(() => {
        const target = pendingFocus.current
        pendingFocus.current = undefined
        if (!target?.isConnected) return
        const focused = document.activeElement
        if (focused !== target && focused !== document.body && !ownsMenu(focused)) return
        const next = currentSettingsNavigation(element.current)
        if (canFocusSettingsTarget(next)) next.focus()
    }, [narrowVisible, disabled, element])
    useEffect(() => {
        if (typeof window.matchMedia !== 'function') return
        const media = window.matchMedia(NARROW_OPTIONS)
        const hiddenByBreakpoint = (target: HTMLElement): boolean => media.matches ? wide.current?.contains(target) === true : target === narrow.current
        const clearWhenOutside = (event: Event): void => {
            if (event.target instanceof Node && event.target !== document.body && !element.current?.contains(event.target) && !ownsMenu(event.target)) previousFocus.current = undefined
        }
        const blurred = (event: FocusEvent): void => {
            const target = previousFocus.current
            if (target && target === event.target && !ownsMenu(event.relatedTarget)
                && ((event.relatedTarget !== null && event.relatedTarget !== document.body) || !hiddenByBreakpoint(target))) previousFocus.current = undefined
        }
        const transfer = (): void => {
            const target = previousFocus.current
            const focused = document.activeElement
            if (target?.isConnected && hiddenByBreakpoint(target) && (focused === target || focused === document.body || ownsMenu(focused))) {
                pendingFocus.current = target
                previousFocus.current = undefined
            }
            // The hidden picker revokes its menu before the layout effect moves focus.
            setNarrowVisible(media.matches)
        }
        document.addEventListener('focusin', clearWhenOutside)
        document.addEventListener('focusout', blurred)
        document.addEventListener('pointerdown', clearWhenOutside, true)
        media.addEventListener('change', transfer)
        return () => {
            pendingFocus.current = undefined
            document.removeEventListener('focusin', clearWhenOutside)
            document.removeEventListener('focusout', blurred)
            document.removeEventListener('pointerdown', clearWhenOutside, true)
            media.removeEventListener('change', transfer)
        }
    }, [element])

    const groups = [
        { key: 'configuration', title: t.t('nav.configuration'), destinations: CONFIGURATION_DESTINATIONS },
        { key: 'preferences', title: t.t('nav.preferences'), destinations: GENERAL_GROUPS },
    ]
    const statusFor = (item: SettingsDestination) => isGeneralGroup(item) ? generalGroupStatus(general, item) : undefined
    return <div className="settings-navigation" ref={element} onFocusCapture={event => {
        previousFocus.current = ownsMenu(event.target) ? narrow.current ?? undefined : event.target
    }}>
        <nav ref={wide} className="settings-nav-wide" aria-label={t.t('nav.label')}>
            {groups.map(group => <div className="settings-nav-group" role="group" aria-label={group.title} key={group.key}>
                <p className="settings-nav-group-title" aria-hidden="true">{group.title}</p>
                {group.destinations.map(item => {
                    const status = statusFor(item)
                    const issue = issues.includes(item)
                    const NavIcon = DESTINATION_ICONS[item]
                    return <button type="button" key={item} disabled={disabled} data-settings-destination={item} data-settings-issue={issue || undefined}
                        aria-current={hasDraft && destination === item ? 'page' : undefined} onClick={() => onChoose(item)}>
                        <NavIcon className="settings-nav-icon" />
                        <span>{t.t(settingsDestinationLabel(item))}</span>
                        {status ? <span className="hint settings-nav-meta">{t.t(`general.status.${status}`)}</span> : null}
                        {issue ? <span className="hint settings-nav-meta">{t.t('general.status.issue')}</span> : null}
                    </button>
                })}
            </div>)}
        </nav>
        <label className="field settings-nav-narrow">{t.t('nav.choose')}
            <PageSelect ref={narrow} data-settings-picker label={t.t('nav.choose')} value={destination}
                disabled={disabled || !narrowVisible} scope={general.activation}
                onChange={next => { if (isSettingsDestination(next)) onChoose(next) }}
                options={groups.map(group => ({ label: group.title, options: group.destinations.map(item => {
                    const status = statusFor(item)
                    const label = [t.t(settingsDestinationLabel(item)), status && t.t(`general.status.${status}`), issues.includes(item) && t.t('general.status.issue')].filter(Boolean).join(' · ')
                    return { value: item, label }
                }) }))} />
        </label>
    </div>
}
