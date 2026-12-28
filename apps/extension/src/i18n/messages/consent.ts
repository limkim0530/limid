import type { CatalogSet, Messages } from '../translator'

/** The first-use page of the settings page and the side panel. */
const en = {
    'consent.title': 'Before you start',
    'consent.intro': 'To translate, this extension sends your content to services you choose. Nothing is sent until you agree.',
    'consent.providerTitle': 'Sent to your AI provider',
    'consent.provider': 'When you translate, look up a word or recognize a picture with a model, the text or picture goes straight to the provider you set up, together with your API key. A lookup includes the text around the word. Testing a connection and finding models send the key as well. The provider’s own terms decide what happens to it.',
    'consent.automatic': 'Most of this happens when you click. With translation on selection or automatic lookup turned on, it happens by itself.',
    'consent.localTitle': 'Kept on this device',
    'consent.local': 'Settings, API keys, history and saved words stay in this browser. With sync turned on, what you select is also stored on your own WebDAV server.',
    'consent.speechTitle': 'Reading aloud',
    'consent.speech': 'Voices on this device come first. If none of them fits, or you pick an online voice, the text goes to the service that provides that voice.',
    'consent.developerTitle': 'Not sent to the developer',
    'consent.developer': 'The extension has no server of its own and collects no usage statistics.',
    'consent.nextTitle': 'After you agree',
    'consent.nextProvider': 'Add a provider and its API key in the settings.',
    'consent.nextReload': 'Reload the web pages that are already open, then select text to translate it.',
    'consent.accept': 'Agree and start',
    'consent.withdraw': 'You can withdraw this at any time under “Privacy” in the settings.',
    'consent.policy': 'Privacy policy',
    'consent.failed': 'Could not save your choice. Please try again.',
} as const

const zhCN: Messages<typeof en> = {
    'consent.title': '开始使用前',
    'consent.intro': '翻译需要把内容发送给你选择的服务。同意之前，不会发送任何内容。',
    'consent.providerTitle': '发送给 AI 服务商',
    'consent.provider': '翻译、查词或用模型识别图片时，相应的文字或图片会连同 API 密钥，直接发送给你填写的服务商；查词会带上这个词所在的上下文。测试连接和获取模型列表也会发送密钥。服务商怎样处理这些内容，以它的条款为准。',
    'consent.automatic': '大多在你点击后才发送。开启选中直接翻译或自动查词后，会自动发送。',
    'consent.localTitle': '保存在这台设备',
    'consent.local': '设置、API 密钥、历史记录和生词保存在本浏览器。开启跨设备同步后，你选择的内容也会保存到你自己的 WebDAV 服务器。',
    'consent.speechTitle': '朗读',
    'consent.speech': '优先使用本机语音。没有合适的本机语音，或你选了在线语音时，要朗读的文字会发送给提供该语音的服务。',
    'consent.developerTitle': '不会发送给开发者',
    'consent.developer': '扩展没有自己的服务器，也不收集使用统计。',
    'consent.nextTitle': '同意之后',
    'consent.nextProvider': '在设置里添加提供方，填写 API 密钥。',
    'consent.nextReload': '刷新已经打开的网页，再选中文字翻译。',
    'consent.accept': '同意并开始使用',
    'consent.withdraw': '之后可以随时在设置的「隐私」里撤回。',
    'consent.policy': '隐私政策',
    'consent.failed': '没能保存你的选择，请重试。',
}

export const consentMessages: CatalogSet<typeof en> = { en, 'zh-CN': zhCN }
