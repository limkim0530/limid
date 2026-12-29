import { guessLanguageByScript } from '@limid/core/speech'
import type { TranslationLanguage } from './word-hover-api'
import { languageName } from '../../i18n/language-names'
import { CHEVRON_RIGHT_PATH, CLOSE_PATH, SPEAKER_PATH, STAR_PATH, STOP_PATH } from '../../ui/icon-paths'
import { describeWordPreview, encodeWordPreview, parseWordPreview, type WordPreview } from '@limid/core/word-lookup'
import { createTranslationPortClient, TRANSLATION_PORT_NAME, type TranslationPortClient, type TranslationStreamHandle, type TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import type { SpeechOperation } from '../speech/use-speech'
import type { WordHoverHandle, WordHoverOptions } from './word-hover-api'
import { currentWordHit, sameWordHit, wordHitAt, type WordHit } from './word-hit-target'
import { createWordPreviewCache, type WordPreviewFailure } from './word-hover-state'
import { wordHoverMessages } from './word-hover-messages'
import css from './word-hover.css?inline'

let serial = 0

function failure(error: Parameters<TranslationStreamHandlers['onFailed']>[0]): WordPreviewFailure {
    if (error.reason === 'word-preview-disabled') return 'disabled'
    if (error.reason === 'word-preview-settings-changed') return 'settings'
    if (error.reason === 'word-preview-busy') return 'busy'
    if (error.code === 'REQUEST_TIMEOUT') return 'timeout'
    if (error.code === 'CONFIG_INVALID') return 'config'
    return 'unavailable'
}

const paths = {
    pronounce: SPEAKER_PATH,
    stop: STOP_PATH,
    save: STAR_PATH,
    close: CLOSE_PATH,
    details: CHEVRON_RIGHT_PATH,
}

function icon(button: HTMLButtonElement, name: keyof typeof paths, label: string): void {
    if (button.title === label && button.dataset.icon === name) return
    button.title = label
    button.setAttribute('aria-label', label)
    button.dataset.icon = name
    const svg = button.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    const path = button.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', paths[name])
    svg.append(path)
    button.replaceChildren(...(name === 'details' ? [label, svg] : [svg]))
}
export function mountWordHoverUi(initial: WordHoverOptions): WordHoverHandle {
    let options = initial
    const root = initial.root, owner = initial.owner
    const cache = createWordPreviewCache()
    const document = root.ownerDocument, window = document.defaultView
    const overlay = root.getRootNode() instanceof ShadowRoot ? root.getRootNode() : root.parentElement
    if (!window || !overlay) throw new Error('Word lookup is unavailable')
    const style = document.createElement('style')
    // The registry is document-wide, including the Quick shadow tree.
    const name = 'ai-word-' + crypto.getRandomValues(new Uint32Array(3)).join('-')
    style.textContent = css.replaceAll('ai-word-range', name)
    let mark: Highlight | undefined
    let markedLeaf: HTMLElement | undefined
    const unmark = (): void => {
        if (mark && CSS.highlights.get(name) === mark) CSS.highlights.delete(name)
        markedLeaf?.removeAttribute('data-ai-word-active')
        mark = undefined
        markedLeaf = undefined
    }
    const highlight = (hit: WordHit): void => {
        const range = document.createRange()
        range.setStart(hit.node, hit.start)
        range.setEnd(hit.node, hit.end)
        mark = new Highlight(range)
        CSS.highlights.set(name, mark)
        markedLeaf = hit.node.parentElement ?? undefined
        markedLeaf?.setAttribute('data-ai-word-active', '')
    }
    overlay.appendChild(style)
    let retired = false
    let candidate: WordHit | undefined
    let crossing: WordHit | undefined
    let hoverTimer: ReturnType<typeof setTimeout> | undefined
    let hideTimer: ReturnType<typeof setTimeout> | undefined
    let animation: number | undefined
    let pointer: { leaf: Element | undefined; x: number; y: number } | undefined
    let down: { hit: WordHit; pointerId: number; x: number; y: number } | undefined
    let click: WordHit | undefined
    let popup: HTMLDivElement | undefined
    let term = ''
    let value: WordPreview | undefined
    let valueLanguage: TranslationLanguage | undefined
    let reason: WordPreviewFailure | undefined
    let savedId: string | undefined
    let vocabularyError: 'checkFailed' | 'saveFailed' | 'removeFailed' | undefined
    let writing = false
    let recheck = false
    let lookupTicket: object | undefined
    let wordOperation: SpeechOperation | undefined
    let wordTarget: `word:${string}` | undefined
    let active: { identity: object; term: string; client: TranslationPortClient; handle?: TranslationStreamHandle; timer: ReturnType<typeof setTimeout> } | undefined
    let nodes: { title: HTMLHeadingElement; ai: HTMLParagraphElement; phonetic: HTMLSpanElement; meanings: HTMLOListElement; status: HTMLParagraphElement; retry: HTMLButtonElement; pronounce: HTMLButtonElement; save: HTMLButtonElement; details: HTMLButtonElement; close: HTMLButtonElement; notice: HTMLParagraphElement } | undefined
    let renderedValue: WordPreview | undefined
    let renderedLocale: string | undefined
    const current = (): boolean => !retired && options.owner === owner && options.current() && root.isConnected
    const eligible = (): boolean => current() && !!candidate && currentWordHit(root, candidate)
    const key = (word: string): string => JSON.stringify([options.revision, options.providerId, options.modelId, options.targetLanguage,
        options.autoTargets?.first, options.autoTargets?.second, options.lookupSourceLanguage, word])
    const clearTimers = (): void => { clearTimeout(hoverTimer); clearTimeout(hideTimer); hoverTimer = undefined; hideTimer = undefined; crossing = undefined }
    const stopWord = (): void => { const operation = wordOperation; wordOperation = undefined; wordTarget = undefined; if (operation) options.reader.stop(operation) }
    const cancelPreview = (): void => {
        const previous = active
        active = undefined
        if (previous) { clearTimeout(previous.timer); previous.handle?.cancel(); previous.client.dispose() }
    }
    const dismiss = (): void => {
        if (animation !== undefined) { window.cancelAnimationFrame(animation); animation = undefined }
        clearTimers()
        cancelPreview()
        stopWord()
        lookupTicket = undefined
        down = undefined; click = undefined; candidate = undefined; pointer = undefined
        document.removeEventListener('pointermove', outsideMove, true)
        document.removeEventListener('pointerleave', scheduleHide)
        unmark()
        popup?.remove(); popup = undefined; nodes = undefined; renderedValue = undefined; renderedLocale = undefined
        term = ''; value = undefined; valueLanguage = undefined; reason = undefined
        savedId = undefined; writing = false; recheck = false; vocabularyError = undefined
    }
    const scheduleHide = (): void => {
        unmark()
        pointer = undefined
        if (animation !== undefined) { window.cancelAnimationFrame(animation); animation = undefined }
        clearTimeout(hoverTimer); hoverTimer = undefined; crossing = undefined
        if (!popup) { candidate = undefined; return }
        if (hideTimer !== undefined) return
        hideTimer = setTimeout(() => dismiss(), 180)
    }
    const position = (): void => {
        if (!popup || !candidate) return
        const rect = candidate.rect
        const width = document.documentElement.clientWidth || window.innerWidth, height = document.documentElement.clientHeight || window.innerHeight
        popup.style.maxWidth = `${Math.max(0, width - 16)}px`; popup.style.maxHeight = `${Math.max(0, height - 16)}px`
        const box = popup.getBoundingClientRect()
        const gap = 3
        const top = rect.bottom + gap + box.height <= height - 8 ? rect.bottom + gap : rect.top - box.height - gap
        const center = rect.width > box.width ? candidate.x : rect.left + rect.width / 2
        popup.style.left = `${Math.max(8, Math.min(center - box.width / 2, width - box.width - 8))}px`
        popup.style.top = `${Math.max(8, Math.min(top, height - box.height - 8))}px`
    }
    const refreshSaved = (): void => {
        if (!value || !eligible()) return
        // Worker notifications may precede the reply to our own write.
        if (lookupTicket) { recheck = true; return }
        void updateVocabulary(false)
    }
    const render = (): void => {
        if (!nodes || !popup) return
        const t = wordHoverMessages[options.locale]
        nodes.title.textContent = term
        nodes.ai.textContent = valueLanguage ? `${t.ai} · ${languageName(valueLanguage.targetLanguage, options.locale)}` : t.ai
        nodes.retry.textContent = t.retry
        icon(nodes.details, 'details', t.details)
        icon(nodes.close, 'close', t.close)
        nodes.phonetic.textContent = value?.phonetic ?? ''; nodes.phonetic.hidden = !value?.phonetic
        if (value !== renderedValue || options.locale !== renderedLocale) {
            nodes.meanings.replaceChildren(...(value?.meanings.map(item => {
                const li = document.createElement('li')
                const part = document.createElement('span'); part.className = 'ai-word-muted'; part.textContent = `${t[item.partOfSpeech]} — `
                li.append(part, document.createTextNode(item.definition)); return li
            }) ?? []))
            renderedValue = value; renderedLocale = options.locale
        }
        nodes.status.textContent = active ? t.loading : reason ? t[reason] : ''
        nodes.status.hidden = !nodes.status.textContent
        const reading = options.reader.getState()
        const speaking = reading.status === 'speaking' && reading.target === wordTarget && reading.operation === wordOperation
        icon(nodes.pronounce, speaking ? 'stop' : 'pronounce', speaking ? t.stop : t.pronounce)
        nodes.pronounce.hidden = !options.reader.available
        nodes.pronounce.setAttribute('aria-pressed', String(speaking))
        const label = savedId ? (writing ? t.removing : t.remove) : (writing ? t.saving : t.save)
        icon(nodes.save, 'save', vocabularyError === 'checkFailed' ? t.retry : label)
        nodes.save.setAttribute('aria-busy', String(!!lookupTicket))
        nodes.save.disabled = !value || !!lookupTicket
        nodes.save.setAttribute('aria-pressed', String(!!savedId))
        nodes.retry.hidden = !reason
        nodes.retry.disabled = !!active
        nodes.notice.textContent = vocabularyError ? t[vocabularyError] : reading.status === 'failed' && reading.target === wordTarget && reading.operation === wordOperation ? t.speechFailed : ''
        nodes.notice.hidden = !nodes.notice.textContent
        position()
    }
    const createPopup = (): void => {
        if (popup) return
        popup = document.createElement('div'); popup.className = 'ai-word-popup'; popup.setAttribute('role', 'dialog'); popup.setAttribute('aria-modal', 'false')
        const container = popup
        const id = `ai-word-${++serial}`
        const title = document.createElement('h3'); title.id = id; popup.setAttribute('aria-labelledby', id)
        const ai = document.createElement('p'); ai.className = 'ai-word-muted'
        const phonetic = document.createElement('span'), meanings = document.createElement('ol'), status = document.createElement('p'), notice = document.createElement('p')
        status.setAttribute('role', 'status'); notice.setAttribute('role', 'status')
        phonetic.className = 'ai-word-muted'
        const ownsPopup = (): boolean => popup === container && container.isConnected && current()
        const makeButton = (action: () => void): HTMLButtonElement => { const button = document.createElement('button'); button.type = 'button'; button.addEventListener('click', () => { if (ownsPopup()) action() }); return button }
        const retry = makeButton(() => query(true)), pronounce = makeButton(pronounceWord)
        const save = makeButton(() => { void updateVocabulary(vocabularyError !== 'checkFailed') })
        const details = makeButton(openDetails), close = makeButton(dismiss)
        const head = document.createElement('div'), word = document.createElement('div'), actions = document.createElement('div')
        pronounce.className = 'speak-button'; save.className = 'save-button'; retry.className = details.className = 'accent small'
        head.className = 'ai-word-head'; word.className = 'ai-word-term'; actions.className = 'ai-word-actions'
        word.append(title, phonetic); actions.append(pronounce, save, close); head.append(word, actions)
        const footer = document.createElement('div'); footer.className = 'ai-word-footer'; footer.append(details)
        popup.append(head, ai, meanings, status, retry, notice, footer)
        popup.addEventListener('pointerenter', () => { if (ownsPopup()) clearTimers() })
        popup.addEventListener('pointerleave', () => { if (ownsPopup()) scheduleHide() })
        document.addEventListener('pointermove', outsideMove, true)
        document.addEventListener('pointerleave', scheduleHide)
        nodes = { title, ai, phonetic, meanings, status, retry, pronounce, save, details, close, notice }
        overlay.appendChild(popup)
    }
    const query = (retry = false): void => {
        if (!eligible()) return
        if (active?.term === term) return
        if (!retry) {
            const hit = cache.get(key(term))
            if (hit) {
                value = hit.kind === 'ready' ? parseWordPreview(hit.canonical) : undefined
                valueLanguage = hit.kind === 'ready' ? hit.language : undefined
                reason = hit.kind === 'failed' ? hit.reason : undefined
                render(); refreshSaved(); return
            }
        }
        cancelPreview()
        value = undefined; reason = undefined; savedId = undefined; vocabularyError = undefined
        valueLanguage = undefined
        let resolvedLanguage: TranslationLanguage | undefined
        const client = createTranslationPortClient({ connect: () => chrome.runtime.connect({ name: TRANSLATION_PORT_NAME }) }), identity = {}, word = term, cacheKey = key(word)
        const owns = (): boolean => active?.identity === identity && term === word && eligible()
        const settle = (preview: WordPreview | undefined, failed: WordPreviewFailure | undefined): void => {
            if (!owns()) return
            const previous = active
            if (!previous) return
            active = undefined; clearTimeout(previous.timer); previous.client.dispose()
            value = preview; reason = failed
            valueLanguage = preview ? resolvedLanguage : undefined
            cache.set(cacheKey, preview ? { kind: 'ready', canonical: encodeWordPreview(preview), ...(resolvedLanguage ? { language: { ...resolvedLanguage } } : {}) } : { kind: 'failed', reason: failed ?? 'unavailable' })
            render(); refreshSaved()
        }
        const timer = setTimeout(() => { if (!owns()) return; const old = active; settle(undefined, 'timeout'); old?.handle?.cancel() }, 25_000)
        active = { identity, term: word, client, timer }
        render()
        const handle = client.start({ text: word, sourceLanguage: 'auto', targetLanguage: options.targetLanguage,
            ...(options.targetLanguage === 'auto' && options.autoTargets ? { autoTargets: { ...options.autoTargets } } : {}),
            ...(options.lookupSourceLanguage ? { lookupSourceLanguage: options.lookupSourceLanguage } : {}),
            providerId: options.providerId, modelId: options.modelId, actionId: 'translate', wordLookup: 'preview', settingsRevision: options.revision }, {
            onDelta: () => settle(undefined, 'unavailable'),
            onResolved: resolution => { if (owns()) resolvedLanguage = { ...resolution.language } },
            onCompleted: result => { const parsed = result.truncated || options.targetLanguage === 'auto' && !resolvedLanguage ? undefined : parseWordPreview(result.text); settle(parsed, parsed ? undefined : 'unavailable') },
            onFailed: error => settle(undefined, failure(error)),
            onCancelled: () => settle(undefined, 'unavailable'),
        })
        if (active?.identity === identity) active.handle = handle
    }
    const openDetails = (): boolean => {
        if (!eligible()) return false
        const accepted = options.openDetails({ text: term, sourceLanguage: 'auto', targetLanguage: options.targetLanguage,
            ...(options.targetLanguage === 'auto' && options.autoTargets ? { autoTargets: { ...options.autoTargets } } : {}),
            ...(options.lookupSourceLanguage ? { lookupSourceLanguage: options.lookupSourceLanguage } : {}),
            providerId: options.providerId, modelId: options.modelId, actionId: 'translate', wordLookup: 'details' })
        if (accepted) dismiss()
        return accepted
    }
    const pronounceWord = (): void => {
        if (!eligible() || !options.reader.available) return
        const reading = options.reader.getState()
        if (reading.status === 'speaking' && reading.target === wordTarget && reading.operation === wordOperation) { stopWord(); render(); return }
        wordTarget = `word:${++serial}`
        wordOperation = options.reader.speak(wordTarget, term, valueLanguage?.sourceLanguage ?? guessLanguageByScript(term))
        render()
    }
    const updateVocabulary = async (toggle: boolean): Promise<void> => {
        if (!eligible() || !value || lookupTicket) return
        const word = term, preview = value, ticket = {}, id = savedId
        const sourceLanguage = valueLanguage?.sourceLanguage ?? 'auto'
        lookupTicket = ticket
        writing = toggle
        vocabularyError = undefined
        render()
        let next: string | undefined
        let failed = false
        try {
            if (!toggle) next = await options.lookupId(word, sourceLanguage)
            else if (id) await options.forget(id)
            else {
                const targetLanguage = valueLanguage?.targetLanguage ?? options.targetLanguage
                if (targetLanguage === 'auto') throw new Error('Missing preview language')
                next = await options.collect({ term: word, description: describeWordPreview(word, preview), sourceLanguage, targetLanguage })
            }
        } catch { failed = true }
        if (lookupTicket !== ticket || term !== word || value !== preview || !eligible()) return
        lookupTicket = undefined
        writing = false
        if (failed) vocabularyError = !toggle ? 'checkFailed' : id ? 'removeFailed' : 'saveFailed'
        else savedId = next
        if (recheck) { recheck = false; refreshSaved() }
        else render()
    }
    const selected = (): boolean => {
        const scope = root.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null }
        const selection = scope.getSelection?.() ?? document.getSelection()
        return selection?.isCollapsed === false && (root.contains(selection.anchorNode) || root.contains(selection.focusNode) || scope.host === selection.anchorNode)
    }
    const leaf = (event: Event): Element | undefined => event.composedPath().find((item): item is Element => item instanceof Element && item.matches('[data-ai-word-text]'))
    // The triangle from the pointer to the near edge can cross text. The gap itself
    // stays open even when the mouse stops, without an overlay that intercepts clicks.
    const popupRoute = (x: number, y: number): 'gap' | 'approach' | undefined => {
        if (!popup || !candidate) return
        const box = popup.getBoundingClientRect(), { rect } = candidate
        if (x >= box.left && x <= box.right && ((y >= rect.bottom && y <= box.top) || (y <= rect.top && y >= box.bottom))) return 'gap'
        const edge = box.top >= rect.bottom ? box.top : box.bottom
        const progress = (y - candidate.y) / (edge - candidate.y)
        if (progress > 0 && progress < 1
            && x >= candidate.x + (box.left - candidate.x) * progress
            && x <= candidate.x + (box.right - candidate.x) * progress) return 'approach'
    }
    const outsideMove = (event: PointerEvent): void => {
        if (!event.isTrusted) return
        const path = event.composedPath()
        if (!popup || path.includes(root) || path.includes(popup)) return
        if (event.pointerType === 'mouse' && !event.buttons && popupRoute(event.clientX, event.clientY)) clearTimers()
        else scheduleHide()
    }
    const showPreview = (): void => {
        if (crossing) {
            const hit = crossing
            dismiss(); candidate = hit; term = hit.term
        }
        if (!eligible()) { dismiss(); return }
        if (!mark && candidate) highlight(candidate)
        createPopup(); query()
    }
    const pointerMove = (event: PointerEvent): void => {
        if (!event.isTrusted) return
        if (event.pointerType !== 'mouse') { dismiss(); return }
        if (event.buttons || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || selected() || !current()) { dismiss(); return }
        pointer = { leaf: leaf(event), x: event.clientX, y: event.clientY }
        if (animation !== undefined) return
        animation = window.requestAnimationFrame(() => {
            animation = undefined
            const latest = pointer
            if (!latest || !current()) { dismiss(); return }
            const route = popupRoute(latest.x, latest.y)
            const hit = latest.leaf ? wordHitAt(root, latest.leaf, latest.x, latest.y) : undefined
            if (route === 'gap' || (route === 'approach' && !hit)) { unmark(); clearTimers(); return }
            if (!hit) { scheduleHide(); return }
            clearTimeout(hideTimer); hideTimer = undefined
            const same = sameWordHit(candidate, hit)
            if (sameWordHit(crossing, hit)) return
            if (!same && route === 'approach') {
                clearTimers(); unmark(); highlight(hit)
                crossing = hit
                hoverTimer = setTimeout(showPreview, 300)
                return
            }
            if (crossing) { clearTimers(); unmark() }
            if (!same) { dismiss(); candidate = hit; term = hit.term }
            else candidate = hit
            if (!mark) highlight(hit)
            if (same && (popup || hoverTimer !== undefined)) { position(); return }
            hoverTimer = setTimeout(showPreview, 300)
        })
    }
    const pointerDown = (event: PointerEvent): void => {
        down = undefined; click = undefined
        if (!event.isTrusted || !event.isPrimary || event.pointerType !== 'mouse' || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || selected() || !current()) return
        const target = leaf(event), hit = target ? wordHitAt(root, target, event.clientX, event.clientY) : undefined
        if (hit) down = { hit, pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    }
    const pointerUp = (event: PointerEvent): void => {
        const previous = down; down = undefined
        if (!event.isTrusted || !event.isPrimary || event.pointerType !== 'mouse' || previous?.pointerId !== event.pointerId || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
            || Math.hypot(event.clientX - previous.x, event.clientY - previous.y) > 4 || selected() || !current()) return
        const target = leaf(event), hit = target ? wordHitAt(root, target, event.clientX, event.clientY) : undefined
        if (hit && sameWordHit(hit, previous.hit)) click = hit
    }
    const onClick = (event: MouseEvent): void => {
        const hit = click; click = undefined
        if (!hit || !event.isTrusted || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || selected() || !current() || !currentWordHit(root, hit)) return
        const target = leaf(event)
        if (!target || !sameWordHit(wordHitAt(root, target, event.clientX, event.clientY), hit)) return
        candidate = hit; term = hit.term
        if (openDetails()) { event.preventDefault(); event.stopPropagation() }
    }
    const outside = (event: Event): void => { if (!event.composedPath().includes(root) && (!popup || !event.composedPath().includes(popup))) dismiss() }
    const scroll = (event: Event): void => {
        if (popup && event.composedPath().includes(popup)) return
        dismiss()
    }
    const keydown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape' && (popup || candidate)) { event.preventDefault(); event.stopPropagation(); dismiss() }
    }
    const selectionChanged = (): void => { if (candidate && selected()) dismiss() }
    const hidden = (): void => { if (document.hidden) dismiss() }
    const pagehide = (): void => handle.retire()
    const viewportChanged = (): void => dismiss()
    root.addEventListener('pointermove', pointerMove)
    root.addEventListener('pointerleave', scheduleHide)
    root.addEventListener('pointerdown', pointerDown)
    root.addEventListener('pointerup', pointerUp)
    root.addEventListener('click', onClick, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', keydown, true)
    document.addEventListener('scroll', scroll, true)
    if (overlay instanceof ShadowRoot) overlay.addEventListener('scroll', scroll, true)
    document.addEventListener('selectionchange', selectionChanged)
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('resize', viewportChanged)
    window.addEventListener('blur', viewportChanged)
    window.addEventListener('pagehide', pagehide)
    const mutations = new MutationObserver(() => dismiss())
    mutations.observe(root, { childList: true, characterData: true, subtree: true })
    const stopSubscription = options.subscribe?.(refreshSaved)
    const handle: WordHoverHandle = {
        update(next) {
            if (next.owner !== owner || next.revision !== options.revision || next.root !== root) { handle.retire(); return }
            if (next.presentation !== options.presentation) dismiss()
            options = next
            if (!current()) dismiss()
            else render()
        },
        dismiss,
        retire() {
            if (retired) return
            root.removeAttribute('data-ai-word-ready')
            dismiss(); retired = true; cache.clear(); stopSubscription?.(); mutations.disconnect(); style.remove()
            if (animation !== undefined) window.cancelAnimationFrame(animation)
            root.removeEventListener('pointermove', pointerMove); root.removeEventListener('pointerleave', scheduleHide)
            root.removeEventListener('pointerdown', pointerDown); root.removeEventListener('pointerup', pointerUp); root.removeEventListener('click', onClick, true)
            document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', keydown, true); document.removeEventListener('scroll', scroll, true)
            if (overlay instanceof ShadowRoot) overlay.removeEventListener('scroll', scroll, true)
            document.removeEventListener('selectionchange', selectionChanged)
            document.removeEventListener('visibilitychange', hidden); window.removeEventListener('resize', viewportChanged); window.removeEventListener('blur', viewportChanged); window.removeEventListener('pagehide', pagehide)
        },
    }
    root.setAttribute('data-ai-word-ready', '')
    return handle
}
