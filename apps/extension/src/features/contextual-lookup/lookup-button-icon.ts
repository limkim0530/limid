import { SPEAKER_PATH, STOP_PATH } from '../../ui/icon-paths'

const paths = { speaker: SPEAKER_PATH, stop: STOP_PATH }

/** Native DOM decoration for the independent, React-free lookup script. */
export function labelLookupButton(button: HTMLButtonElement, label: string, kind: keyof typeof paths): void {
    const doc = button.ownerDocument, ns = 'http://www.w3.org/2000/svg'
    const svg = doc.createElementNS(ns, 'svg'), shape = doc.createElementNS(ns, 'path')
    for (const [key, value] of Object.entries({ class: 'ui-icon', width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(key, value)
    shape.setAttribute('d', paths[kind]); svg.append(shape)
    button.replaceChildren(svg, doc.createTextNode(label))
}
