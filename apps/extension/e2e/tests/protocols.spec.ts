import { choosePageSelect, pageSelectOptions } from '../fixtures/page-controls'
import type { BrowserContext, Page } from '@playwright/test'
import { card, expect, retryTranslation, selectElementText, test, trigger } from '../fixtures/extension'

/**
 * Native Anthropic Messages and Gemini GenerateContent protocols. The fixture server speaks both protocols on the
 * loopback origin the e2e manifest pre-authorizes.
 */

async function openWorkspace(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original' })).toBeVisible()
    return page
}

async function translate(page: Page, text = 'A sentence to translate.'): Promise<void> {
    await page.getByRole('textbox', { name: 'Original' }).fill(text)
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
}

async function historyCount(page: Page): Promise<number> {
    return page.evaluate(async () => {
        const response: unknown = await chrome.runtime.sendMessage({ version: 1, type: 'history.stats' })
        const payload = (response as { payload?: { count?: number } }).payload
        return payload?.count ?? -1
    })
}

test.describe('Anthropic Messages', () => {
    test('streams through the workspace with the version header, top-level system and max_tokens', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'anthropic-messages', apiKey: 'sk-ok' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(page.locator('.translation-result')).toHaveText('敏捷的棕色狐狸跳过了懒狗。')
        const sent = server.requests[0]!
        expect(sent.protocol).toBe('anthropic-messages')
        expect(sent.url).toBe('/v1/messages')
        expect(sent.headers['x-api-key']).toBe('sk-ok')
        expect(sent.headers['anthropic-version']).toBe('2023-06-01')
        expect(sent.headers.authorization).toBeUndefined()
        const body = sent.body as Record<string, unknown>
        expect(body.model).toBe('claude-opus-5')
        expect(body.stream).toBe(true)
        expect(body.max_tokens).toBe(128_000)
        expect(typeof body.system).toBe('string')
        expect((body.messages as { role: string }[]).map((m) => m.role)).toEqual(['user'])
        expect(body).not.toHaveProperty('thinking')
        expect(JSON.stringify(body)).not.toContain('sk-ok')
        expect(await historyCount(page)).toBe(1)
    })

    test('effort and budget preferences compile into the thinking fields of their model family', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'anthropic-messages', apiKey: 'sk-ok', model: 'claude-opus-5', reasoning: { mode: 'effort', value: 'xhigh' } })
        let page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests[0]!.body).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'xhigh' } })
        await page.close()

        await configureProvider({ protocol: 'anthropic-messages', apiKey: 'sk-ok', model: 'claude-haiku-4-5', reasoning: { mode: 'budget', tokens: 2048 } })
        page = await openWorkspace(context, extensionId)
        await translate(page, 'Budget please.')
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        const body = server.requests[1]!.body as Record<string, unknown>
        expect(body).toMatchObject({ model: 'claude-haiku-4-5', max_tokens: 64_000, thinking: { type: 'enabled', budget_tokens: 2048 } })
        expect(body).not.toHaveProperty('output_config')
    })

    test('a refusal is CONTENT_BLOCKED: partial text stays, no Retry, nothing saved to history', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ protocol: 'anthropic-messages', apiKey: 'sk-blocked' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
        await expect(page.getByRole('alert')).toHaveAttribute('data-code', 'CONTENT_BLOCKED')
        await expect(page.locator('.translation-result')).toContainText('敏捷')
        await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
        await expect(page.getByRole('alert').getByRole('button', { name: 'Open settings' })).toBeVisible()
        expect(await historyCount(page)).toBe(0)
    })

    test('an authentication failure is AUTH_INVALID with a settings shortcut', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'anthropic-messages', apiKey: 'sk-401' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.getByRole('alert')).toHaveAttribute('data-code', 'AUTH_INVALID')
        await expect(page.getByRole('alert').getByRole('button', { name: 'Open settings' })).toBeVisible()
        expect(server.requests).toHaveLength(1)
    })

    test('the Quick UI translates through an Anthropic provider and Stop aborts the request', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ protocol: 'anthropic-messages', apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        server.holdNextStream()
        await trigger(page).click()
        await expect(card(page).locator('.ai-card__text')).toContainText('敏捷')
        await card(page).getByRole('button', { name: 'Stop' }).click()
        await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
        await expect.poll(() => server.requests[0]?.aborted, { timeout: 5_000 }).toBe(true)
        expect(server.requests[0]?.protocol).toBe('anthropic-messages')
        const html = await page.content()
        expect(html).not.toContain('sk-ok')
        expect(html).not.toContain('anthropic-version')
    })
})

test.describe('Bearer gateway and endpoint mismatch', () => {
    test('the Bearer dialect authenticates with Authorization only and streams like the x-api-key dialect', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'anthropic-messages', apiKey: 'sk-ok', dialect: 'custom-bearer' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(page.locator('.translation-result')).toHaveText('敏捷的棕色狐狸跳过了懒狗。')
        const sent = server.requests[0]!
        expect(sent.protocol).toBe('anthropic-messages')
        expect(sent.url).toBe('/v1/messages')
        expect(sent.headers.authorization).toBe('Bearer sk-ok')
        expect(sent.headers['x-api-key']).toBeUndefined()
        expect(sent.headers['anthropic-version']).toBe('2023-06-01')
        expect(JSON.stringify(sent.body)).not.toContain('sk-ok')
    })

    test('the Bearer dialect accepts an empty key: connection test and translation both run without an Authorization header', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'anthropic-messages', apiKey: '', dialect: 'custom-bearer' })
        const options = await context.newPage()
        await options.goto(`chrome-extension://${extensionId}/options.html`)
        await options.getByRole('button', { name: 'Test connection', exact: true }).click()
        await expect(options.getByRole('status').filter({ hasText: 'Connection successful' })).toBeVisible()
        await options.close()
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(2)
        for (const sent of server.requests) {
            expect(sent.headers.authorization).toBeUndefined()
            expect(sent.headers['x-api-key']).toBeUndefined()
        }
    })

    test('an Anthropic provider pointed at a Gemini endpoint explains the protocol mismatch instead of a generic rejection', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'anthropic-messages', apiKey: 'sk-ok', basePath: '/gemini-shaped' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
        const alert = page.getByRole('alert')
        await expect(alert).toHaveAttribute('data-code', 'CONFIG_INVALID')
        await expect(alert).toContainText('The endpoint replied in another API’s format. Check that the base URL matches the selected protocol')
        await expect(alert).not.toContainText('max_tokens')
        await expect(alert.getByRole('button', { name: 'Open settings' })).toBeVisible()
        // The fixture never records a mismatch call as a protocol request.
        expect(server.requests).toHaveLength(0)
    })

    test('a base URL that serves a web page is reported as not an API', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok', basePath: '/html' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
        const alert = page.getByRole('alert')
        await expect(alert).toHaveAttribute('data-code', 'CONFIG_INVALID')
        await expect(alert).toContainText('The base URL returned a web page instead of an API response. Check the base URL.')
        await expect(alert).not.toContainText('Welcome to the gateway')
        await expect(alert.getByRole('button', { name: 'Open settings' })).toBeVisible()
    })
})

test.describe('Gemini GenerateContent', () => {
    test('streams with the key header, model path, alt=sse, systemInstruction and user contents', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'gemini-generate-content', apiKey: 'sk-ok' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(page.locator('.translation-result')).toHaveText('敏捷的棕色狐狸跳过了懒狗。')
        const sent = server.requests[0]!
        expect(sent.protocol).toBe('gemini-generate-content')
        expect(sent.url).toBe('/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse')
        expect(sent.headers['x-goog-api-key']).toBe('sk-ok')
        const body = sent.body as { systemInstruction: { parts: { text: string }[] }; contents: { role: string }[]; generationConfig?: unknown }
        expect(body.systemInstruction.parts[0]?.text.length).toBeGreaterThan(0)
        expect(body.contents.map((c) => c.role)).toEqual(['user'])
        expect(body).not.toHaveProperty('generationConfig')
        expect(sent.url).not.toContain('sk-ok')
    })

    test('a thinking level and a disabled budget compile into generationConfig', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'gemini-generate-content', apiKey: 'sk-ok', model: 'gemini-3.8-flash', reasoning: { mode: 'effort', value: 'low' } })
        let page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests[0]!.body).toMatchObject({ generationConfig: { thinkingConfig: { thinkingLevel: 'low' } } })
        await page.close()

        await configureProvider({ protocol: 'gemini-generate-content', apiKey: 'sk-ok', model: 'gemini-2.5-flash', reasoning: { mode: 'disabled' } })
        page = await openWorkspace(context, extensionId)
        await translate(page, 'No thinking please.')
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests[1]!.url).toContain('/v1beta/models/gemini-2.5-flash:streamGenerateContent')
        expect(server.requests[1]!.body).toMatchObject({ generationConfig: { thinkingConfig: { thinkingBudget: 0 } } })
    })

    test('an invalid key is AUTH_INVALID and a safety stop is CONTENT_BLOCKED', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ protocol: 'gemini-generate-content', apiKey: 'sk-401' })
        let page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.getByRole('alert')).toHaveAttribute('data-code', 'AUTH_INVALID')
        await page.close()

        await configureProvider({ protocol: 'gemini-generate-content', apiKey: 'sk-blocked' })
        page = await openWorkspace(context, extensionId)
        await translate(page, 'Blocked content.')
        await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
        await expect(page.getByRole('alert')).toHaveAttribute('data-code', 'CONTENT_BLOCKED')
        await expect(page.locator('.translation-result')).toContainText('敏捷')
        await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
        expect(await historyCount(page)).toBe(0)
    })
})

test.describe('OpenAI Responses', () => {
    test('streams through the workspace: POST /v1/responses, Bearer, stream + store: false, instructions and user input', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'openai-responses', apiKey: 'sk-ok' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(page.locator('.translation-result')).toHaveText('敏捷的棕色狐狸跳过了懒狗。')
        const sent = server.requests[0]!
        expect(sent.protocol).toBe('openai-responses')
        expect(sent.url).toBe('/v1/responses')
        expect(sent.headers.authorization).toBe('Bearer sk-ok')
        expect(sent.headers['api-key']).toBeUndefined()
        const body = sent.body as Record<string, unknown>
        expect(body.model).toBe('gpt-5.1')
        expect(body.stream).toBe(true)
        expect(body.store).toBe(false)
        expect(typeof body.instructions).toBe('string')
        expect((body.input as { role: string }[]).map((m) => m.role)).toEqual(['user'])
        expect(body).not.toHaveProperty('messages')
        expect(body).not.toHaveProperty('reasoning')
        expect(body).not.toHaveProperty('stream_options')
        expect(JSON.stringify(body)).not.toContain('sk-ok')
        expect(await historyCount(page)).toBe(1)
    })

    test('an effort level compiles into reasoning.effort and Off into effort none for the derived gpt-5.1 profile', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'openai-responses', apiKey: 'sk-ok', model: 'gpt-5.1', reasoning: { mode: 'effort', value: 'low' } })
        let page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        const low = server.requests[0]!.body as Record<string, unknown>
        expect(low).toMatchObject({ model: 'gpt-5.1', reasoning: { effort: 'low' }, store: false })
        expect(low).not.toHaveProperty('reasoning_effort')
        expect(low.reasoning).not.toHaveProperty('summary')
        await page.close()

        await configureProvider({ protocol: 'openai-responses', apiKey: 'sk-ok', model: 'gpt-5.1', reasoning: { mode: 'disabled' } })
        page = await openWorkspace(context, extensionId)
        await translate(page, 'No reasoning please.')
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests[1]!.body).toMatchObject({ reasoning: { effort: 'none' } })
    })

    test('a refusal is CONTENT_BLOCKED; an output-limit stop completes with the truncation notice; a bad key is AUTH_INVALID', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'openai-responses', apiKey: 'sk-blocked' })
        let page = await openWorkspace(context, extensionId)
        await translate(page, 'Blocked content.')
        await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
        await expect(page.getByRole('alert')).toHaveAttribute('data-code', 'CONTENT_BLOCKED')
        await expect(page.locator('.translation-result')).toContainText('敏捷')
        await expect(page.locator('.translation-result')).not.toContainText("can't help")
        await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
        expect(await historyCount(page)).toBe(0)
        await page.close()

        await configureProvider({ protocol: 'openai-responses', apiKey: 'sk-limit' })
        page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(page.locator('.translation-result')).toHaveText('敏捷的')
        await expect(page.locator('.truncated-hint')).toBeVisible()
        await expect(page.locator('.truncated-hint')).toContainText('output limit')
        expect(await historyCount(page)).toBe(1)
        await page.close()

        await configureProvider({ protocol: 'openai-responses', apiKey: 'sk-401' })
        page = await openWorkspace(context, extensionId)
        await translate(page, 'Bad key.')
        await expect(page.getByRole('alert')).toHaveAttribute('data-code', 'AUTH_INVALID')
        await expect(page.getByRole('alert').getByRole('button', { name: 'Open settings' })).toBeVisible()
        expect(server.requests).toHaveLength(3)
        expect(server.requests.every((sent) => sent.protocol === 'openai-responses')).toBe(true)
    })

    test('the Quick UI translates through a Responses provider and Stop aborts the request', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ protocol: 'openai-responses', apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        server.holdNextStream()
        await trigger(page).click()
        await expect(card(page).locator('.ai-card__text')).toContainText('敏捷')
        await card(page).getByRole('button', { name: 'Stop' }).click()
        await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
        await expect.poll(() => server.requests[0]?.aborted, { timeout: 5_000 }).toBe(true)
        expect(server.requests[0]?.protocol).toBe('openai-responses')
        const html = await page.content()
        expect(html).not.toContain('sk-ok')
        expect(html).not.toContain('max_output_tokens')
        expect(html).not.toContain('output_text.delta')
    })

    test('a Responses-only model on the Chat Completions protocol tells the user to switch protocols', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'openai-chat', apiKey: 'sk-responses-only', model: 'gpt-5.4-pro' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
        const alert = page.getByRole('alert')
        await expect(alert).toHaveAttribute('data-code', 'CONFIG_INVALID')
        await expect(alert).toContainText('only served by the OpenAI Responses API')
        await expect(alert).not.toContainText('v1/chat/completions')
        await expect(alert.getByRole('button', { name: 'Open settings' })).toBeVisible()
        expect(server.requests[0]?.protocol).toBe('openai-chat')
        expect(await historyCount(page)).toBe(0)
    })
})

test.describe('answers that stop early', () => {
    test('GLM network_error in the panel keeps the text as an interruption; Retry completes and saves once', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-stopped:network_error', model: 'glm-5' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
        await expect(page.getByRole('alert')).toHaveAttribute('data-code', 'STREAM_INTERRUPTED')
        await expect(page.getByRole('alert')).toContainText('The provider stopped generating early.')
        await expect(page.locator('.translation-result')).toHaveText('敏捷的')
        expect(await historyCount(page)).toBe(0)

        await configureProvider({ apiKey: 'sk-ok', model: 'glm-5' })
        await retryTranslation(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(page.locator('.translation-result')).toHaveText('敏捷的棕色狐狸跳过了懒狗。')
        await expect(page.getByRole('alert')).toHaveCount(0)
        expect(await historyCount(page)).toBe(1)
        expect(server.requests).toHaveLength(2)
    })

    test('DeepSeek insufficient_system_resource in the card keeps the text and offers Retry', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-stopped:insufficient_system_resource', model: 'deepseek-flash' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'failed')
        await expect(card(page).locator('.ai-card__text')).toHaveText('敏捷的')
        await expect(card(page).locator('[data-code="STREAM_INTERRUPTED"]')).toContainText('The provider stopped generating early.')
        await expect(card(page).getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
        expect(server.requests).toHaveLength(1)
    })

    test('GLM sensitive is CONTENT_BLOCKED: partial text stays, no Retry, nothing saved to history', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-stopped:sensitive', model: 'glm-5' })
        const page = await openWorkspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
        await expect(page.getByRole('alert')).toHaveAttribute('data-code', 'CONTENT_BLOCKED')
        await expect(page.locator('.translation-result')).toHaveText('敏捷的')
        await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
        expect(await historyCount(page)).toBe(0)
    })
})

test.describe('Options', () => {
    test('switching the protocol swaps the endpoint list, default base URL and model placeholder', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await context.newPage()
        await page.goto(`chrome-extension://${extensionId}/options.html`)
        await page.getByRole('button', { name: 'Add provider', exact: true }).click()
        const protocol = page.getByLabel('Protocol', { exact: true })
        const endpoint = page.getByLabel('Endpoint', { exact: true })
        const baseUrl = page.getByRole('textbox', { name: 'Base URL' })
        expect(await pageSelectOptions(protocol)).toEqual(['OpenAI Chat Completions', 'OpenAI Responses', 'Anthropic Messages', 'Google Gemini'])
        await expect(baseUrl).toHaveValue('https://api.openai.com/v1')
        expect(await pageSelectOptions(endpoint)).toEqual(['OpenAI', 'Azure OpenAI', 'OpenAI-compatible endpoint'])

        // Chat -> Responses keeps the shared default address and the Azure dialect.
        await choosePageSelect(endpoint, 'azure')
        await choosePageSelect(protocol, 'openai-responses')
        expect(await pageSelectOptions(endpoint)).toEqual(['OpenAI', 'Azure OpenAI', 'Responses-compatible endpoint'])
        await expect(endpoint).toHaveAttribute("data-value", 'azure')
        await choosePageSelect(endpoint, 'standard')
        await expect(baseUrl).toHaveValue('https://api.openai.com/v1')
        await expect(page.getByRole('textbox', { name: 'Model ID', exact: true })).toHaveAttribute('placeholder', 'e.g. gpt-5.4')
        await expect(page.getByText('Create a key at platform.openai.com.', { exact: true })).toBeVisible()
        await expect(protocol).toHaveAccessibleDescription(/pro and codex models/)

        await choosePageSelect(protocol, 'anthropic-messages')
        expect(await pageSelectOptions(endpoint)).toEqual(['Anthropic', 'Anthropic-compatible endpoint', 'Anthropic-compatible endpoint (Bearer token)'])
        await expect(baseUrl).toHaveValue('https://api.anthropic.com')
        await expect(page.getByRole('textbox', { name: 'Model ID', exact: true })).toHaveAttribute('placeholder', 'e.g. claude-opus-5')

        await choosePageSelect(protocol, 'gemini-generate-content')
        expect(await pageSelectOptions(endpoint)).toEqual(['Google AI', 'Gemini-compatible proxy'])
        await expect(baseUrl).toHaveValue('https://generativelanguage.googleapis.com')
        await expect(page.getByRole('textbox', { name: 'Model ID', exact: true })).toHaveAttribute('placeholder', 'e.g. gemini-3.8-flash')

        // A hand-typed URL survives a protocol switch.
        await baseUrl.fill('https://proxy.example/anthropic')
        await choosePageSelect(protocol, 'anthropic-messages')
        await expect(baseUrl).toHaveValue('https://proxy.example/anthropic')
    })
})
