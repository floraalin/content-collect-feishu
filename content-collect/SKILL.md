# AI工具热点午间采集 — Skill文档

> **SKILL DOCUMENT · v1.0**
> 每日 12:00（北京时间）自动采集 B站 / 小红书 / 抖音 三平台 AI 工具热点内容，写入飞书多维表格并发送通知

| 项目 | 值 |
|------|-----|
| Cron | `0 12 * * *` |
| 平台 | B站 · 小红书 · 抖音 |
| 每平台采集 | Top 10 |
| 筛选范围 | 发布 7 天内 |

---

## 01 核心策略

三平台采用不同采集技术栈，统一写入飞书多维表格，采集完成后上传封面附件并发送飞书通知。

| 平台 | 技术方案 | 登录态 | 排序方式 | 日期筛选 |
|------|----------|--------|----------|----------|
| B站 | Headless Chrome + DOM 点击筛选 | 无需登录 | 最多播放 (`order=click`) | DOM 点击"最近一周" |
| 小红书 | Headless Chrome + Cookie 注入 + Stealth | Cookie 注入 | 最多点赞 | 筛选下拉"一周内" |
| 抖音 | 纯 curl + Cookie 直接调用搜索 API | Cookie 提取 | 最多点赞 (`sort_type=1`) | `publish_time=7` |

> **核心设计原则**：所有采集逻辑封装在 `collect_all.mjs` 单脚本中，一条命令完成三平台采集 + 飞书写入。AI Agent 仅需运行脚本 + 生成摘要 + 上传封面 + 发通知。所有凭证通过 `config.json` 统一管理，不硬编码在脚本中。

---

## 02 配置文件

所有凭证和路径通过 `config.json` 管理，脚本启动时自动读取同目录下的 `config.json`。

### config.json 结构

```json
{
  "feishu": {
    "app_id": "【获取你自己的】",
    "app_secret": "【获取你自己的】",
    "app_token": "【获取你自己的】",
    "table_id": "【获取你自己的】",
    "view_id": "【获取你自己的】",
    "gallery_view_id": "【获取你自己的】",
    "user_open_id": "【获取你自己的】",
    "table_url": "【获取你自己的多维表格完整URL】"
  },
  "chrome": {
    "executable_path": "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  },
  "cookie_db": "【获取你自己的Cookie数据库路径，参考README.md】",
  "search_keyword": "AI工具",
  "max_items_per_platform": 10,
  "date_filter_days": 7,
  "output_dir": "/tmp"
}
```

### 凭证获取方式

| 字段 | 获取方式 |
|------|----------|
| `feishu.app_id` | 飞书开放平台 → 创建应用 → 获取 App ID |
| `feishu.app_secret` | 飞书开放平台 → 应用详情 → 获取 App Secret |
| `feishu.app_token` | 飞书多维表格 URL 中 `/base/` 后面的部分 |
| `feishu.table_id` | 多维表格 URL 中 `table=` 后面的部分 |
| `feishu.view_id` | 多维表格 URL 中 `view=` 后面的部分 |
| `feishu.gallery_view_id` | 画廊视图的 view ID |
| `feishu.user_open_id` | 飞书开放平台 → 通讯录 → 获取自己的 open_id |
| `feishu.table_url` | 多维表格的完整访问 URL |
| `cookie_db` | 浏览器 Cookie 数据库路径（详见 README.md） |

### 飞书应用权限

需在飞书开放平台开通以下权限：
- `bitable:app` — 多维表格读写
- `drive:drive` — 文件上传（封面附件）
- `im:message` — 发送消息（通知）

---

## 03 飞书表字段定义

| 字段名 | 类型 | 说明 |
|--------|------|------|
| 采集日期 | DateTime | 采集执行日期 |
| 平台 | SingleSelect | B站 / 小红书 / 抖音 |
| 排名 | Number | 1-10 |
| 标题 | Text | 内容标题 |
| 链接 | Text | 纯 URL 字符串（非 URL 类型），供 HYPERLINK 公式使用 |
| 封面图 | Text | 封面图 URL |
| 点赞数 | Text | 保留中文万/千后缀 |
| 播放量 | Text | 保留中文万/千后缀 |
| 发布时间 | Text | mm-dd 格式 |
| 作者 | Text | 内容作者昵称 |
| AI工具关键词 | MultiSelect | 从标题提取的 AI 工具名称 |
| 是否新增 | SingleSelect | NEW / 已有（对比已有链接） |
| 视频概要 | Text | ≤50字摘要，以 📢 开头 |
| 封面附件 | Attachment | 通过 upload_covers.mjs 上传的实际图片附件 |

> ⚠️ **链接字段必须为 Text 类型**：存储纯文本 URL 字符串（非 `{link, text}` 对象），否则 `HYPERLINK` 公式无法正确生成可点击链接。

---

## 04 执行步骤（共 5 步）

1. **运行采集脚本** — 执行 `collect_all.mjs`，自动完成三平台采集、数据格式化、飞书 API 写入（零确认）
2. **检查输出** — 确认各平台采集条数、飞书写入状态、数据格式正确性
3. **生成视频概要摘要** — AI Agent 作为 LLM，为每条内容生成 ≤50 字摘要并写入飞书"视频概要"字段
4. **上传封面图附件** — 执行 `upload_covers.mjs` 下载封面并上传为飞书附件，画廊视图依赖此步骤
5. **发送飞书通知** — 执行 `send_feishu_notification.mjs` 自动发送采集结果摘要到用户飞书

---

## 05 步骤 1：采集脚本详解

### 执行命令

```bash
cd ai-tools-collection-skill && node collect_all.mjs
```

脚本内部自动完成以下全部流程：

1. 读取 `config.json` 获取凭证和路径
2. B站采集（Headless Chrome，无需登录）
3. 小红书采集（Headless Chrome + Cookie 注入）
4. 抖音采集（纯 curl + Cookie API 调用）
5. 数据格式化（点赞/播放量保留中文后缀，发布时间 mm-dd）
6. 飞书 API 写入（获取 token → 读旧记录 → 标记 NEW → 删旧记录 → 建新记录）

---

### B站采集流程

**技术方案：DOM 点击筛选**

1. 导航到搜索页：`https://search.bilibili.com/all?keyword=<关键词>&order=click`
2. 等待页面加载完成（networkidle2 + 3s 等待）
3. 点击 **"更多筛选"** 按钮（查找 `button.vui_button` 且文本为"更多筛选"且 `offsetWidth > 0`）
4. 等待 2s 展开筛选面板
5. 点击 **"最近一周"** 按钮（同样选择器，文本匹配）
6. 等待 4s 页面重新加载筛选后的结果
7. 验证 URL 是否包含 `pubtime_begin_s` 参数（确认筛选生效）
8. 提取 `.bili-video-card` 卡片数据（标题、链接、封面、播放量、作者、日期）
9. 取 Top 10

> ⚠️ **降级策略**：若 DOM 点击失败（URL 不含 `pubtime_begin_s`），降级为 URL 参数方式：`pubtime_begin_s=<7天前时间戳>&pubtime_end_s=<当前时间戳>`

---

### 小红书采集流程

**技术方案：Headless Chrome + Cookie 注入 + Stealth Plugin**

1. 导航到 `https://www.xiaohongshu.com` 首页（domcontentloaded）
2. 从 `config.json` 中配置的 `cookie_db` 路径提取小红书登录态 cookies
3. 通过 CDP `Network.setCookie` 注入 cookies 到页面
4. 设置 viewport 为 **1920×1080**（低于此宽度筛选按钮不可见）
5. 导航到搜索页：`https://www.xiaohongshu.com/search_result?keyword=<关键词>`
6. 等待 3s 加载
7. 点击 **"筛选"** 下拉按钮（文本匹配 + `offsetWidth > 0`）
8. 等待 2s 展开下拉菜单
9. 点击 **"一周内"**（查找文本为"一周内"/"近一周"/"7天内"的元素）
10. 点击 **"最多点赞"** 排序按钮
11. 等待 3s 加载结果
12. 滚动 6 次加载更多（每次滚动一个视口高度，间隔 1.5s）
13. 提取 `section.note-item` 卡片数据
14. 按点赞数降序排序，取 Top 10

> 🔴 **排序必须用"最多点赞"而非"最热"**："最热"排序返回的内容点赞数仅约 200，"最多点赞"返回数千赞的高质量内容。脚本日志应显示 `Sort: clicked: 最多点赞`。

> ⚠️ **Viewport 必须 1920×1080**：低于此宽度"筛选"下拉不可点击。

---

### 抖音采集流程

**技术方案：纯 curl + Cookie 直接调用搜索 API（无需浏览器）**

1. 从 `config.json` 中配置的 `cookie_db` 路径提取抖音登录态 cookies
2. 将 cookies 拼接为字符串，写入临时文件（避免 shell 转义问题）
3. 用 curl 调用抖音搜索 API，携带 Cookie 和 Referer header
4. API 返回结构化 JSON，解析后提取 Top 10
5. 失败时回退到缓存数据 `<output_dir>/douyin_data.json`

**搜索 API URL：**

```
https://www.douyin.com/aweme/v1/web/search/item/?
  device_platform=webapp&aid=6383&channel=channel_pc_web
  &search_channel=aweme_web&keyword=<关键词>&search_source=normal_search
  &query_correct_type=1&is_filter_search=1&offset=0&count=20
  &type=video&publish_time=7&sort_type=1
```

**curl 命令结构：**

```bash
curl -s -o <output_file> -w "%{http_code}" \
  "<API_URL>" \
  -H "User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ..." \
  -H "Referer: https://www.douyin.com/search/<关键词>?type=video&publish_time=7&sort_type=1" \
  -H "Cookie: $(cat <cookie_file>)" \
  --compressed
```

**API 参数说明：**

| API 参数 | 值 | 含义 |
|----------|-----|------|
| `publish_time` | 7 | 发布一周内 |
| `sort_type` | 1 | 最多点赞排序 |
| `type` | video | 仅视频类型 |
| `count` | 20 | 每页返回 20 条 |
| `is_filter_search` | 1 | 启用筛选搜索 |

> ✅ **方案优势**：无需浏览器、无需 stealth plugin、不会触发验证码。API 不需要 `a_bogus` / `X-Bogus` 签名，纯 cookie 即可返回结构化 JSON。

> ⚠️ **降级说明**：若 cookie 过期或 API 返回非 200，抖音数据为 0 条或使用缓存数据。脚本会继续完成 B站和小红书的采集及飞书写入。

---

### 飞书 API 写入逻辑

1. 获取 `tenant_access_token`（POST `/auth/v3/tenant_access_token/internal`，使用 `config.json` 中的 `app_id` 和 `app_secret`）
2. 读取表格已有记录（GET records）
3. 对比新链接与已有链接，标记 **NEW / 已有**
4. 删除当日旧记录（避免重复）
5. 批量创建新记录（POST batch_create）

> ℹ️ **零确认写入**：全程通过飞书 API 直接写入，不需要 AI 面板确认，不需要任何人工干预。

---

## 06 步骤 2：检查输出

| 检查项 | 预期 | 异常处理 |
|--------|------|----------|
| B站采集条数 | 10 条 | 若少于 10 条，检查筛选是否生效（URL 含 pubtime_begin_s） |
| 小红书采集条数 | 10 条 | 检查 Sort 日志是否为 "clicked: 最多点赞"；检查 cookie 是否过期 |
| 抖音采集条数 | 10 条（可接受 0 条） | 检查 HTTP status 是否为 200；非 200 则使用缓存数据 |
| 飞书写入 | 成功 | 检查 tenant_access_token 是否获取成功 |
| 数据格式 | 播放量/点赞带中文后缀，发布时间 mm-dd | 检查 formatLikes / cleanPublishTime 函数 |

---

## 07 步骤 3：生成视频概要摘要

AI Agent 自身作为 LLM，为每条内容生成 ≤50 字摘要，写入飞书"视频概要"字段。

### 流程

1. 读取 `<output_dir>/collected_data.json` 获取采集数据（标题、平台、关键词、链接）
2. 对于 B站视频，用 curl 获取视频描述作为摘要素材
3. AI 根据标题 + 关键词 + 描述生成 ≤50 字摘要，格式为 `📢摘要内容`
4. 通过飞书 API 逐条更新"视频概要"字段

### B站视频描述获取

```bash
bvid=BVxxxxx  # 从链接提取
curl -s "https://api.bilibili.com/x/web-interface/view?bvid=$bvid" \
  -H 'User-Agent: Mozilla/5.0' \
  -H 'Referer: https://www.bilibili.com/' \
  | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('data',{}).get('desc',''))"
```

### 飞书 API 更新记录

使用 `config.json` 中的 `app_token` 和 `table_id`：

```bash
# 获取 token
POST https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal
Body: {"app_id":"【获取你自己的】","app_secret":"【获取你自己的】"}

# 读取记录（获取 record_id）
GET https://open.feishu.cn/open-apis/bitable/v1/apps/<app_token>/tables/<table_id>/records?page_size=500

# 更新"视频概要"字段
PUT https://open.feishu.cn/open-apis/bitable/v1/apps/<app_token>/tables/<table_id>/records/{record_id}
Body: {"fields":{"视频概要":"📢摘要内容"}}
```

> ℹ️ **摘要要求**：≤50 字（含 📢 emoji）· 两句话概括核心 · B站有描述的优先基于描述生成 · 避免简单重复标题，要提炼信息增量。

---

## 08 步骤 4：上传封面图附件

```bash
cd ai-tools-collection-skill && node upload_covers.mjs
```

脚本自动完成：

1. 读取飞书表格所有记录的"封面图"URL
2. 下载图片到临时目录（带正确的 Referer header，防止防盗链）
3. 通过飞书媒体上传 API（`drive/v1/medias/upload_all`）上传为附件
4. 更新每条记录的"封面附件"字段

> 🔴 **必须执行此步骤**：画廊视图封面设置为"封面附件"字段。仅写入封面图 URL 文本不会在画廊视图显示封面。确认输出 `N success, 0 failed`。

---

## 09 步骤 5：发送飞书通知

```bash
cd ai-tools-collection-skill && node send_feishu_notification.mjs
```

脚本自动读取飞书表格数据，统计各平台采集条数和新增条数，发送格式化通知消息到用户飞书（使用 `config.json` 中的 `user_open_id`）。同时在对话中简要告知采集结果。

---

## 10 文件结构

```
ai-tools-collection-skill/
├── config.json                      # 你的配置（含凭证，不要分享）
├── config.example.json              # 配置模板（可分享）
├── package.json                     # npm 依赖配置
├── .gitignore                       # Git 忽略规则（忽略 config.json）
├── README.md                        # 安装和使用指南
├── skill.md                         # 本文件（详细 Skill 文档）
├── collect_all.mjs                  # 采集主脚本（三平台 + 飞书写入）
├── upload_covers.mjs                # 封面图上传脚本
└── send_feishu_notification.mjs     # 飞书通知脚本
```

所有脚本从同目录的 `config.json` 读取配置，不包含任何硬编码凭证。

---

## 11 重要注意事项

> 🔴 **小红书排序**：必须用"最多点赞"而非"最热"。"最热"返回约 200 赞的低质量内容，"最多点赞"返回数千赞的高质量内容。脚本日志应显示 `Sort: clicked: 最多点赞`。

> 🔴 **小红书 Viewport**：必须 1920×1080。低于此宽度"筛选"下拉不可点击。

> ⚠️ **B站 DOM 点击降级**：DOM 点击失败时降级为 URL 参数：`pubtime_begin_s=<7天前>&pubtime_end_s=<当前>` + `order=click`。

> ⚠️ **抖音 Cookie 来源**：Cookies 从 `config.json` 中配置的 `cookie_db` 路径读取。Cookie 过期会导致 API 返回非 200，需重新获取。

> ℹ️ **NEW 检测机制**：通过 API 读取已有链接，与新链接对比。新链接标记为 NEW，已有链接标记为已有。

> ℹ️ **日期过滤标准**：按发布日期 7 天内过滤。互动数字保留中文万/千后缀。

> 🔒 **安全提醒**：`config.json` 包含真实凭证，已在 `.gitignore` 中排除。分享时只分享 `config.example.json`。

---

## 12 AI 关键词列表

用于从标题中提取 AI 工具关键词，写入飞书"AI工具关键词"字段（MultiSelect）。

```
ChatGPT · GPT-4 · GPT-5 · GPT4 · GPT5 · GPT · Claude · Gemini · Bard · Copilot
文心一言 · 文心 · 通义千问 · 通义 · Kimi · 月之暗面 · 豆包 · Cursor
Midjourney · MJ · Stable Diffusion · SD · DuMate · DALL-E · Sora · Llama
智谱 · ChatGLM · GLM · DeepSeek · Notion AI · OpenCut · miora · TapNow
AI漫剧 · AI视频 · AIGC · AI Agent · Agent · AI测试 · AI设计 · AI工具
AI备课 · AI论文 · Skill · Codex · Hermes · InfoXMed
AI生成 · AI去文字 · AI制作 · AI团队
```

未匹配到任何关键词时，默认填入"AI工具"。

---

## 13 故障排查

| 问题 | 原因 | 解决方案 |
|------|------|----------|
| config.json not found | 未创建配置文件 | `cp config.example.json config.json` 并填写凭证 |
| B站筛选未生效 | DOM 点击失败（按钮未加载或选择器变化） | 自动降级为 URL 参数方式；若仍失败检查页面结构 |
| 小红书返回低点赞内容 | 排序用了"最热"而非"最多点赞" | 检查脚本 Sort 日志，确保为 "clicked: 最多点赞" |
| 小红书筛选按钮不可点击 | Viewport 宽度不足 | 确保 viewport 设置为 1920×1080 |
| 小红书 cookie 过期 | Cookie 数据库中登录态失效 | 重新登录小红书并更新 Cookie 数据库 |
| 抖音 API 返回非 200 | Cookie 过期或被风控 | 使用缓存数据；重新获取抖音 Cookie |
| 飞书写入失败 | tenant_access_token 获取失败 | 检查 config.json 中的 app_id / app_secret |
| 画廊视图无封面 | 未执行 upload_covers.mjs | 运行封面上传脚本，确认 "N success, 0 failed" |
