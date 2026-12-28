import { Icon, type IconProps } from './icons'

// Icons only Options uses, kept in their own leaf module so Rollup bundles them into Options
// without adding bytes to the shared icons chunk loaded by Side Panel and Area overlay.
export function SlidersIcon(props: IconProps) { return <Icon {...props}><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4" /></Icon> }
export function SparklesIcon(props: IconProps) { return <Icon {...props}><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" /></Icon> }
export function GlobeIcon(props: IconProps) { return <Icon {...props}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></Icon> }
export function PaletteIcon(props: IconProps) { return <Icon {...props}><circle cx="13.5" cy="6.5" r=".75" fill="currentColor" /><circle cx="17.5" cy="10.5" r=".75" fill="currentColor" /><circle cx="8.5" cy="7.5" r=".75" fill="currentColor" /><circle cx="6.5" cy="12.5" r=".75" fill="currentColor" /><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.43-.18-.83-.44-1.12-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.56-2.5 5.56-5.55C21.97 6.01 17.46 2 12 2z" /></Icon> }
export function PointerIcon(props: IconProps) { return <Icon {...props}><path d="m4 4 7.07 17 2.51-7.39L21 11.07z" /></Icon> }
export function ShieldIcon(props: IconProps) { return <Icon {...props}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></Icon> }
export function CloudIcon(props: IconProps) { return <Icon {...props}><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9z" /></Icon> }
export function KeyboardIcon(props: IconProps) { return <Icon {...props}><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 13h.01M11 13h.01M15 13h.01M17 13h.01M7 16h10" /></Icon> }
export function ResetIcon(props: IconProps) { return <Icon {...props}><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" /></Icon> }
export function InfoIcon(props: IconProps) { return <Icon {...props}><circle cx="12" cy="12" r="9" /><path d="M12 16v-5M12 8h.01" /></Icon> }
export function GripIcon(props: IconProps) { return <Icon {...props}>{[5, 12, 19].map(y => [9, 15].map(x => <circle key={`${x} ${y}`} cx={x} cy={y} r="1" fill="currentColor" />))}</Icon> }
export function PipetteIcon(props: IconProps) { return <Icon {...props}><path d="m12 9-8.4 8.4A2 2 0 0 0 3 18.8V21h2.2a2 2 0 0 0 1.4-.6L15 12M10.5 7.5l6 6M13 10l4.2-4.2a2.1 2.1 0 1 1 3 3L16 13" /></Icon> }
