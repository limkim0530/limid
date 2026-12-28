# Privacy policy

Last updated: December 27, 2026 · [简体中文](./PRIVACY.zh-CN.md)

This policy covers the Limid browser extension.

- The extension has no server of its own. The developer receives none of your data, and there are no usage statistics, advertising or tracking.
- Your content goes only to services you choose, with one exception: if no voice on this device fits, text you have read aloud goes to the service behind an online voice. Nothing is sent before you agree on the page that opens when the extension is installed.
- Settings, API keys, history and saved words stay in your browser unless you turn on sync or export them.

## What is sent, and to whom

| What | Receiver | When |
| --- | --- | --- |
| The text to translate or edit, and the instructions of the action | The AI provider you set up | When you click an action. If you turned on translation on selection, also when you select text |
| A word and the text around it | The AI provider you set up | When you look up a word. Text taken from the web page is shown to you first and sent only after you confirm it. If you turned on automatic or hover lookup, it is sent without this step |
| Saved words you picked | The AI provider you set up | When you generate a text from your vocabulary |
| The picture or page area you selected | The AI provider you set up | Only when you recognize it with a model. Recognition on this device sends nothing |
| The word “Hello” | The AI provider you set up | When you test a connection |
| The settings, history or saved words you selected, and your API keys if you selected them too | Your own WebDAV server | After you turn on sync, when you sync by hand or automatically |
| The text to read aloud | The service behind the voice, chosen by your browser or system | Only when an online voice is used. Voices on this device come first |
| A download request without any of your data | models.dev | When you refresh the model catalog |

Every request to an AI provider, including the one that lists its models, contains the API key you entered for it. Every request to a WebDAV server contains the user name and password you entered for it. As with any connection, the receiver also sees your IP address.

The address and title of the web page are not added to these requests.

What a provider, a WebDAV server, a voice service or models.dev does with what it receives is governed by its own terms and privacy policy. Requests to the OpenAI Responses API ask for the response not to be stored; whether that is honored is up to the provider.

The extension does not sell your data, and does not share it with anyone other than the receivers above.

## What the extension reads on web pages

It needs access to web pages to show the translate button, the card and lookups where you select text. It reads:

- the text you select, or the word you point at, and the text around it;
- the visible part of the page, as a picture, when you start a page area recognition. Only the area you select is recognized, and the picture is not saved;
- the text of the page, to mark your saved words, if you turned this on. This happens on your device;
- the address of the page, to apply the sites you excluded. This happens on your device.

It does not record which pages you visit.

If you turned on the marking of saved words, a web page can tell which words on that same page are marked. It cannot read your other saved words.

## What is stored on your device

| What | How long |
| --- | --- |
| Settings, providers, API keys, excluded sites, card position, and your agreement to send data | Until you change or remove them |
| History: original text, result, languages, action, provider, model, token count and time. On by default, and can be turned off | Up to the number of entries set in the settings (1,000 by default), or until you delete them |
| Vocabulary: words you save. Saving looked-up words automatically is off by default | Until you delete them |
| Sync: server address, user name, password, and what is needed to continue syncing | Until you disconnect |
| Model catalog downloaded from models.dev | Until it is refreshed or removed |
| Drafts in the side panel, recent results, and diagnostic information | Until the browser closes |

This data is kept in the browser’s storage for extensions. **API keys and the sync password are not encrypted there.** Web pages cannot read them, but someone with access to your browser profile or your computer account could.

Diagnostic information lists up to 200 operations that did not work: time, feature, error code, HTTP status, API type and duration, and for program errors the error type and its place in the code. It contains no text, pictures, web addresses, provider names, model names or keys. It is never sent by itself; you can view it and copy it under “About” in the settings.

## Security

- Connections use HTTPS. Plain HTTP is accepted only for addresses on your own computer or local network. On a local network, others could read what is sent this way, including API keys and the sync password.
- API keys in a backup or on your WebDAV server are always encrypted with a passphrase you choose. The passphrase itself is not saved.
- Everything else in a backup or on your WebDAV server, including history and saved words, is plain text. Anyone who can open these files can read them.

## Your choices

- **Agreement:** nothing is sent before you agree. You can withdraw at any time under “Privacy” in the settings, which stops all sending at once.
- **See your data:** history and vocabulary are in the side panel. “Backup & sync” exports settings, history and vocabulary to a file you can read.
- **Delete your data:** remove single entries or clear everything in the history and vocabulary; remove providers and their keys under “Providers”. Uninstalling the extension deletes everything it stored on your device.
- **Turn features off:** history, translation on selection, automatic lookup, word marking, sync and individual sites each have their own setting.
- **Data already sent:** disconnecting sync keeps the files on your server; delete the `limid` folder there to remove them. For content sent to a provider, contact that provider.

## Store requirements

The use of information received from Google APIs will adhere to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies), including the Limited Use requirements.

## Changes

Changes are published on this page with a new date, and earlier versions stay visible in its history. If a new version of the extension sends more kinds of data or sends them to other receivers, it asks for your agreement again.

## Contact

Ask questions about this policy in the [issues of this project](https://github.com/limkim0530/limid/issues). They are public, so please leave out private content and API keys.
