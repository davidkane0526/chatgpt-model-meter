# 模型 · 额度监测 for ChatGPT / Claude / Gemini / Muse v0.12.2-muse-preview

> 基于 `pfz14/chatgpt-model-meter` v0.7.4 修改。非官方第三方扩展，与 OpenAI、Anthropic、Google、Meta 无隶属、合作或官方认可关系。

在 chatgpt.com 左上角显示 Work / Codex 的 5 小时、7 天剩余额度，并显示请求模型与服务端 STE 遥测报告的模型标识。v0.9.0 新增页面连接保活与“消息发送超时，请重试”自动恢复；v0.10.0 新增 claude.ai 预览支持；v0.11.0 新增 gemini.google.com 预览支持；v0.12.0 新增 muse.ai 预览支持。

## v0.12.0（预览）：muse.ai 支持

在 muse.ai 上复用同一个可拖动面板 / 额度胶囊，显示 Muse 的周额度、额外 tokens（Additional tokens）与套餐模型。Muse 只有周窗口、没有 5 小时窗口，所以面板两行是 **7d / 额外**，没有额外 tokens 时第二行自动隐藏，缩小胶囊以周额度为主。

- **额度**：muse.ai 没有公开 usage API，用量在 Settings 对话框里由 Next.js server action `fetchSubscriptionAction` 读取。`muse-usage.js` 仅运行在 `ISOLATED` 世界，用浏览器已有的登录 cookie 向同源 `POST /` 发送与 Settings 相同的请求（`next-action` 头 + `[{"includeAgreement":false}]`），解析 React Flight 响应中的 `tier`、`usage.percentUsed`、`usage.resetsAt` 与 `topupBalance/topupTotal`。额外 tokens 优先按官网自己的 `N% used (... tokens left)` 标签计算，缺失时回退到余额/总量比例；它不过期，重置列显示“不过期”。
- **action ID 自动发现**：该 ID 每次 muse.ai 部署都会变。适配器从页面静态 chunk 中按导出名 `fetchSubscriptionAction` 查找当前 ID（有界扫描：页面 chunk 最多 96 个、引用 chunk 最多 32 个、8 并发、20 秒截止，静态 chunk 不带 cookie），成功后才缓存到 `chrome.storage.local`；HTTP 400/404/409（ID 过期）时重新发现并重试一次，登录过期则明确提示重新登录。`muse-bridge.js`（`MAIN` 世界）还会在页面自己调用该 action 时（例如打开 Settings）把 ID 与订阅响应转交适配器兜底，只看同源带 `next-action` 头的 POST 中形似订阅的响应，不接触对话流量。
- **模型**：Muse 没有模型选择器，订阅响应也不含模型字段，所以模型行按套餐推断主对话模型（Free → Muse Spark，Power/Maximum → Muse Wonder），悬停提示会注明这是按套餐推断、非逐轮遥测；同时显示套餐名与官网的 tokens-left 文案（如有）。
- **刷新**：每 60 秒、页面回到前台、点击卡片、以及检测到回复生成结束（停止按钮消失）后延迟 2.5 秒刷新。
- 以上为 muse.ai 私有接口，字段与 chunk 结构可能随时变化；若自动发现失败，打开一次 Settings 再点击卡片即可让桥接捕获当前 ID。`tests/muse.test.cjs` 用与实测一致的 Flight 响应结构做回归。

## v0.11.0（预览）：gemini.google.com 支持

在 gemini.google.com 上复用同一个可拖动面板 / 额度胶囊，显示 Gemini 的 5 小时与 7 天计算额度，以及当前对话模式与套餐信息。

- **额度**：`gemini-usage.js` 仅运行在 `ISOLATED` 世界，先请求同源 `GET [/u/N]/app` 提取页面会话令牌（`SNlM0e`、`cfb2h`、`FdrFJe`），再调用与 Gemini 用量页相同的内部 `batchexecute` RPC `jSf9Qc`（`source-path=/usage`）。解析 5 小时滚动窗口（`periodType = 1`）与 7 天周窗口（`periodType = 2`），优先按显式上限（`row[6]`）计算已用比例，缺失时回退到 `row[1]` 比例，并自动忽略 AI Credits 行（`periodType = 3`），转换成与 `widget.js` 兼容的通用数据结构。不劫持页面 `fetch`。
- **多账号**：自动跟随 URL 中的 `/u/N` 账号前缀，并在界面行标出非默认账号索引。
- **模型与刷新**：`gemini-model.js` 读取模式选择器标签（如 Fast / Thinking / Pro）与账号套餐，监测回复生成结束（停止按钮消失）后延迟 2.5 秒触发额度刷新；每 60 秒及页面回到前台也会自动刷新。若中途切换模式选择器，会额外提示 `→ 新模式`。
- Google Workspace 等不提供用量窗口的账号会在卡片提示无可用额度窗口，不影响其他页面正常使用；`tests/gemini.test.cjs` 提供与实测 `jSf9Qc` 载荷一致的回归测试。

## v0.10.0（预览）：claude.ai 支持

在 claude.ai 上复用同一个可拖动面板 / 额度胶囊，显示 Claude 的 5 小时与 7 天额度，以及当前对话的模型。

- **额度**：`claude-usage.js` 读取同源接口 `GET /api/organizations` 与 `GET /api/organizations/{uuid}/usage`，把 `five_hour` / `seven_day`（缺失时回退到 `limits[]`）转换成与 ChatGPT 版相同的数据格式交给 `widget.js`。只用浏览器已有的 cookie，不截获任何请求头，不修改页面 `fetch`。
- **模型**：claude.ai 发消息走二进制 Connect-RPC 流，因此不抓流量，而是读取 `GET /api/organizations/{org}/chat_conversations/{id}` 中的 `model`、`settings.effort_level`、`thinking_mode`，显示为如 `Opus 5.5 · 中等 · 思考 自动`。如果输入框的模型选择器已切换到别的模型，会额外显示 `→ 选择器标签`，表示下一条消息将使用的模型。
- **刷新**：每 60 秒、页面回到前台、以及检测到一条回复生成结束（`data-is-streaming` 由 true 变 false）后刷新额度和模型。
- Claude 侧没有 ChatGPT 那种自动路由与 STE 遥测，所以不做 req / run 一致性判定；连接保活与超时恢复模块暂不在 claude.ai 启用。
- 以上接口均为 claude.ai 私有接口，字段可能随时变化；`tests/claude.test.cjs` 用与 2026-11-30 实测一致的字段结构做回归。

## v0.9.0：连接保活与发送超时自动恢复

- 新增独立 `resilience.js` 模块，不修改现有模型识别与额度读取核心逻辑。
- 默认开启**页面连接保活**：每 4 分钟执行一次轻量同源会话检查；页面从后台恢复时，如果已超过保活周期，会立即补一次检查。当前正在生成内容时跳过保活请求，避免干扰活动请求。该功能只能降低长时间闲置后前端连接失效的概率，不能保证服务端永不超时。
- 默认开启**发送超时自动恢复**，识别中文“消息发送超时，请重试”以及常见英文等价提示。
- 检测到超时后默认等待 2 秒，并优先寻找 ChatGPT 原生“重试 / Retry / Try again”按钮，存在时先重试原消息。
- 如果没有可用的原生重试按钮，则在输入框为空、且当前未生成内容时写入并发送默认恢复消息 `继续`。
- 如果用户正在输入内容，自动恢复会暂停，不覆盖输入框。
- 默认最多连续恢复 3 次；15 秒冷却防止 React/DOM 重绘造成重复触发。连续恢复计数在稳定 60 秒后自动清零。
- 每次恢复操作后 20 秒复检错误状态，避免原生“重试”被点击但错误仍残留。
- 切换到另一条 ChatGPT 对话后自动清空本轮恢复状态。
- 设置面板新增“连接稳定性”区域，可开关保活与自动恢复，并修改恢复消息、恢复延迟和最大连续恢复次数。
- 恢复模块使用独立的 `yyChatgptResilienceSettings` 键保存到 `chrome.storage.sync`，避免现有显示设置保存时相互覆盖；不新增 Cookie、debugger、历史记录等权限。

## v0.8.2 修复

- 修复缩小态单击后部分 Chromium 环境中无法恢复完整面板的问题。现在直接在 `pointerup` 区分“轻点”和“拖动”：未移动即恢复，移动则保持缩小态并更新位置。
- 缩小态由纯图标改为 **98×48 px 额度信息胶囊**：显示 5h / 7d 剩余百分比，并用左侧环形进度表示 5h 剩余额度。
- 缩小态仍可拖动；键盘/普通 `click` 仍保留为恢复的备用路径。

## 本修改版新增

- **可拖动面板**：按住卡片标题栏拖动；自定义位置保存到 `chrome.storage.local`。
- **缩小为额度信息胶囊**：标题栏新增收起按钮；缩小后显示 5h / 7d 剩余百分比和 5h 环形进度，仍可拖动，轻点恢复。
- **恢复默认位置**：显示设置中可清除自定义位置，重新跟随 ChatGPT 左侧栏。
- **更严格的模型识别**：普通 assistant/message metadata 不再仅因出现 `turn_use_case`、`tool_invoked` 等字段就被判为 STE。
- **执行证据分级**：明确 `server_ste_metadata` 的 `model_slug` 证据优先级最高；仅在强 STE 指纹成立时才启用兼容性兜底。
- **更可靠的轮次关联**：同时利用 `conversation_id`、`turn_exchange_id`、`working_turn_id` 和 `parent_id` 关联 Work / WebSocket / SSE 事件。
- **Auto 请求不再误报为普通“不一致”**：当请求模型是 `auto` 类选择器时，UI 显示为“路由到”而不是错误式 mismatch。

## 安装

1. 解压 ZIP。
2. 打开 `chrome://extensions/`。
3. 开启“开发者模式”。
4. 选择“加载已解压的扩展程序”。
5. 选择本目录。
6. 停用旧版同类扩展，避免重复网络钩子。
7. 刷新 ChatGPT / Claude / Gemini / Muse 页面。

如果已经加载了旧版开发者扩展，拉取新版本后在 `chrome://extensions/` 中点击一次“重新加载”，然后刷新对应页面即可。

## 模型标识说明

- `req`：网页请求体中的模型标识。
- `run`：优先取明确 `server_ste_metadata` 中的执行侧模型标识。
- `run` 仍然是服务端发送给前端的遥测标识，不应被解释为对服务器内部权重加载情况的绝对证明。

本扩展不上传对话内容，不申请 Cookie、debugger 或历史记录权限。

## v0.8.2-mod：可读模型名称

- 主面板不再直接显示难读的内部 slug；例如在标准 Chat 且套餐信息可确认时，`gpt-5-6-thinking` 会显示为 `GPT-5.6 Sol · Thinking`（Plus/Pro 等符合条件的付费方案）或 `GPT-5.6 Luna · Thinking`（Free/Go）。
- 如果是 Work / Codex，且原始 slug / UI 没有明确给出 Sol、Terra、Luna，则显示 `GPT-5.6 · Thinking`，避免只根据套餐误猜具体家族。
- `gpt-5-6-sol`、`gpt-5-6-terra`、`gpt-5-6-luna`、`gpt-6-astra-wm` 等包含明确家族信息的内部标识会直接转换成可读名称。
- `thinking_effort` 可用时会优先显示 `Medium / High / Extra High`，例如 `GPT-5.6 Sol · High`。
- 原始 req/run slug 没有丢失：悬停主面板模型名可看到，展开详情中也新增“原始请求 slug / 原始执行 slug”。
- req/run 一致性判定仍严格使用原始 slug，不使用翻译后的显示名称。
