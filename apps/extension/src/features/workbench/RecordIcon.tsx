import { BackIcon, ChevronDownIcon, ChevronUpIcon, SearchIcon, WriteIcon } from '../../ui/icons'

export function RecordIcon({ name }: Readonly<{ name: 'search' | 'down' | 'up' | 'back' | 'write' }>) {
    const Component = { search: SearchIcon, down: ChevronDownIcon, up: ChevronUpIcon, back: BackIcon, write: WriteIcon }[name]
    return <Component />
}
