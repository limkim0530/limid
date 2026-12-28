/** A synthetic changelog; explicit breaks differ from soft wrapping. */
export const CHANGELOG_SOURCE = 'Latest from our changelog\nDownload GitHub Enterprise Server licenses with the REST API\nWeekly scheduled AI scans for repositories\nSecret scanning adds detectors for Datadog and Siemens\nOn-demand secret scanning expands to VS Code Chat\n\nView changelog →'
export const CHANGELOG_DELTAS = [
    '更新日志最新动态\r',
    '\n通过 REST API 下载 GitHub Enterprise Server 许可证\n',
    '每周对代码库进行 AI 扫描\nSecret scanning 新增对 Datadog 和 Siemens 的检测器\n',
    '按需 Secret scanning 扩展至 VS Code Chat\r',
    '\n\r\n查看更新日志 →',
]
export const CHANGELOG_TEXT = CHANGELOG_DELTAS.join('')
