const paths = {
    speaker: 'M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14',
    stop: 'M6 6h12v12H6z',
}

/** Native DOM decoration for the independent, React-free lookup script. */
export function labelLookupButton(button: HTMLButtonElement, label: string, kind: keyof typeof paths): void {
    const doc = button.ownerDocument, ns = 'http://www.w3.org/2000/svg'
    const svg = doc.createElementNS(ns, 'svg'), shape = doc.createElementNS(ns, 'path')
    for (const [key, value] of Object.entries({ class: 'ui-icon', width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(key, value)
    shape.setAttribute('d', paths[kind]); svg.append(shape)
    button.replaceChildren(svg, doc.createTextNode(label))
}
