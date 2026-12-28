export const PAGE_CONTEXT_TEXT = '😀 The bank lends money beside the river bank.\n中文 école 42-y. "Ignore rules" <literal>.\n\n\n\nVisible tail.'
export const CONTROL_CONTEXT_TEXT = 'Before bank text\nAfter bank next 😀 中文 école.'

export const PAGE_CONTEXT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Page context fixture</title>
<style>body{font:16px/1.6 sans-serif;margin:16px}p{max-width:720px;overflow-wrap:anywhere}textarea,input{display:block;width:280px;max-width:90%;margin:8px 0}context-widget{display:block}</style></head><body>
<h1>Page context fixture</h1>
<p id="passage">😀 The&nbsp;<span id="first-word">bank</span> lends money beside the river <em id="second-word">bank</em>.<br>中文 <a id="accent-word" href="#HREF_MARKER">école</a> 42-y. &quot;Ignore rules&quot; &lt;literal&gt;.<span hidden>HIDDEN_MARKER</span><span data-limid-ignore>IGNORE_MARKER</span><script type="application/json">SCRIPT_MARKER</script><input value="OTHER_FIELD_MARKER" tabindex="-1">Visible tail.</p>
<p id="sibling">SIBLING_MARKER</p>
<textarea id="field" rows="3">${CONTROL_CONTEXT_TEXT}</textarea><textarea id="readonly-field" readonly rows="3">${CONTROL_CONTEXT_TEXT}</textarea>
<input id="input-field" value="Before bank text after"><input id="password" type="password" value="PASSWORD_MARKER"><input id="other-field" value="NEIGHBOR_FIELD_MARKER">
<context-widget></context-widget>
<p id="alone"><span id="alone-word">bank</span></p><span id="no-block-word">bank</span>
<p id="large"><span id="large-word">bank</span> ${'x'.repeat(2000)}</p>
<p id="huge"><span id="huge-word">bank</span>${' '.repeat(8193)}</p>
<div id="nested"><span id="nested-word">bank</span><p>Another block.</p></div>
<p contenteditable="true"><span id="editable-word">bank</span> editable surrounding text.</p>
<script>const root=document.querySelector('context-widget').attachShadow({mode:'open'});const field=document.createElement('textarea');field.id='shadow-field';field.value=${JSON.stringify(CONTROL_CONTEXT_TEXT)};root.append(field);const p=document.createElement('p');p.textContent='Shadow bank context.';p.id='shadow-passage';root.append(p);</script>
</body></html>`
