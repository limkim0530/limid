import type { ComponentProps } from 'react'
import { SpeakerIcon, StarIcon, StopIcon } from './icons'

type ButtonProps = Omit<ComponentProps<'button'>, 'type' | 'aria-pressed'>

/** Saves a word or marks a record with a star. `buttons.css` fills the star while `saved`. */
export function SaveButton({ saved, className = '', children, ...props }: ButtonProps & { readonly saved: boolean }) {
    return <button {...props} type="button" className={`${className} save-button`} aria-pressed={saved}><StarIcon />{children}</button>
}

/** Reads text aloud, and stops while `speaking`. */
export function SpeakButton({ speaking, className = '', children, ...props }: ButtonProps & { readonly speaking: boolean }) {
    return <button {...props} type="button" className={`${className} speak-button`} aria-pressed={speaking}>{speaking ? <StopIcon /> : <SpeakerIcon />}{children}</button>
}
