import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkTimingSource } from './check-test-timing.mjs'

const spec = 'apps/extension/e2e/tests/example.spec.ts'
const unit = 'apps/extension/src/example.test.ts'
const rules = (source, file = spec) => checkTimingSource(file, source).map(error => error.rule)

test('rejects fixed waits, imported sleep aliases and slow keys, without reading comments as code', () => {
    assert.deepEqual(rules(`import { setTimeout as settle } from 'node:timers/promises';
        test('bad', async () => { await page.waitForTimeout(650); await settle(50); await configureProvider({apiKey:'sk-inline-slow'}) })`), ['fixed-wait', 'fixed-sleep', 'slow-provider'])
    assert.deepEqual(rules(`// await page.waitForTimeout(650)
        test('ready', async () => { await expect(page.locator('main')).toHaveAttribute('data-status','completed') })`), [])
    assert.deepEqual(rules(`import * as timers from 'node:timers/promises'; test('bad', async()=>{await timers.setTimeout(30)})`), ['fixed-sleep'])
    assert.deepEqual(rules(`import timers from 'node:timers/promises'; test('bad', async()=>{await timers.setTimeout(30)})`), ['fixed-sleep'])
    assert.deepEqual(rules(`import {setTimeout as delay} from 'node:timers/promises'; it('bad',async()=>{vi.useFakeTimers();await delay(30)})`, unit), ['fixed-sleep'])
})

test('a streaming assertion and translation Stop require an earlier hold in their own case', () => {
    const stream = `await expect(page.locator('main')).toHaveAttribute('data-status','streaming'); await page.getByRole('button',{name:'Stop'}).click()`
    assert.deepEqual(rules(`test('bad', async () => { ${stream}; server.holdNextStream() })`), ['unheld-stream', 'unheld-stop'])
    assert.deepEqual(rules(`test('other', async () => { server.holdNextStream() }); test('bad', async () => { ${stream} })`), ['unheld-stream', 'unheld-stop'])
    assert.deepEqual(rules(`test('late', async () => { await run(); server.holdNextStream(); ${stream} })`), ['unheld-stream', 'unheld-stop'])
    assert.deepEqual(rules(`test('good', async () => { const release=server.holdNextStream(); await run(); ${stream}; release() })`), [])
    assert.deepEqual(rules(`test('released', async () => { const release=server.holdNextStream(); await run(); release(); ${stream} })`), ['unheld-stream', 'unheld-stop'])
    assert.deepEqual(rules(`test('advanced', async () => { const release=server.holdNextStream(); await run(); await release.advance(); ${stream}; release() })`), [])
    assert.deepEqual(rules(`test('helper', async () => { await button(page,'Stop').click() })`), ['unheld-stop'])
    assert.deepEqual(rules(`test('speech', async () => { await recordPageSpeech(context); await page.getByRole('button',{name:'Stop'}).click() })`), [])
})

test('an expected abort requires the request to be held first', () => {
    const abort = 'await expect.poll(() => server.requests[0]?.aborted).toBe(true)'
    assert.deepEqual(rules(`test('bad', async () => { await trigger(page).click(); await close(page).click(); ${abort} })`), ['unheld-abort'])
    assert.deepEqual(rules(`test('good', async () => { server.holdNextStream(); await trigger(page).click(); await close(page).click(); ${abort} })`), [])
    assert.deepEqual(rules(`test('models', async () => { const release = server.holdNextResponse(); await cancel(page).click(); ${abort}; release() })`), [])
    assert.deepEqual(rules(`test('hover', async () => { await back(page).click(); server.holdNextStream(); await page.mouse.move(1, 1); ${abort} })`), [])
    assert.deepEqual(rules(`test('released', async () => { const release = server.holdNextStream(); await trigger(page).click(); release(); ${abort} })`), ['unheld-abort'])
    assert.deepEqual(rules(`test('none aborted', async () => { expect(server.requests.every((request) => !request.aborted)).toBe(true) })`), [])
    assert.deepEqual(rules(`test('still running', async () => { expect(server.requests[0]?.aborted).toBe(false) })`), [])
})

test('recognizes test aliases and each callbacks', () => {
    assert.deepEqual(rules(`import { test as scenario } from './fixture'; scenario.each([1])('bad', async () => { await expect(main).toHaveAttribute('data-status','streaming') })`), ['unheld-stream'])
})

test('unit timing must be controlled before scheduling, in that case or its enclosing beforeEach', () => {
    assert.deepEqual(rules(`it('bad', async () => { await new Promise(resolve=>setTimeout(resolve,30)); vi.useFakeTimers() })`, unit), ['uncontrolled-timer'])
    assert.deepEqual(rules(`it('other',()=>{vi.useFakeTimers()}); it('bad',()=>{setTimeout(()=>resolve(),30)})`, unit), ['uncontrolled-timer'])
    assert.deepEqual(rules(`it('good', async () => { vi.useFakeTimers(); const reply=new Promise(resolve=>setTimeout(resolve,30)); await vi.advanceTimersByTimeAsync(30); await reply })`, unit), [])
    assert.deepEqual(rules(`describe('timed',()=>{beforeEach(()=>vi.useFakeTimers()); it('good',()=>setTimeout(resolve,30))}); it('bad',()=>setTimeout(resolve,30))`, unit), ['uncontrolled-timer'])
    assert.deepEqual(rules(`vi.mock('node:timers',()=>({setTimeout:(callback,ms,...args)=>globalThis.setTimeout(callback,ms,...args)}))`, unit), [])
    assert.deepEqual(rules(`vi.mock('feature',()=>({read:()=>new Promise(resolve=>setTimeout(resolve,30))}))`, unit), ['uncontrolled-timer'])
})

test('allows failing watchdogs and event/task boundaries, but rejects hidden sleeps in new helpers', () => {
    assert.deepEqual(rules(`test('event',async()=>{const failure=new Promise((resolve,reject)=>setTimeout(()=>reject(new Error('deadline')),1000)); await once(socket,'close'); await nextTask(); await expect.poll(read).toBe(true)})`), [])
    assert.deepEqual(rules(`export const settle=()=>new Promise(resolve=>setTimeout(resolve,600));`, 'apps/extension/e2e/fixtures/new-helper.ts'), ['uncontrolled-timer'])
    assert.deepEqual(rules(`test('budget',async()=>{test.setTimeout(120000); await pause(options).check()})`), [])
    assert.deepEqual(rules(`const capacityTimeout=120000; test('budget',async()=>{test.setTimeout(capacityTimeout)})`), [])
})
