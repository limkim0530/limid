import type { ReactNode, RefObject } from 'react'
import { sidepanelMessages } from '../../i18n/messages/sidepanel'
import { useMessages } from '../../i18n/react'
import { ChevronDownIcon, ChevronUpIcon } from '../../ui/icons'
import { PanelPopover } from './PanelPopover'

export function TaskOptionsDisclosure({ open, onOpenChange, disabled, summary, overlay, boundary, fallbackFocus, footer, children }: {
    open: boolean
    onOpenChange: (open: boolean) => void
    disabled: boolean
    summary: string
    overlay: RefObject<HTMLDivElement | null>
    boundary: RefObject<HTMLElement | null>
    fallbackFocus: RefObject<HTMLElement | null>
    footer: ReactNode
    children: ReactNode
}) {
    const t = useMessages(sidepanelMessages)
    return <div className="task-options">
        <PanelPopover open={open} onOpenChange={onOpenChange} disabled={disabled} title={t.t('task.options')} closeLabel={t.t('task.close')}
            triggerLabel={summary} triggerTitle={summary} triggerClassName="task-options-trigger"
            triggerContent={<>{open ? <ChevronUpIcon /> : <ChevronDownIcon />}<span className="task-summary">{summary}</span></>}
            placement="bottom-start" overlay={overlay} boundary={boundary} fallbackFocus={fallbackFocus} footer={footer}>
            <fieldset disabled={!open || disabled} className="task-options-fields borderless">{children}</fieldset>
        </PanelPopover>
    </div>
}
