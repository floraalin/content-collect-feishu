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
const OUTPUT_DIR = CONFIG.output_dir || '/tmp';

function curl(args) {
  return execSync(`curl -s ${args}`, { encoding: 'utf-8', maxBuffer: 50 * 1024 * 1024 });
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
    const url = pageToken ? `${baseUrl}?page_size=500&page_token=${pageToken}` : `${baseUrl}?page_size=500`;
    const resp = JSON.parse(curl(`'${url}' -H "Authorization: Bearer ${token}"`));
    if (resp.code !== 0) { console.error('Error:', resp.msg); break; }
    if (resp.data?.items) allRecords = allRecords.concat(resp.data.items);
    pageToken = resp.data?.has_more ? resp.data.page_token : '';
  } while (pageToken);
  return allRecords;
}

function createAttachmentField(token) {
  const body = JSON.stringify({
    field_name: '封面附件',
    type: 17,
    ui_type: 'Attachment'
  });
  const resp = JSON.parse(curl(`-X POST 'https://open.feishu.cn/open-apis/bitable/v1/apps/${APP_TOKEN}/tables/${TABLE_ID}/fields' -H "Authorization: Bearer ${token}" -H 'Content-Type: application/json' -d '${body}'`));
  if (resp.code === 0) {
    console.log('Created attachment field:', resp.data.field.field_id);
    return resp.data.field.field_id;
  }
  if (resp.code === 1254003 || resp.code === 1254014 || resp.msg?.includes('already') || resp.msg?.includes('Duplicated')) {
    console.log('Field already exists, finding it...');
    const fields = JSON.parse(curl(`'https://open.feishu.cn/open-apis/bitable/v1/apps/${APP_TOKEN}/tables/${TABLE_ID}/fields' -H "Authorization: Bearer ${token}"`));
    const existing = fields.data?.items?.find(f => f.field_name === '封面附件');
    if (existing) {
      console.log('Found existing field:', existing.field_id);
      return existing.field_id;
    }
  }
  console.error('Failed to create field:', resp.code, resp.msg);
  return null;
}

function downloadImage(url, filepath) {
  const cleanUrl = url.split('@')[0];

  let referer = '';
  let userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';

  if (cleanUrl.includes('hdslb.com') || cleanUrl.includes('bilibili')) {
    referer = 'https://www.bilibili.com/';
  } else if (cleanUrl.includes('douyin') || cleanUrl.includes('byteimg')) {
    referer = 'https://www.douyin.com/';
  } else if (cleanUrl.includes('xhscdn') || cleanUrl.includes('xiaohongshu')) {
    referer = 'https://www.xiaohongshu.com/';
  }

  const refererArg = referer ? `-H 'Referer: ${referer}'` : '';
  execSync(`curl -s -o '${filepath}' ${refererArg} -H 'User-Agent: ${userAgent}' '${cleanUrl}'`);

  const stats = fs.statSync(filepath);
  return stats.size;
}

function uploadToFeishu(token, filepath, fileName, fileSize) {
  const resp = JSON.parse(curl(`-X POST 'https://open.feishu.cn/open-apis/drive/v1/medias/upload_all' -H "Authorization: Bearer ${token}" -F 'file_name=${fileName}' -F 'parent_type=bitable_image' -F 'parent_node=${APP_TOKEN}' -F 'size=${fileSize}' -F 'file=@${filepath}'`));
  return resp;
}

function updateRecordAttachment(token, recordId, fieldName, fileToken) {
  const body = JSON.stringify({
    fields: {
      [fieldName]: [{ file_token: fileToken }]
    }
  });
  const resp = JSON.parse(curl(`-X PUT 'https://open.feishu.cn/open-apis/bitable/v1/apps/${APP_TOKEN}/tables/${TABLE_ID}/records/${recordId}' -H "Authorization: Bearer ${token}" -H 'Content-Type: application/json' -d '${body.replace(/'/g, "'\\''")}'`));
  return resp;
}

// Main
console.log('=== Upload Cover Images ===');
const token = getToken();
console.log('Got token');

const records = listRecords(token);
console.log(`Total records: ${records.length}`);

const fieldId = createAttachmentField(token);
if (!fieldId) {
  console.error('Cannot continue without attachment field');
  process.exit(1);
}

const tmpDir = path.join(OUTPUT_DIR, 'feishu_covers');
if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });

let success = 0;
let failed = 0;

for (let i = 0; i < records.length; i++) {
  const record = records[i];
  const coverUrl = record.fields['封面图'];

  if (!coverUrl || typeof coverUrl !== 'string') {
    console.log(`[${i+1}/${records.length}] No cover URL, skipping`);
    failed++;
    continue;
  }

  console.log(`[${i+1}/${records.length}] Processing: ${coverUrl.substring(0, 60)}...`);

  try {
    const ext = '.jpg';
    const fileName = `cover_${record.record_id}${ext}`;
    const filepath = path.join(tmpDir, fileName);

    const fileSize = downloadImage(coverUrl, filepath);
    if (fileSize < 1000) {
      console.log(`  Download too small (${fileSize} bytes), skipping`);
      failed++;
      continue;
    }
    console.log(`  Downloaded: ${fileSize} bytes`);

    const uploadResp = uploadToFeishu(token, filepath, fileName, fileSize);
    if (uploadResp.code !== 0) {
      console.log(`  Upload failed: ${uploadResp.code} ${uploadResp.msg}`);
      failed++;
      continue;
    }
    const fileToken = uploadResp.data.file_token;
    console.log(`  Uploaded: ${fileToken}`);

    const updateResp = updateRecordAttachment(token, record.record_id, '封面附件', fileToken);
    if (updateResp.code === 0) {
      console.log(`  Record updated!`);
      success++;
    } else {
      console.log(`  Update failed: ${updateResp.code} ${updateResp.msg}`);
      failed++;
    }

    fs.unlinkSync(filepath);
  } catch (e) {
    console.log(`  Error: ${e.message}`);
    failed++;
  }
}

console.log(`\n=== Done: ${success} success, ${failed} failed ===`);
console.log(`Attachment field ID: ${fieldId}`);
