import { createLowlight } from 'lowlight'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import json from 'highlight.js/lib/languages/json'
import css from 'highlight.js/lib/languages/css'
import xml from 'highlight.js/lib/languages/xml'
import bash from 'highlight.js/lib/languages/bash'
import sql from 'highlight.js/lib/languages/sql'
import yaml from 'highlight.js/lib/languages/yaml'
import java from 'highlight.js/lib/languages/java'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import go from 'highlight.js/lib/languages/go'
import rust from 'highlight.js/lib/languages/rust'
import { codeLanguage, MAX_CODE_LENGTH, type CodeRenderer } from './renderer-api'

const lowlight = createLowlight({ javascript, typescript, python, json, css, xml, bash, sql, yaml, java, c, cpp, csharp, go, rust })
type HighlightNode = ReturnType<typeof lowlight.highlight>['children'][number]

/** Only text and spans with library-generated token classes can enter the result. */
function appendNodes(parent: Node, nodes: readonly HighlightNode[], document: Document): void {
    for (const node of nodes) {
        if (node.type === 'text') parent.appendChild(document.createTextNode(node.value))
        else if (node.type === 'element' && node.tagName === 'span') {
            const span = document.createElement('span')
            const names = node.properties.className
            if (Array.isArray(names)) span.className = names.filter((name): name is string => typeof name === 'string' && /^(?:hljs-)?[a-z][a-z0-9_-]*$/.test(name)).join(' ')
            appendNodes(span, node.children, document)
            parent.appendChild(span)
        }
    }
}

export const codeRenderer: CodeRenderer = {
    render(element, text, language) {
        const name = codeLanguage(language)
        if (!name || text.length > MAX_CODE_LENGTH) return false
        try {
            const tree = lowlight.highlight(name, text)
            const fragment = element.ownerDocument.createDocumentFragment()
            appendNodes(fragment, tree.children, element.ownerDocument)
            if (fragment.textContent !== text) return false
            element.replaceChildren(fragment)
            return true
        } catch {
            return false
        }
    },
}
