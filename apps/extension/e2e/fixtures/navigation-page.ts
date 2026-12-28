/** Real hard-navigation sentinels with independent sources and editable fields. */
export function navigationPage(name: 'a' | 'b'): string {
    return `<!doctype html><html><head><meta charset="utf-8"><title>Navigation ${name}</title>
<style>body{font:16px/1.6 sans-serif;margin:24px;min-height:1200px}a{margin-right:20px}.sources{display:grid;grid-template-columns:minmax(0,480px) minmax(0,480px);gap:32px}.sources p{margin:0 0 40px;width:max-content;max-width:100%}textarea{display:block;width:260px;max-width:100%;margin:20px 0}@media(max-width:700px){.sources{display:block}.other{margin-top:650px}}</style></head>
<body><p><a href="/pages/navigation-a">Page A</a><a href="/pages/navigation-b">Page B</a></p><div class="sources"><section><p id="a">Alpha task from the first selection.</p><p id="word">Serendipitty</p><textarea id="first">Before editable phrase after</textarea></section><section class="other"><p id="b">Beta task from the next selection.</p><p id="c">Gamma task for the new branch.</p><textarea id="second">Before editable phrase after</textarea><p id="long">${'Long current selection. '.repeat(1200)}</p></section></div></body></html>`
}
