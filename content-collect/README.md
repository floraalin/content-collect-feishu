# AI工具热点采集 Skill

自动采集 B站 / 小红书 / 抖音 三平台 AI 工具热点内容，写入飞书多维表格并发送通知。

## 快速开始

### 1. 环境要求

- **Node.js** >= 18
- **Google Chrome**（用于 Headless 浏览器采集）
- **sqlite3** 命令行工具（用于读取 Cookie 数据库，macOS 自带）
- **curl**（用于 API 调用，macOS 自带）

### 2. 安装依赖

```bash
cd ai-tools-collection-skill
npm install
```

### 3. 配置凭证

```bash
cp config.example.json config.json
```

打开 `config.json`，将所有 `【获取你自己的】` 替换为你的真实信息：

| 字段 | 获取方式 |
|------|----------|
| `feishu.app_id` | 飞书开放平台 → 创建应用 → 获取 App ID |
| `feishu.app_secret` | 飞书开放平台 → 应用详情 → 获取 App Secret |
| `feishu.app_token` | 飞书多维表格 URL 中 `/base/` 后面的部分 |
| `feishu.table_id` | 多维表格 URL 中 `table=` 后面的部分 |
| `feishu.view_id` | 多维表格 URL 中 `view=` 后面的部分 |
| `feishu.gallery_view_id` | 画廊视图的 view ID（在画廊视图页面 URL 中获取） |
| `feishu.user_open_id` | 飞书开放平台 → 通讯录 → 获取自己的 open_id |
| `feishu.table_url` | 多维表格的完整访问 URL |
| `cookie_db` | 浏览器 Cookie 数据库路径（详见下方说明） |
| `chrome.executable_path` | Chrome 浏览器路径（macOS 默认已填好） |

### 4. 飞书应用权限

在飞书开放平台为你的应用开通以下权限：
- `bitable:app` — 多维表格读写
- `drive:drive` — 文件上传（封面附件）
- `im:message` — 发送消息（通知）

### 5. 飞书表字段

在多维表格中创建以下字段：

| 字段名 | 类型 |
|--------|------|
| 采集日期 | DateTime |
| 平台 | SingleSelect（B站 / 小红书 / 抖音） |
| 排名 | Number |
| 标题 | Text |
| 链接 | Text（非 URL 类型） |
| 封面图 | Text |
| 点赞数 | Text |
| 播放量 | Text |
| 发布时间 | Text |
| 作者 | Text |
| AI工具关键词 | MultiSelect |
| 是否新增 | SingleSelect（NEW / 已有） |
| 视频概要 | Text |
| 封面附件 | Attachment |

### 6. 运行

```bash
# 完整流程（采集 + 上传封面 + 发通知）
npm run all

# 或分步执行
npm run collect        # 采集三平台数据并写入飞书
npm run upload-covers  # 上传封面图附件
npm run notify         # 发送飞书通知
```

## Cookie 数据库说明

小红书和抖音采集需要登录态 Cookie。脚本通过读取浏览器 Cookie 数据库获取：

### macOS Chrome Cookie 路径

```
~/Library/Application Support/Google/Chrome/Default/Cookies
```

但由于 Chrome 会加密 Cookie 数据库，建议使用以下方式之一：

**方式一：导出 Cookie 到 SQLite 文件**

使用浏览器扩展（如 "EditThisCookie"）导出小红书和抖音的 Cookie，保存为 SQLite 格式到本地路径，然后在 `config.json` 中设置 `cookie_db` 为该路径。

数据库需包含 `cookies` 表，字段：`host_key`, `name`, `value`, `path`, `is_secure`, `is_httponly`。

**方式二：手动登录后导出**

1. 在 Chrome 中登录小红书和抖音
2. 使用工具将 Cookie 导出为 SQLite 数据库
3. 设置 `cookie_db` 路径

> **注意**：B站采集不需要登录态，可以正常使用。如果未配置 Cookie 数据库，小红书和抖音采集将被跳过（抖音会尝试使用缓存数据）。

## 文件结构

```
ai-tools-collection-skill/
├── config.json              # 你的配置（含凭证，不要分享）
├── config.example.json      # 配置模板（可分享）
├── package.json             # npm 依赖配置
├── .gitignore               # Git 忽略规则
├── README.md                # 本文件
├── skill.md                 # 详细的 Skill 文档
├── collect_all.mjs          # 采集主脚本（三平台 + 飞书写入）
├── upload_covers.mjs        # 封面图上传脚本
└── send_feishu_notification.mjs  # 飞书通知脚本
```

## 三平台采集方案

| 平台 | 技术方案 | 登录态 | 排序 |
|------|----------|--------|------|
| B站 | Headless Chrome + DOM 点击筛选 | 不需要 | 最多播放 |
| 小红书 | Headless Chrome + Cookie 注入 | 需要 | 最多点赞 |
| 抖音 | curl + Cookie 直接调用搜索 API | 需要 | 最多点赞 |

## 定时任务（可选）

配合 cron 或 TRAE 定时任务使用：

```bash
# 每日 12:00 采集
0 12 * * * cd /path/to/ai-tools-collection-skill && node collect_all.mjs && node upload_covers.mjs && node send_feishu_notification.mjs
```

## 注意事项

- 小红书排序必须用"最多点赞"而非"最热"，否则返回低质量内容
- 小红书 viewport 必须 1920x1080，否则筛选按钮不可点击
- 抖音 Cookie 过期会导致 API 返回非 200，需重新获取
- 链接字段必须为 Text 类型（非 URL），否则 HYPERLINK 公式无法使用
- 封面附件必须通过 upload_covers.mjs 上传，仅写入 URL 不会在画廊视图显示
