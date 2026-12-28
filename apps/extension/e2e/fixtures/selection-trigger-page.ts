export const TRIGGER_TEXT = 'First line holds the start.\nSecond line spans the middle.\nFinal line ends here.'

export const SELECTION_TRIGGER_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Selection trigger fixture</title>
<style>
body{margin:0;min-height:1800px;background:#f6f8fc;color:#17243a;font:16px/24px monospace}
#text{white-space:pre-wrap;max-width:380px;width:calc(100% - 32px);margin:40.25px 16.5px 160px;transform:translateY(.25px)}
textarea,input{display:block;box-sizing:border-box;width:calc(100% - 32px);max-width:380px;margin:16px;font:16px/24px monospace}
#edge{position:fixed;white-space:pre;margin:0;font:14.5px/24.5px monospace}
</style></head><body><p id="text" tabindex="0">${TRIGGER_TEXT}</p>
<textarea id="ta" rows="2">Before hello world after</textarea><input id="in" value="Keyboard selection remains available">
<input id="pw" type="password" value="secret password"><p id="ignored" data-limid-ignore>Ignore this region.</p><p id="edge"></p>
</body></html>`
