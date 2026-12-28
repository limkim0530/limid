import { BackIcon, ChevronDownIcon, ChevronUpIcon, SearchIcon, SpeakerIcon, StarIcon, StopIcon, WriteIcon } from '../../ui/icons'

export function RecordIcon({ name, filled = false }: Readonly<{ name: 'search' | 'down' | 'up' | 'star' | 'listen' | 'stop' | 'back' | 'write'; filled?: boolean }>) {
    if (name === 'star') return <StarIcon filled={filled} />
    const Component = { search: SearchIcon, down: ChevronDownIcon, up: ChevronUpIcon, listen: SpeakerIcon, stop: StopIcon, back: BackIcon, write: WriteIcon }[name]
    return <Component />
}
