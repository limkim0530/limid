# Security

Please report security problems in private, not in a public issue: open the [Security tab](https://github.com/limkim0530/limid/security) of this repository and choose **Report a vulnerability**. Describe how to reproduce the problem and which version you used. Never include a real API key.

Fixes are made for the latest version only.

Reports are especially useful about:

- a web page that can read API keys, settings, history or saved words;
- content that is sent without the user's agreement, or to a receiver the [privacy policy](./PRIVACY.md) does not name;
- text from a model, a web page or a file that runs as code.

API keys are stored in the browser's extension storage without further encryption, as the privacy policy says. Someone who can read your browser profile can read them; that is a known limit.
