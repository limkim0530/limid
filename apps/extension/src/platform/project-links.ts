import type { Locale } from '@limid/contracts'

/** The public repository; every address the extension and the stores show starts here. */
const REPOSITORY_URL = 'https://github.com/limkim0530/limid'

export const FEEDBACK_URL = `${REPOSITORY_URL}/issues`

export const PRIVACY_POLICY_URL: Record<Locale, string> = {
    en: `${REPOSITORY_URL}/blob/main/PRIVACY.md`,
    'zh-CN': `${REPOSITORY_URL}/blob/main/PRIVACY.zh-CN.md`,
}
