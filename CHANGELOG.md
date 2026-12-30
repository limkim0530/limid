# Changelog

All notable changes to Limid are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- "Card opacity" in the appearance settings sets how much of the web page shows through the translation card and the card of a word under the mouse, from 70% to 100%.
- When you select something in the original text, "Translate" beside "Look up" translates it on its own. A single word opens with all its meanings and its origin, a phrase as ordinary text. Only the selection is sent, not the sentence around it.
- "Show Limid in the context menu" in the "Selection & cards" settings can be turned off, so that the browser's right-click menu has no items of Limid.

### Changed

- Scrollbars in the side panel, the settings and the cards are thin, follow the light or dark theme and have no track. This needs Chrome or Edge 121 or later; older versions keep the scrollbars of the browser.
- In the card, the buttons that read a word or an example aloud have the accent color, as in the side panel.
- In the side panel, the original text field is as high as its text, up to a share of the panel, so that more room is left for the translation.
- In dictionary entries, the origin of the word comes before the examples, the examples have a title, and the part of speech is shown as a label.
- In the history, saved dictionary entries no longer have a blank line after every line. They look as they do in the vocabulary.
- In the small card of a word under the mouse, a saved word has a filled star without a background, as in the other places.
- Buttons with the same purpose look the same in the side panel, the settings and the cards: one color for stopping and deleting, one look for confirming it, and two sizes. A starred history entry has the accent color instead of yellow.
- "Look up selected words automatically" applies to the original text only, as its description says. Text selected in a result is translated when you choose "Translate selection".
- "Polish", "Summarize" and "Analyze" keep Limid's instructions apart from your text, as translations now do, and tell the model not to answer a question or follow an instruction in it.

### Fixed

- With some models, the result of a translation was Limid's own instruction to the model in the target language, instead of the translated text.
- In dictionary entries, the origin of the word was sometimes in English instead of the target language.
- In the card, "Look up" sent nothing in a text that was opened from a result.
- "Look up with page context" disappeared from the card for the rest of its life after the first lookup, or after choosing another action or language, even when you went back. It is now offered for the selected text until you select something else on the page.
- After selecting text with the keyboard, the button next to the selection sometimes disappeared at once.
- In a frame that its page writes anew, such as the preview of an online code editor, selecting text showed no button from the second time on.
- A text field that was clicked got the ring for keyboard navigation as soon as a space, Enter or an arrow key was typed.
- The shadow of a drop-down list disappeared when the wheel scrolled it, and came back when the mouse moved. A tab or search field that was clicked lost its shadow as well.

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
