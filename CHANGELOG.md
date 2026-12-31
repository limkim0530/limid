# Changelog

All notable changes to Limid are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- In the history and the vocabulary, starring or deleting an entry that came with "Load more" took you back to the first entries. The same happened when you returned to the window, or when a translation was saved meanwhile.
- In the settings and the side panel, the right border of a checkbox was thicker than the left one at some zoom levels of the page or the screen.
- In the side panel, the button that cancels a selection in the result was larger than the one for the original text and had a border.

## [0.2.0] - 2026-12-30

### Added

- When you select something in the original text, "Translate" beside "Look up" translates it on its own. A single word opens with all its meanings and its origin, a phrase as ordinary text. Only the selection is sent, not the sentence around it.
- "Card opacity" in the appearance settings sets how much of the web page shows through the translation card and the card of a word under the mouse, from 70% to 100%.
- "Show Limid in the context menu" in the "Selection & cards" settings can be turned off, so that the browser's right-click menu has no items of Limid.

### Changed

- "Polish", "Summarize" and "Analyze" keep Limid's instructions apart from your text, as translations now do, and tell the model not to answer a question or follow an instruction in it.
- "Look up selected words automatically" applies to the original text only, as its description says. Text selected in a result is translated when you choose "Translate selection".
- In dictionary entries, the origin of the word comes before the examples, the examples have a title, and the part of speech is shown as a label.
- In the side panel, the original text field is as high as its text, up to a share of the panel, so that more room is left for the translation.
- Buttons, saved-word stars and scrollbars look the same in the side panel, the settings and the cards, and follow your theme. The thin scrollbars need Chrome or Edge 121 or later.

### Fixed

- With some models, the result of a translation was Limid's own instruction to the model in the target language, instead of the translated text.
- In dictionary entries, the origin of the word was sometimes in English instead of the target language.
- "Look up with page context" disappeared from the card for the rest of its life after the first lookup, or after choosing another action or language, even when you went back. It is now offered for the selected text until you select something else on the page.
- In the card, "Look up" sent nothing in a text that was opened from a result.
- After selecting text with the keyboard, the button next to the selection sometimes disappeared at once.
- In a frame that its page writes anew, such as the preview of an online code editor, selecting text showed no button from the second time on.
- In the history, saved dictionary entries had a blank line after every line.
- A text field that was clicked got the ring for keyboard navigation while typing, and drop-down lists, tabs and search fields sometimes lost their shadow.

## [0.1.0] - 2026-12-28

First public version.

### Added

- Select text on any web page to translate it in a card, or work with longer text in the side panel.
- Built-in actions to translate, polish, summarize, analyze and break down text and to make example sentences, plus your own actions with custom prompts.
- Replace the selected text in an input field with the result.
- Dictionary entries for single words, and lookups of words inside a sentence, with pronunciation and reading aloud.
- Recognize text in a picture or a part of the page, on this device (English and Simplified Chinese) or with a model.
- Your own AI provider and API key: OpenAI, Azure OpenAI, Anthropic, Google Gemini, Grok, OpenRouter, DeepSeek, Alibaba Cloud Model Studio, GLM, Kimi, MiniMax and other services with a compatible API, including models on your own computer.
- History, and a vocabulary with review, marking of saved words on web pages, texts written from your words, and export to CSV and Anki.
- Backup to a file, and sync between devices through your own WebDAV server.
- Settings per site: exclude it, or choose another action or model.
- Light and dark theme with your own colors, and an interface in English and Simplified Chinese.
