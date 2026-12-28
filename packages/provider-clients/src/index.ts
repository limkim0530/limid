/**
 * Root entry: shared helpers only. Protocol adapters are imported through
 * their sub-paths (`./openai-chat`, `./openai-responses`, `./anthropic-messages`,
 * `./gemini`) so same-named exports never collide and bundles only carry what
 * they use.
 */
export * from './shared'
