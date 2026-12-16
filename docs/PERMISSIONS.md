# 能力与隐私

| 能力 | 用途 |
| --- | --- |
| app/tools.expose-to-model | 暴露知识检索、写入、候选审阅和诊断工具 |
| app/hooks.tools-pre-execute | 兼容钩子与运行健康记录，不拦截普通工具 |
| app/hooks.tools-post-execute | 关联受理回执、同步结果和原会话里的任务查询，只提取待审候选 |
| app/hooks.agent-before-start | 兼容钩子与运行健康记录 |
| app/services.provide | 向授权的 Hana Checkpoint（原 Hana Superpowers） 消费者提供只读正式知识服务 |
| app/public-data.publish | 发布候选计数及旧待核验摘要 |
| app/public-data.read | 读取可选 Hana Checkpoint（原 Hana Superpowers） 的安装待处理摘要 |

应用自身不调用外部服务，不要求网络权限，不需要 API Key。页面通过宿主认证的同应用路由读取和管理数据，页面浏览不增加 Agent 工具检索热度。

与 1.0.0 相比，清单权限不变。应用通过 `sdk.bus.subscribe` 处理相关会话的完成事件及结构化后台通知。宿主未送达通知时，可在原会话读取完整任务结果。

候选捕获默认开启，可在设置中关闭；它会保存符合格式的知识片段及来源信息，使用任务与会话的摘要关联回执，并记录捕获统计。分享前请先检查草案中的敏感内容。发布不代表事实认证。知识工具的返回内容可能由 Hana 发送给用户配置的模型服务；请勿把“本地存储”理解成“模型永远不会接触”。

经宿主的 `publicData` 提供待审摘要，供具有相应读取权限的扩展使用。候选部分提供计数；旧待核验队列最多提供 50 项的名称、原因和时间。读取异常时可能带有诊断文字或本机路径。不要在旧待核验名称或原因中填写敏感信息。

诊断工具可能返回本机数据路径。分享诊断输出前请检查敏感字段。源码和安装包不包含作者的任何运行数据。

旧测试夹具兼容环境变量 HANA_APP_TEST_FIXTURE / HANA_HOME 和 KC_DATA_DIR 只在未调用 configureDataRoot 的显式测试路径生效。生产入口先配置 sdk.dataDir，环境变量不能覆盖生产数据位置。KC_USER_BYPASS 属旧待核验兼容函数；当前应用没有普通工具门禁，也不会以它跳过卡片写入、生命周期 CAS 或删除备份保护。
