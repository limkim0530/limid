import type { ReactNode } from 'react'
import { CHEVRON_RIGHT_PATH, CLOSE_PATH, SPEAKER_PATH, STAR_PATH, STOP_PATH } from './icon-paths'

export interface IconProps { readonly className?: string }
export function Icon({ children, className }: IconProps & { readonly children: ReactNode }) {
    return <svg className={className ? `ui-icon ${className}` : 'ui-icon'} width="16" height="16" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>
}

// Named exports let each surface import only the icons it uses.
export function MonitorIcon(props: IconProps) { return <Icon {...props}><path d="M3 4h18v13H3zM8 21h8M12 17v4" /></Icon> }
export function SunIcon(props: IconProps) { return <Icon {...props}><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5" /></Icon> }
export function MoonIcon(props: IconProps) { return <Icon {...props}><path d="M20 14a9 9 0 1 1-10-10 7 7 0 0 0 10 10z" /></Icon> }
export function PlusIcon(props: IconProps) { return <Icon {...props}><path d="M12 4v16M4 12h16" /></Icon> }
export function TrashIcon(props: IconProps) { return <Icon {...props}><path d="M4 6h16M9 3h6M6 6l1 15h10l1-15M10 10v7M14 10v7" /></Icon> }
export function SearchIcon(props: IconProps) { return <Icon {...props}><path d="M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14m5 12 6 6" /></Icon> }
export function RefreshIcon(props: IconProps) { return <Icon {...props}><path d="M3 13a9 9 0 0 1 15.5-7.5L21 8M21 4v4h-4M21 11a9 9 0 0 1-15.5 7.5L3 16M3 20v-4h4" /></Icon> }
export function ChevronRightIcon(props: IconProps) { return <Icon {...props}><path d={CHEVRON_RIGHT_PATH} /></Icon> }
export function ChevronDownIcon(props: IconProps) { return <Icon {...props}><path d="m6 9 6 6 6-6" /></Icon> }
export function ChevronUpIcon(props: IconProps) { return <Icon {...props}><path d="m6 15 6-6 6 6" /></Icon> }
export function SpeakerIcon(props: IconProps) { return <Icon {...props}><path d={SPEAKER_PATH} /></Icon> }
export function StopIcon(props: IconProps) { return <Icon {...props}><path d={STOP_PATH} /></Icon> }
export function LockIcon(props: IconProps) { return <Icon {...props}><path d="M6 10h12v11H6zM8 10V6a4 4 0 0 1 8 0v4M12 14v3" /></Icon> }
export function EyeIcon(props: IconProps) { return <Icon {...props}><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6" /></Icon> }
export function EyeOffIcon(props: IconProps) { return <Icon {...props}><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6M3 3l18 18" /></Icon> }
export function CloseIcon(props: IconProps) { return <Icon {...props}><path d={CLOSE_PATH} /></Icon> }
export function BackIcon(props: IconProps) { return <Icon {...props}><path d="M19 12H5m6-6-6 6 6 6" /></Icon> }
export function ForwardIcon(props: IconProps) { return <Icon {...props}><path d="M5 12h14m-6-6 6 6-6 6" /></Icon> }
export function GearIcon(props: IconProps) { return <Icon {...props}><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></Icon> }
// Lucide geometry; see LUCIDE-LICENSE.txt. Only named SVG exports are bundled.
export function CheckIcon(props: IconProps) { return <Icon {...props}><path d="m20 6-11 11-5-5" /></Icon> }
export function FileIcon(props: IconProps) { return <Icon {...props}><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v6h6" /></Icon> }
export function TextImageIcon(props: IconProps) { return <Icon {...props}><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></Icon> }
export function ImageIcon(props: IconProps) { return <Icon {...props}><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8" cy="8" r="1.5" /><path d="m3 17 5-5 4 4 4-6 5 7" /></Icon> }
export function ScanTextIcon(props: IconProps) { return <Icon {...props}><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M8.5 10h7M8.5 14h5" /></Icon> }
export function ChevronLeftIcon(props: IconProps) { return <Icon {...props}><path d="m15 6-6 6 6 6" /></Icon> }
export function UploadIcon(props: IconProps) { return <Icon {...props}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4m14-7-5-5-5 5m5-5v12" /></Icon> }
export function CopyIcon(props: IconProps) { return <Icon {...props}><path d="M9 5H5v14h10v-4M9 3h10v12H9z" /></Icon> }
export function CompareIcon(props: IconProps) { return <Icon {...props}><path d="M3 4h18v16H3zM12 4v16" /></Icon> }
export function MoreIcon(props: IconProps) { return <Icon {...props}><circle cx="5" cy="12" r="1" fill="currentColor" /><circle cx="12" cy="12" r="1" fill="currentColor" /><circle cx="19" cy="12" r="1" fill="currentColor" /></Icon> }
export function StarIcon({ filled = false, ...props }: IconProps & { readonly filled?: boolean }) { return <Icon {...props}><path d={STAR_PATH} fill={filled ? 'currentColor' : 'none'} /></Icon> }
export function BookIcon(props: IconProps) { return <Icon {...props}><path d="M4 4h7l1 2 1-2h7v15h-7l-1 2-1-2H4zM12 6v15" /></Icon> }
export function WriteIcon(props: IconProps) { return <Icon {...props}><path d="m15 4 5 5-10 10H5v-5zM13 6l5 5" /></Icon> }
export function WriteBackIcon(props: IconProps) { return <Icon {...props}><path d="M20 9V4H4v16h6M15 9H8l3-3M18.5 11.5l3 3-6.5 6.5h-3v-3z" /></Icon> }
export function PinIcon(props: IconProps) { return <Icon {...props}><path d="M7 3h10M9 3v7l-4 4v2h14v-2l-4-4V3M12 16v5" /></Icon> }
export function ExpandIcon(props: IconProps) { return <Icon {...props}><path d="M14 4h6v6M20 4l-7 7M4 14v6h6M4 20l7-7" /></Icon> }
export function CollapseIcon(props: IconProps) { return <Icon {...props}><path d="M20 10h-6V4m0 6 7-7M4 14h6v6m0-6-7 7" /></Icon> }
export function PanelIcon(props: IconProps) { return <Icon {...props}><path d="M3 4h18v16H3zM15 4v16" /></Icon> }
