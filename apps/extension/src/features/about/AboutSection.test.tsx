import type { DiagnosticRecord } from '@limid/contracts/diagnostics'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { AboutSection } from './AboutSection'
import { diagnosticReport } from './diagnostic-report'

let root: Root, element: HTMLDivElement, listeners: Set<() => void>, records: DiagnosticRecord[]
const load = vi.fn<() => Promise<DiagnosticRecord[]>>(), writeText = vi.fn<(text: string) => Promise<void>>()
const failed: DiagnosticRecord = { at: Date.UTC(2026, 11, 27, 10, 30), text: 'translation.failed AUTH_INVALID HTTP 401 openai-chat', ms: 812 }

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    records = []
    listeners = new Set()
    load.mockReset().mockImplementation(async () => records)
    writeText.mockReset().mockResolvedValue()
    vi.stubGlobal('navigator', { userAgent: 'Test/1.0', clipboard: { writeText } })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})
afterEach(async () => { await act(async () => { root.unmount() }); element.remove(); vi.unstubAllGlobals() })

const render = (locale: 'en' | 'zh-CN' = 'en') => act(async () => {
    root.render(<StrictMode><LocaleProvider locale={locale}><AboutSection version="1.2.3" diagnostics={{ load, subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } } }} /></LocaleProvider></StrictMode>)
})
const click = (name: string) => act(async () => {
    const found = [...element.querySelectorAll('button')].find((item) => item.textContent === name)
    if (!found) throw new Error(`No button ${name}`)
    found.click()
})
const record = (...next: DiagnosticRecord[]) => act(async () => { records = next; for (const listener of listeners) listener() })
const report = () => element.querySelector('pre')!
const links = () => [...element.querySelectorAll('a')].map((link) => link.getAttribute('href'))

describe('diagnosticReport', () => {
    it('starts with the versions and lists the latest failure first', () => {
        expect(diagnosticReport([failed, { at: failed.at + 1000, text: 'sync.failed', count: 3 }], { version: '1.2.3', userAgent: 'Test/1.0', locale: 'zh-CN' })).toBe(`Limid 1.2.3
Test/1.0
Interface language: zh-CN

Failures in this browser session, latest first (UTC):
2026-12-27T10:30:01.000Z sync.failed x3
2026-12-27T10:30:00.000Z translation.failed AUTH_INVALID HTTP 401 openai-chat 812 ms`)
    })
})

describe('AboutSection', () => {
    it('shows the version and links to the policy in the interface language and to the feedback page', async () => {
        await render()
        expect(element.textContent).toContain('1.2.3')
        expect(links()).toEqual([expect.stringMatching(/^https:\/\/github\.com\/.+\/blob\/main\/PRIVACY\.md$/), expect.stringMatching(/^https:\/\/github\.com\/.+\/issues$/)])
        await render('zh-CN')
        expect(links()[0]).toMatch(/\/PRIVACY\.zh-CN\.md$/)
    })

    it('copies exactly what it shows, and says so until something new is recorded', async () => {
        await render()
        expect(element.textContent).toContain('Nothing recorded so far.')
        await record(failed)
        expect(element.textContent).toContain('Entries now: 1')
        expect(report().closest('[hidden]')).not.toBeNull()
        await click('Show')
        expect(report().closest('[hidden]')).toBeNull()
        await click('Copy')
        expect(writeText).toHaveBeenCalledExactlyOnceWith(report().textContent)
        expect(report().textContent).toContain('translation.failed AUTH_INVALID HTTP 401 openai-chat 812 ms')
        expect(element.querySelector('[role="status"]')?.textContent).toBe('Copied')
        await record(failed, { at: failed.at + 1, text: 'history.write-failed' })
        expect(element.querySelector('[role="status"]')?.textContent).toBe('')
        await click('Copy')
        expect(writeText.mock.lastCall?.[0]).toContain('history.write-failed')
    })

    it('opens the text for copying by hand when the clipboard is not available', async () => {
        writeText.mockRejectedValue(new Error('denied'))
        await render()
        await click('Copy')
        expect(element.querySelector('[role="alert"]')?.textContent).toBe('Could not copy. Select the text below to copy it manually.')
        expect(report().closest('[hidden]')).toBeNull()
    })

    it('does not call unreadable entries an empty list', async () => {
        load.mockRejectedValue(new Error('no storage'))
        await render()
        expect(element.textContent).toContain('The entries could not be read.')
        expect(element.textContent).not.toContain('Nothing recorded so far.')
        load.mockResolvedValue([failed])
        await record(failed)
        expect(element.textContent).toContain('Entries now: 1')
    })
})
