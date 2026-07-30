import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// === Load config ===
const CONFIG_PATH = path.join(__dirname, 'config.json');
if (!fs.existsSync(CONFIG_PATH)) {
  console.error('ERROR: config.json not found! Please copy config.example.json to config.json and fill in your credentials.');
  process.exit(1);
}
const CONFIG = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));

const APP_ID = CONFIG.feishu.app_id;
const APP_SECRET = CONFIG.feishu.app_secret;
const APP_TOKEN = CONFIG.feishu.app_token;
const TABLE_ID = CONFIG.feishu.table_id;
const USER_OPEN_ID = CONFIG.feishu.user_open_id;
const TABLE_URL = CONFIG.feishu.table_url;

function curl(args) {
  return execSync(`curl -s ${args}`, { encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024 });
}

function getToken() {
  const resp = JSON.parse(curl(`-X POST 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal' -H 'Content-Type: application/json' -d '{"app_id":"${APP_ID}","app_secret":"${APP_SECRET}"}'`));
  return resp.tenant_access_token;
}

function listRecords(token) {
  const baseUrl = `https://open.feishu.cn/open-apis/bitable/v1/apps/${APP_TOKEN}/tables/${TABLE_ID}/records`;
  let allRecords = [];
  let pageToken = '';

  do {
    const url = pageToken
      ? `${baseUrl}?page_size=500&page_token=${pageToken}`
      : `${baseUrl}?page_size=500`;
    const resp = JSON.parse(curl(`'${url}' -H "Authorization: Bearer ${token}"`));
    if (resp.code !== 0) {
      console.error('Error listing records:', resp.msg);
      break;
    }
    if (resp.data && resp.data.items) {
      allRecords = allRecords.concat(resp.data.items);
    }
    pageToken = resp.data && resp.data.has_more ? resp.data.page_token : '';
  } while (pageToken);

  return allRecords;
}

function sendNotification(token, summary) {
  const messageContent = JSON.stringify({
    text: summary
  });

  const body = JSON.stringify({
    receive_id: USER_OPEN_ID,
    msg_type: 'text',
    content: messageContent
  });

  const resp = JSON.parse(curl(`-X POST 'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id' -H "Authorization: Bearer ${token}" -H 'Content-Type: application/json' -d '${body.replace(/'/g, "'\\''")}'`));

  if (resp.code === 0) {
    console.log('Notification sent successfully! message_id:', resp.data.message_id);
  } else {
    console.error('Failed to send notification:', resp.code, resp.msg);
  }
}

// Main
console.log('=== Sending Feishu Notification ===');
const token = getToken();
console.log('Got token:', token.substring(0, 20) + '...');

const records = listRecords(token);
console.log(`Total records in table: ${records.length}`);

let bilibili = 0, xiaohongshu = 0, douyin = 0;
let newCount = 0, existingCount = 0;

for (const record of records) {
  const fields = record.fields;
  const platform = fields['平台'];
  const status = fields['是否新增'];

  const platformStr = typeof platform === 'string' ? platform : (platform && platform.text) || '';

  if (platformStr.includes('B站') || platformStr.includes('bilibili')) bilibili++;
  else if (platformStr.includes('小红书')) xiaohongshu++;
  else if (platformStr.includes('抖音')) douyin++;

  const statusStr = typeof status === 'string' ? status : (status && status.text) || '';
  if (statusStr.includes('NEW')) newCount++;
  else existingCount++;
}

const now = new Date();
const timeStr = `${now.getMonth() + 1}月${now.getDate()}日 ${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;

const summary = `AI工具热点采集完成 ✅

采集时间：${timeStr}
━━━━━━━━━━━━━
📊 采集统计：
  B站：${bilibili} 条
  小红书：${xiaohongshu} 条
  抖音：${douyin} 条
  合计：${records.length} 条

🆕 新增内容：${newCount} 条
📋 已有内容：${existingCount} 条

👉 点击查看完整数据：
${TABLE_URL}`;

console.log('\nNotification content:');
console.log(summary);

sendNotification(token, summary);
console.log('\n=== Done ===');
