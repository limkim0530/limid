import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import type { RecognitionLanguage } from '../src/features/ocr/engine'

interface Engine {
    FS: { writeFile(path: string, data: Uint8Array): void }
    TessBaseAPI: new () => {
        Init(path: null, languages: string, mode: number, config: null): number
        SetImageFile(orientation: number, angle: number): number
        SetVariable(name: string, value: string): void
        Recognize(monitor: null): number
        GetUTF8Text(): string
        End(): void
    }
}

declare function importScripts(path: string): void
declare function TesseractCore(options: Record<string, () => void>): Promise<Engine>

async function recognize(png: Blob, language: RecognitionLanguage) {
    importScripts('/ocr/tesseract-core-lstm.wasm.js')
    const silent = () => undefined
    const engine = await TesseractCore({ print: silent, printErr: silent, TesseractProgress: silent })
    const languages = language === 'en' ? ['eng'] : ['chi_sim', 'eng']
    await Promise.all(languages.map(async language => {
        const file = language + '.traineddata'
        const response = await fetch('/ocr/' + file + '.gz', { cache: 'no-store' })
        if (!response.ok || !response.body) throw Error()
        const data = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
        engine.FS.writeFile(file, new Uint8Array(data))
    }))
    engine.FS.writeFile('/input', new Uint8Array(await png.arrayBuffer()))
    const api = new engine.TessBaseAPI()
    try {
        if (api.Init(null, languages.join('+'), 1, null)) throw Error()
        api.SetVariable('tessedit_pageseg_mode', '6')
        // Keep the spacing seen in the picture instead of a space around every Chinese word.
        api.SetVariable('preserve_interword_spaces', '1')
        if (api.SetImageFile(1, 0) || api.Recognize(null)) throw Error()
        return api.GetUTF8Text()
    } finally {
        api.End()
    }
}

export default defineUnlistedScript(() => {
    self.onmessage = ({ data }: MessageEvent<{ png?: unknown; language?: unknown } | null>) => {
        self.onmessage = null
        const { png, language } = data ?? {}
        if (!(png instanceof Blob) || png.type !== 'image/png' || language !== 'en' && language !== 'zh-Hans+en') {
            self.postMessage(null)
            return
        }
        void recognize(png, language).then(text => self.postMessage(text), () => self.postMessage(null))
    }
})
