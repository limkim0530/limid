import { PageSelect } from '../../ui/page-controls/PageSelect'
import { APPEARANCE_FONT_SIZES, CARD_OPACITY_MAX, CARD_OPACITY_MIN, DEFAULT_CARD_OPACITY, UI_LANGUAGES, THEMES, type AppearanceFontSize, type AppearanceSettings, type Locale, type Theme, type UiLanguage } from '@limid/contracts'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import { MonitorIcon, MoonIcon, SunIcon } from '../../ui/icons'
import { RangeSlider } from '../../ui/RangeSlider'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { useGeneralSection } from '../settings/general-section-context'
import { SettingsRow } from '../settings/SettingsRow'
import { ThemeColorField } from './ThemeColorField'

/** Language option labels are written in their own language so anyone can find theirs. */
const LANGUAGE_LABELS: Record<Locale, string> = { 'en': 'English', 'zh-CN': '简体中文' }

/** All appearance values share the General draft and its preview / Save owner. */
export interface AppearanceSettingsSectionProps {
    readonly disabled?: boolean
    readonly value: AppearanceSettings
    readonly onChange: (value: AppearanceSettings) => void
}
export function AppearanceSettingsSection({ value, onChange, disabled = false }: AppearanceSettingsSectionProps) {
    const t = useMessages(optionsMessages)
    const scope = useGeneralSection()
    const { cardOpacity: opacity = DEFAULT_CARD_OPACITY, ...withoutOpacity } = value
    const themeKeys: Record<Theme, 'appearance.system' | 'appearance.light' | 'appearance.dark'> = { system: 'appearance.system', light: 'appearance.light', dark: 'appearance.dark' }
    const themeIcons = { system: <MonitorIcon />, light: <SunIcon />, dark: <MoonIcon /> }
    return (
        <fieldset className="borderless appearance-settings" aria-label={t.t('appearance.title')}>
            <div className="ui-card">
                <SettingsRow label={t.t('appearance.theme')} hint={t.t('appearance.hint')}>
                    <SegmentedControl name="theme" label={t.t('appearance.theme')} value={value.theme}
                        options={THEMES.map(theme => ({ value: theme, label: t.t(themeKeys[theme]), icon: themeIcons[theme] }))}
                        onChange={theme => onChange({ ...value, theme })} />
                </SettingsRow>
                <SettingsRow label={t.t('appearance.language')} hint={t.t('appearance.language.hint')} htmlFor="settings-language">
                    <PageSelect id="settings-language" label={t.t('appearance.language')} value={value.language}
                        disabled={disabled} scope={scope.identity} canStart={() => scope.canStart()}
                        onChange={(selectedValue) => onChange({ ...value, language: selectedValue as UiLanguage })}
                        options={UI_LANGUAGES.map(language => ({ value: language, label: language === 'auto' ? t.t('appearance.language.auto') : LANGUAGE_LABELS[language] }))} />
                </SettingsRow>
                <SettingsRow label={t.t('appearance.fontSize')} hint={t.t('appearance.fontSize.hint')} htmlFor="settings-font-size">
                    <PageSelect id="settings-font-size" label={t.t('appearance.fontSize')} value={value.fontSize}
                        disabled={disabled} scope={scope.identity} canStart={() => scope.canStart()}
                        onChange={(selectedValue) => onChange({ ...value, fontSize: selectedValue as AppearanceFontSize })}
                        options={APPEARANCE_FONT_SIZES.map(size => ({ value: size, label: t.t(`appearance.fontSize.${size}`) }))} />
                </SettingsRow>
                <SettingsRow label={t.t('appearance.density')} hint={t.t('appearance.density.hint')}>
                    <SegmentedControl name="density" label={t.t('appearance.density')} value={value.density}
                        options={(['compact', 'comfortable'] as const).map(density => ({ value: density, label: t.t(`appearance.density.${density}`) }))}
                        onChange={density => onChange({ ...value, density })} />
                </SettingsRow>
                <SettingsRow label={t.t('appearance.themeColor')} hint={t.t('appearance.themeColor.hint')} htmlFor="settings-theme-color" hintId="settings-theme-color-hint">
                    <ThemeColorField id="settings-theme-color" describedBy="settings-theme-color-hint" value={value} disabled={disabled} onChange={onChange} />
                </SettingsRow>
                <SettingsRow label={t.t('appearance.cardOpacity')} hint={t.t('appearance.cardOpacity.hint')} htmlFor="settings-card-opacity">
                    <RangeSlider id="settings-card-opacity" label={t.t('appearance.cardOpacity')} min={CARD_OPACITY_MIN} max={CARD_OPACITY_MAX} step={1} value={opacity} text={`${opacity}%`}
                        onChange={next => onChange(next === DEFAULT_CARD_OPACITY ? withoutOpacity : { ...withoutOpacity, cardOpacity: next })} />
                </SettingsRow>
            </div>
        </fieldset>
    )
}
