import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/** Serve the installed production React in a real webpage, without a CDN or an extra build tool. Test-only. */
export function reactControlsScript(): string {
    const require = createRequire(new URL('../../package.json', import.meta.url))
    const domEntry = require.resolve('react-dom/client')
    const schedulerEntry = createRequire(domEntry).resolve('scheduler')
    const modules = [
        ['react', join(dirname(require.resolve('react')), 'cjs/react.production.js')],
        ['react-dom', join(dirname(domEntry), 'cjs/react-dom.production.js')],
        ['react-dom/client', join(dirname(domEntry), 'cjs/react-dom-client.production.js')],
        ['scheduler', join(dirname(schedulerEntry), 'cjs/scheduler.production.js')],
    ].map(([name, file]) => `${JSON.stringify(name)}: (module, exports, require) => {\n${readFileSync(file!, 'utf8')}\n}`).join(',\n')
    return `(() => {
        const modules = { ${modules} };
        const cache = new Map();
        function require(name) {
            if (cache.has(name)) return cache.get(name).exports;
            const module = { exports: {} };
            cache.set(name, module);
            if (!modules[name]) throw new Error('Unknown test module: ' + name);
            modules[name](module, module.exports, require);
            return module.exports;
        }
        const React = require('react');
        const h = React.createElement;
        function Field({ tag, id }) {
            const [value, setValue] = React.useState('Before hello world after');
            const [changes, setChanges] = React.useState(0);
            return h('section', null,
                h('label', { htmlFor: id }, tag),
                h(tag, { id, value, onChange: (event) => { setValue(event.target.value); setChanges((count) => count + 1); } }),
                h('output', { id: id + '-state' }, value),
                h('output', { id: id + '-count' }, String(changes)));
        }
        function Fields() {
            const [tick, setTick] = React.useState(0);
            return h('main', null, h(Field, { tag: 'textarea', id: 'react-ta' }), h(Field, { tag: 'input', id: 'react-in' }),
                h('button', { id: 'rerender', onClick: () => setTick((value) => value + 1) }, 'Rerender ' + tick));
        }
        require('react-dom/client').createRoot(document.getElementById('react-root')).render(h(Fields));
    })();`
}
