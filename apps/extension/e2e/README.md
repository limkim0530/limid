# E2E tests

They load the built extension in Chromium and use local servers in place of web pages and providers. The rules under [Timing](#timing) also apply to unit tests and fixtures.

## Run them

```sh
pnpm exec playwright install chromium   # once
pnpm build:e2e
pnpm exec playwright test -c apps/extension/e2e/playwright.config.ts <spec names>
```

`pnpm test:e2e` builds and runs everything. The `native-activity` project moves and minimizes real windows, so do not use the computer while it runs; some of its cases need Windows and are skipped elsewhere.

A failed test is tried once more. A test that passes only the second time still has a problem: find the cause.

## Timing

A test must not rely on something taking long enough, or being fast enough. On a busy computer both go wrong.

**Keep a state open instead of hoping it lasts.** To test Stop, closing, handing over or changing a setting while a translation runs, call `server.holdNextStream()` before the request starts. Wait for the first text or the request, do what the user would do, and check the result. Do the same when you expect a request to be aborted. A provider that merely answers slowly may finish before the next click.

**Control the clock.** For debouncing, time limits, expiry and cancellation, take over the clock before the first interaction that starts the timer. Then check that nothing happens just before the limit, and that it happens at the limit, or never after a cancellation. The side panel, the web page, the content script and the service worker each have their own clock: `page.clock.install()` does not control the worker. See [timer-clock.ts](./fixtures/timer-clock.ts) and [lookup-clock.ts](./fixtures/lookup-clock.ts). Holding a request does not stop the time limits of the worker or the interface.

**Wait for something you can observe**: a state, an event or a request. Never use `waitForTimeout` or a sleep. In unit tests, use `vi.waitFor`, `act` or fake timers.

**Prove a cancellation.** That no request arrived while the clock stood still proves nothing. Show that the old request was aborted or the waiting state is gone, move past the original limit, and check that nothing was sent or written.

**Use real input.** Focus, visibility and selection come from real mouse and keyboard actions, not from events made up by the test.

**Do not hide a failure** with a longer timeout, another retry, `skip`, fewer workers, a repeated click or a weaker check.

`pnpm check:test-timing` finds the usual mistakes: fixed waits, slow providers, an unheld Stop or streaming check, and real timers. It cannot tell whether a hold is really used or the right clock is controlled, so check that in review. A few fixtures that drive real windows or pace a protocol may use real time; [the script](../../../scripts/check-test-timing.mjs) lists them with the reason.

## Other pitfalls

- After the size of the window changes, use the `resizeViewport` fixture before you select text by script: a late `resize` event hides the button.
- Dragging over text that is already selected moves the text instead of selecting it. Clear the selection first.
- If a test opens the side panel page in a tab, call `keepPanelInTab` before the click that would open the real panel.
- The fixtures have already agreed to the page shown after installation. A new way of starting the browser needs the [consent fixture](./fixtures/consent.ts).
