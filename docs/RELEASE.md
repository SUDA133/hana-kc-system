# KC System 1.1.2

Hana 送达任务结果后，KC 会把其中符合格式的知识草案存入候选列表。你可以先核对作者、来源和内容，再决定是否发布到正式库。

本次新增后台收件、原会话查询补收和重投去重。状态页可查看收到的任务数、等待结果数及候选增量。工作流节点作者请在发布前核对。

从 1.0.0 升级沿用原数据目录，清单权限不变，无需 API Key。自动收集默认开启，可在应用设置中关闭。后台收件需要同一会话中的任务受理记录和可识别的结果。候选可能含任务原文，发布或分享前请检查敏感信息。草案示例见 [README](https://github.com/SUDA133/hana-kc-system/blob/v1.1.2/README.md)。

在 Hana 扩展管理中导入 `app-kc-system-1.1.2.zip` 并核对能力。配套 `.entry.json` 供市场校验。首次安装为空库。

详见 [自测报告](https://github.com/SUDA133/hana-kc-system/blob/v1.1.2/docs/TESTING.md)。
