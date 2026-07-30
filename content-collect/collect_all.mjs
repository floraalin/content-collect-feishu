import puppeteerCore from 'puppeteer-core';
import puppeteerExtra from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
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

const CHROME_PATH = CONFIG.chrome.executable_path;
const COOKIE_DB = CONFIG.cookie_db;
const APP_TOKEN = CONFIG.feishu.app_token;
const TABLE_ID = CONFIG.feishu.table_id;
const VIEW_ID = CONFIG.feishu.view_id;
const GALLERY_VIEW_ID = CONFIG.feishu.gallery_view_id;
const FEISHU_APP_ID = CONFIG.feishu.app_id;
const FEISHU_APP_SECRET = CONFIG.feishu.app_secret;
const SEARCH_KEYWORD = CONFIG.search_keyword || 'AI工具';
const MAX_ITEMS = CONFIG.max_items_per_platform || 10;
const OUTPUT_DIR = CONFIG.output_dir || '/tmp';

puppeteerExtra.use(StealthPlugin());
const puppeteer = puppeteerExtra;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const today = new Date().toISOString().slice(0, 10);

// === Cookie helpers ===
function getCookies(domainPattern) {
  if (!COOKIE_DB || COOKIE_DB.startsWith('【')) {
    console.log(`WARNING: cookie_db not configured, skipping cookies for ${domainPattern}`);
    return [];
  }
  try {
    const cmd = `sqlite3 ${COOKIE_DB} "SELECT host_key, name, value, path, is_secure, is_httponly FROM cookies WHERE host_key LIKE '${domainPattern}';" -json 2>/dev/null`;
    const output = execSync(cmd, { encoding: 'utf-8' }).trim();
    if (!output) return [];
    return JSON.parse(output).map(row => ({
      name: row.name, value: row.value, domain: row.host_key,
      path: row.path || '/', secure: row.is_secure === 1, httpOnly: row.is_httponly === 1
    }));
  } catch (e) {
    console.log(`Cookie extraction failed for ${domainPattern}: ${e.message}`);
    return [];
  }
}

async function setCookiesViaCDP(page, cookies) {
  const client = await page.target().createCDPSession();
  for (const cookie of cookies) {
    try {
      await client.send('Network.setCookie', {
        name: cookie.name, value: cookie.value, domain: cookie.domain,
        path: cookie.path, secure: cookie.secure, httpOnly: cookie.httpOnly
      });
    } catch (e) {}
  }
}

async function mutePage(page) {
  await page.evaluate(() => {
    document.querySelectorAll('video, audio').forEach(el => { el.muted = true; el.volume = 0; });
  });
}

// === AI keyword extraction ===
const AI_KEYWORDS = [
  'ChatGPT', 'GPT-4', 'GPT-5', 'GPT4', 'GPT5', 'GPT',
  'Claude', 'Gemini', 'Bard', 'Copilot',
  '文心一言', '文心', '通义千问', '通义', 'Kimi', '月之暗面',
  '豆包', 'Cursor', 'Midjourney', 'MJ', 'Stable Diffusion', 'SD',
  'DuMate', 'DALL-E', 'Sora', 'Llama', '智谱', 'ChatGLM', 'GLM',
  'DeepSeek', 'Notion AI', 'OpenCut', 'miora', 'TapNow',
  'AI漫剧', 'AI视频', 'AIGC', 'AI Agent', 'Agent',
  'AI测试', 'AI设计', 'AI工具', 'AI备课', 'AI论文',
  'Skill', 'Codex', 'Hermes', 'InfoXMed',
  'AI生成', 'AI去文字', 'AI制作', 'AI团队'
];

function extractKeywords(title) {
  const found = [];
  for (const kw of AI_KEYWORDS) {
    if (title.includes(kw) && !found.includes(kw)) found.push(kw);
  }
  return found.length > 0 ? found.join(', ') : 'AI工具';
}

// === Likes number formatting: keep Chinese 万/千 suffix ===
function formatLikes(s) {
  if (!s) return '';
  s = s.trim();
  const cnMatch = s.match(/([\d.]+)\s*[万千]/);
  if (cnMatch) {
    const suffix = s.includes('万') ? '万' : '千';
    const n = parseFloat(cnMatch[1]);
    return n.toFixed(1).replace(/\.0$/, '') + suffix;
  }
  const wMatch = s.match(/([\d.]+)\s*[wW]/);
  if (wMatch) {
    const n = parseFloat(wMatch[1]);
    return n.toFixed(1).replace(/\.0$/, '') + '万';
  }
  const kMatch = s.match(/([\d.]+)\s*[kK]/);
  if (kMatch) {
    const n = parseFloat(kMatch[1]);
    return n.toFixed(1).replace(/\.0$/, '') + '千';
  }
  const n = parseFloat(s.replace(/[^\d.]/g, ''));
  if (isNaN(n)) return s;
  if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  return String(Math.round(n));
}

// === Clean publish time: convert to mm-dd format ===
function cleanPublishTime(s) {
  if (!s) return '';
  s = s.trim();
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');

  const mmddMatch = s.match(/(\d{1,2})[-/](\d{1,2})/);
  if (mmddMatch && !s.match(/\d{4}/)) {
    return pad(parseInt(mmddMatch[1])) + '-' + pad(parseInt(mmddMatch[2]));
  }
  const ymdMatch = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (ymdMatch) {
    return pad(parseInt(ymdMatch[2])) + '-' + pad(parseInt(ymdMatch[3]));
  }
  const cnDateMatch = s.match(/(\d{1,2})月(\d{1,2})日/);
  if (cnDateMatch) {
    return pad(parseInt(cnDateMatch[1])) + '-' + pad(parseInt(cnDateMatch[2]));
  }
  if (s.includes('昨天') || s.includes('前天')) {
    const offset = s.includes('前天') ? 2 : 1;
    const d = new Date(now - offset * 24 * 60 * 60 * 1000);
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  const dayMatch = s.match(/(\d+)\s*天前/);
  if (dayMatch) {
    const d = new Date(now - parseInt(dayMatch[1]) * 24 * 60 * 60 * 1000);
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  const hourMatch = s.match(/(\d+)\s*小时前/);
  if (hourMatch) {
    return pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  }
  if (s.includes('分钟前') || s.includes('刚刚')) {
    return pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  }
  const weekMatch = s.match(/(\d+)\s*周前/);
  if (weekMatch) {
    const d = new Date(now - parseInt(weekMatch[1]) * 7 * 24 * 60 * 60 * 1000);
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  if (mmddMatch) {
    return pad(parseInt(mmddMatch[1])) + '-' + pad(parseInt(mmddMatch[2]));
  }
  return s;
}

// === B站 Collection ===
async function collectBilibili(page) {
  console.log('=== Collecting Bilibili (DOM click filter) ===');

  const keywordEncoded = encodeURIComponent(SEARCH_KEYWORD);
  const searchUrl = `https://search.bilibili.com/all?keyword=${keywordEncoded}&order=click`;
  console.log('Search URL:', searchUrl);

  await page.goto(searchUrl, { waitUntil: 'networkidle2', timeout: 30000 });
  await sleep(3000);
  await mutePage(page);

  console.log('Clicking "更多筛选"...');
  const moreFilterClicked = await page.evaluate(() => {
    const buttons = document.querySelectorAll('button.vui_button');
    for (const btn of buttons) {
      if (btn.textContent.trim() === '更多筛选' && btn.offsetWidth > 0) {
        btn.click();
        return true;
      }
    }
    return false;
  });
  console.log('更多筛选 clicked:', moreFilterClicked);
  await sleep(2000);

  console.log('Clicking "最近一周"...');
  const weekFilterClicked = await page.evaluate(() => {
    const buttons = document.querySelectorAll('button.vui_button');
    for (const btn of buttons) {
      if (btn.textContent.trim() === '最近一周' && btn.offsetWidth > 0) {
        btn.click();
        return true;
      }
    }
    return false;
  });
  console.log('最近一周 clicked:', weekFilterClicked);
  await sleep(4000);

  const currentUrl = page.url();
  console.log('Current URL after filter:', currentUrl);
  const hasDateFilter = currentUrl.includes('pubtime_begin_s');
  console.log('Date filter applied:', hasDateFilter);

  if (!hasDateFilter) {
    console.log('DOM click failed, falling back to URL params...');
    const now = new Date();
    const weekAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);
    const pubtime_begin = Math.floor(weekAgo.getTime() / 1000);
    const pubtime_end = Math.floor(now.getTime() / 1000);
    const fallbackUrl = `https://search.bilibili.com/all?keyword=${keywordEncoded}&order=click&pubtime_begin_s=${pubtime_begin}&pubtime_end_s=${pubtime_end}`;
    await page.goto(fallbackUrl, { waitUntil: 'networkidle2', timeout: 30000 });
    await sleep(3000);
  }

  const items = await page.evaluate(() => {
    const cards = document.querySelectorAll('.bili-video-card');
    const results = [];
    for (let i = 0; i < Math.min(20, cards.length); i++) {
      const card = cards[i];
      const titleEl = card.querySelector('h3, .bili-video-card__info--tit');
      const title = titleEl ? titleEl.textContent.trim() : '';
      const linkEl = card.querySelector('a[href*="/video/"]');
      const link = linkEl ? linkEl.href : '';
      const imgEl = card.querySelector('img');
      const cover = imgEl ? (imgEl.src || imgEl.getAttribute('data-src') || '') : '';
      const playEl = card.querySelector('.bili-video-card__stats--item:nth-child(1)');
      const play = playEl ? playEl.textContent.trim() : '';
      const authorEl = card.querySelector('.bili-video-card__info--author');
      const author = authorEl ? authorEl.textContent.trim() : '';
      const dateEl = card.querySelector('.bili-video-card__info--date');
      const date = dateEl ? dateEl.textContent.trim().replace('· ', '') : '';
      if (title && link) results.push({ title, link, cover, play, author, date });
    }
    return results;
  });

  console.log(`Extracted ${items.length} B站 items`);
  const top10 = items.slice(0, MAX_ITEMS).map((item, i) => ({
    rank: i + 1, platform: 'B站', title: item.title, link: item.link,
    cover: item.cover, likes: '', plays: formatLikes(item.play),
    publishTime: cleanPublishTime(item.date), author: item.author,
    keywords: extractKeywords(item.title)
  }));
  console.log(`Top ${top10.length} B站 items`);
  return top10;
}

// === 小红书 Collection ===
async function collectXiaohongshu(page) {
  console.log('=== Collecting Xiaohongshu ===');

  await page.goto('https://www.xiaohongshu.com', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
  await sleep(1000);
  const xhsCookies = getCookies('%xiaohongshu%');
  console.log(`Setting ${xhsCookies.length} Xiaohongshu cookies`);
  if (xhsCookies.length === 0) {
    console.log('WARNING: No Xiaohongshu cookies found! Collection may return low-quality results.');
  }
  await setCookiesViaCDP(page, xhsCookies);
  await page.setViewport({ width: 1920, height: 1080 });

  const keywordEncoded = encodeURIComponent(SEARCH_KEYWORD);
  await page.goto(`https://www.xiaohongshu.com/search_result?keyword=${keywordEncoded}`, {
    waitUntil: 'networkidle2', timeout: 30000
  });
  await sleep(3000);
  await mutePage(page);

  console.log('Looking for filter options...');
  const filterClicked = await page.evaluate(() => {
    const allElements = document.querySelectorAll('div, span, button, a, li');
    for (const el of allElements) {
      const text = el.textContent.trim();
      if (text === '一周内' || text === '近一周' || text === '7天内') {
        el.click();
        return 'clicked: ' + text;
      }
    }
    for (const el of allElements) {
      const text = el.textContent.trim();
      if (text === '筛选' && el.offsetWidth > 0) {
        el.click();
        return 'clicked filter dropdown';
      }
    }
    return 'no filter found';
  });
  console.log('Filter:', filterClicked);

  if (filterClicked === 'clicked filter dropdown') {
    await sleep(2000);
    const subFilterClicked = await page.evaluate(() => {
      const allElements = document.querySelectorAll('div, span, button, a, li');
      for (const el of allElements) {
        const text = el.textContent.trim();
        if (text === '一周内' || text === '近一周' || text === '7天内' || text === '一周') {
          el.click();
          return 'clicked: ' + text;
        }
      }
      return 'no sub-filter found';
    });
    console.log('Sub-filter:', subFilterClicked);
  }

  const sortClicked = await page.evaluate(() => {
    const allElements = document.querySelectorAll('div, span, button, a, li');
    for (const el of allElements) {
      const text = el.textContent.trim();
      if (text === '最多点赞' && el.offsetWidth > 0) {
        el.click();
        return 'clicked: 最多点赞';
      }
    }
    return 'no sort found';
  });
  console.log('Sort:', sortClicked);

  await sleep(3000);

  for (let i = 0; i < 6; i++) {
    await page.evaluate(() => window.scrollBy(0, window.innerHeight));
    await sleep(1500);
  }
  await mutePage(page);

  const items = await page.evaluate(() => {
    const results = [];
    const selectors = ['section.note-item', '.note-item', '[class*="note-item"]', '.feeds-container section', 'section[class*="note"]'];
    let cards = [];
    for (const sel of selectors) {
      cards = document.querySelectorAll(sel);
      if (cards.length > 0) break;
    }

    cards.forEach((card, idx) => {
      if (idx >= 30) return;
      let title = '';
      const titleEl = card.querySelector('[class*="title"], .title, h3, a[title]');
      if (titleEl) title = titleEl.textContent?.trim() || titleEl.getAttribute('title') || '';
      if (!title) { const l = card.querySelector('a'); title = l?.textContent?.trim() || ''; }

      let link = '';
      const linkEl = card.querySelector('a[href*="/explore/"], a[href*="/discovery/"]') || card.querySelector('a');
      if (linkEl) link = linkEl.href || '';

      let cover = '';
      const imgEl = card.querySelector('img');
      if (imgEl) cover = imgEl.src || imgEl.getAttribute('data-src') || '';

      let likes = '';
      const likeEl = card.querySelector('[class*="like"] [class*="count"], [class*="count"], [class*="like-wrapper"]');
      if (likeEl) likes = likeEl.textContent?.trim() || '';

      let author = '';
      const authorEl = card.querySelector('[class*="author"] [class*="name"], .author-wrapper .name, .user-info .name');
      if (authorEl) author = authorEl.textContent?.trim() || '';

      let publishTime = '';
      const timeEl = card.querySelector('[class*="time"], [class*="date"], .date');
      if (timeEl) publishTime = timeEl.textContent?.trim() || '';

      if (!author) {
        const footerEl = card.querySelector('[class*="footer"], [class*="bottom"], .author-wrapper');
        if (footerEl) {
          const footerText = footerEl.textContent.trim();
          const match = footerText.match(/^(.+?)(\d+[天小时分钟周前]+|刚刚|昨天)/);
          if (match) {
            author = match[1].trim();
            if (!publishTime) publishTime = match[2];
          } else {
            author = footerText;
          }
        }
      }

      if (title && link) results.push({ title, link, cover, likes, author, publishTime });
    });
    return results;
  });

  console.log(`Extracted ${items.length} 小红书 items`);

  const parseLikes = (s) => {
    if (!s) return 0;
    s = s.replace(/[^\d.万千]/g, '');
    return s.includes('万') ? parseFloat(s) * 10000 : parseFloat(s) || 0;
  };
  items.sort((a, b) => parseLikes(b.likes) - parseLikes(a.likes));

  const top10 = items.slice(0, MAX_ITEMS).map((item, i) => {
    let cleanAuthor = (item.author || '').replace(/(\d+天前|昨天\s*\d{1,2}:\d{2}|昨天|前天|刚刚|\d+小时前|\d+分钟前)$/, '').trim();
    return {
      rank: i + 1, platform: '小红书', title: item.title, link: item.link,
      cover: item.cover, likes: formatLikes(item.likes), plays: '',
      publishTime: cleanPublishTime(item.publishTime || ''), author: cleanAuthor,
      keywords: extractKeywords(item.title)
    };
  });
  console.log(`Top ${top10.length} 小红书 items`);
  return top10;
}

// === 抖音 Collection (纯 curl + cookie API 调用，无需浏览器) ===
async function collectDouyin() {
  console.log('=== Collecting Douyin (curl + cookie API) ===');

  const DOUYIN_DATA_FILE = path.join(OUTPUT_DIR, 'douyin_data.json');

  if (!COOKIE_DB || COOKIE_DB.startsWith('【')) {
    console.log('WARNING: cookie_db not configured! Douyin collection will be skipped.');
    if (fs.existsSync(DOUYIN_DATA_FILE)) {
      console.log('Loading pre-collected data as fallback...');
      const data = JSON.parse(fs.readFileSync(DOUYIN_DATA_FILE, 'utf-8'));
      console.log(`Loaded ${data.length} Douyin items from file`);
      return data;
    }
    return [];
  }

  function getDouyinCookieString() {
    try {
      const cmd = `sqlite3 ${COOKIE_DB} "SELECT name||'='||value FROM cookies WHERE host_key LIKE '%douyin%'" 2>/dev/null`;
      const output = execSync(cmd, { encoding: 'utf-8' }).trim();
      return output.split('\n').join('; ');
    } catch (e) {
      console.log('Cookie提取失败:', e.message);
      return '';
    }
  }

  try {
    const cookieStr = getDouyinCookieString();
    if (!cookieStr) {
      console.log('ERROR: No douyin cookies found!');
      return [];
    }
    console.log(`Cookie string length: ${cookieStr.length}`);

    const keywordEncoded = encodeURIComponent(SEARCH_KEYWORD);
    const apiUrl = `https://www.douyin.com/aweme/v1/web/search/item/?device_platform=webapp&aid=6383&channel=channel_pc_web&search_channel=aweme_web&keyword=${keywordEncoded}&search_source=normal_search&query_correct_type=1&is_filter_search=1&from_group_id=&offset=0&count=20&type=video&publish_time=7&sort_type=1`;

    const cookieFile = path.join(OUTPUT_DIR, 'douyin_cookie.txt');
    fs.writeFileSync(cookieFile, cookieStr);

    const outputFile = path.join(OUTPUT_DIR, 'douyin_api_response.json');
    const cmd = `curl -s -o ${outputFile} -w "%{http_code}" "${apiUrl}" ` +
      `-H "User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36" ` +
      `-H "Referer: https://www.douyin.com/search/${keywordEncoded}?type=video&publish_time=7&sort_type=1" ` +
      `-H "Cookie: $(cat ${cookieFile})" ` +
      `--compressed`;

    console.log('Calling Douyin search API...');
    const httpCode = execSync(cmd, { encoding: 'utf-8', timeout: 30000 }).trim();
    console.log(`HTTP status: ${httpCode}`);

    if (httpCode !== '200') {
      console.log(`API returned non-200 status: ${httpCode}`);
      return [];
    }

    const jsonStr = fs.readFileSync(outputFile, 'utf-8');
    const json = JSON.parse(jsonStr);

    if (json.status_code && json.status_code !== 0) {
      console.log(`API error: status_code=${json.status_code}, status_msg=${json.status_msg || ''}`);
      return [];
    }

    const items = json.data || [];
    console.log(`API returned ${items.length} search results`);

    if (items.length === 0) {
      console.log('No results returned');
      fs.writeFileSync(path.join(OUTPUT_DIR, 'douyin_raw.json'), JSON.stringify(json, null, 2));
      return [];
    }

    const processed = items.slice(0, MAX_ITEMS).map((item, i) => {
      const aweme = item.aweme_info || item;
      const desc = aweme.desc || '';
      const awemeId = aweme.aweme_id || '';
      const link = awemeId ? `https://www.douyin.com/video/${awemeId}` : '';

      let cover = '';
      if (aweme.video?.cover?.url_list?.[0]) cover = aweme.video.cover.url_list[0];
      else if (aweme.video?.origin_cover?.url_list?.[0]) cover = aweme.video.origin_cover.url_list[0];
      else if (aweme.video?.dynamic_cover?.url_list?.[0]) cover = aweme.video.dynamic_cover.url_list[0];

      const likes = aweme.statistics?.digg_count || 0;
      const plays = aweme.statistics?.play_count || 0;
      const author = aweme.author?.nickname || '';

      let publishTime = '';
      if (aweme.create_time) {
        const d = new Date(aweme.create_time * 1000);
        const pad = (n) => String(n).padStart(2, '0');
        publishTime = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      }

      return {
        rank: i + 1, platform: '抖音', title: desc, link, cover,
        likes: formatLikes(String(likes)), plays: formatLikes(String(plays)),
        publishTime, author, keywords: extractKeywords(desc)
      };
    });

    fs.writeFileSync(DOUYIN_DATA_FILE, JSON.stringify(processed, null, 2));
    fs.writeFileSync(path.join(OUTPUT_DIR, 'douyin_raw.json'), JSON.stringify(json, null, 2));

    console.log(`Top ${processed.length} Douyin items`);
    processed.forEach(item => {
      console.log(`  #${item.rank} | ${item.title.substring(0, 50)} | 赞:${item.likes} | 播放:${item.plays} | ${item.publishTime} | ${item.author}`);
    });
    return processed;

  } catch (error) {
    console.log(`Douyin collection failed: ${error.message}`);
    if (fs.existsSync(DOUYIN_DATA_FILE)) {
      console.log('Loading pre-collected data as fallback...');
      const data = JSON.parse(fs.readFileSync(DOUYIN_DATA_FILE, 'utf-8'));
      console.log(`Loaded ${data.length} Douyin items from file`);
      return data;
    }
    return [];
  }
}

// === Feishu: Write via Open API ===
async function getTenantAccessToken() {
  const body = JSON.stringify({ app_id: FEISHU_APP_ID, app_secret: FEISHU_APP_SECRET });
  const output = execSync(`curl -s -X POST https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal -H 'Content-Type: application/json' -d '${body}'`, { encoding: 'utf-8' });
  const data = JSON.parse(output);
  if (data.code !== 0) throw new Error(`Token error: ${data.msg}`);
  return data.tenant_access_token;
}

async function writeToFeishu(page, allData) {
  console.log('=== Writing to Feishu via Open API ===');

  const token = await getTenantAccessToken();
  console.log('Got tenant_access_token');

  const baseUrl = `https://open.feishu.cn/open-apis/bitable/v1/apps/${APP_TOKEN}/tables/${TABLE_ID}/records`;

  console.log('Fetching existing records...');
  let existingLinks = new Set();
  let allRecordIds = [];
  let pageToken = null;

  do {
    const url = `${baseUrl}?page_size=500${pageToken ? '&page_token=' + pageToken : ''}`;
    const output = execSync(`curl -s -H 'Authorization: Bearer ${token}' '${url}'`, { encoding: 'utf-8' });
    const data = JSON.parse(output);
    if (data.code !== 0) throw new Error(`List error: ${data.msg}`);

    if (data.data.items) {
      for (const item of data.data.items) {
        allRecordIds.push(item.record_id);
        const linkField = item.fields['链接'];
        if (typeof linkField === 'string') existingLinks.add(linkField);
        else if (linkField && linkField.link) existingLinks.add(linkField.link);
      }
    }
    pageToken = data.data.has_more ? data.data.page_token : null;
  } while (pageToken);

  console.log(`Found ${allRecordIds.length} existing records, ${existingLinks.size} unique links`);

  for (const item of allData) {
    item.isNew = !existingLinks.has(item.link);
  }

  if (allRecordIds.length > 0) {
    console.log(`Deleting ${allRecordIds.length} existing records...`);
    for (let i = 0; i < allRecordIds.length; i += 500) {
      const batch = allRecordIds.slice(i, i + 500);
      const body = JSON.stringify({ records: batch });
      const tempFile = path.join(OUTPUT_DIR, 'feishu_delete_batch.json');
      fs.writeFileSync(tempFile, body);
      const output = execSync(`curl -s -X POST '${baseUrl}/batch_delete' -H 'Authorization: Bearer ${token}' -H 'Content-Type: application/json' -d @${tempFile}`, { encoding: 'utf-8' });
      const data = JSON.parse(output);
      if (data.code !== 0) console.error(`Delete error: ${data.msg}`);
      else console.log(`  Deleted ${batch.length} records`);
    }
    await sleep(1000);
  }

  console.log(`Creating ${allData.length} new records...`);
  const records = allData.map(item => ({
    fields: {
      '采集日期': Date.now(),
      '平台': item.platform,
      '排名': item.rank,
      '标题': item.title,
      '链接': item.link,
      '封面图': item.cover || '',
      '点赞数': item.likes || '',
      '播放量': item.plays || '',
      '发布时间': item.publishTime || '',
      '作者': item.author || '',
      'AI工具关键词': item.keywords ? item.keywords.split(', ') : ['AI工具'],
      '是否新增': item.isNew ? 'NEW' : '已有'
    }
  }));

  for (let i = 0; i < records.length; i += 500) {
    const batch = records.slice(i, i + 500);
    const body = JSON.stringify({ records: batch });
    const tempFile = path.join(OUTPUT_DIR, 'feishu_create_batch.json');
    fs.writeFileSync(tempFile, body);
    const output = execSync(`curl -s -X POST '${baseUrl}/batch_create' -H 'Authorization: Bearer ${token}' -H 'Content-Type: application/json' -d @${tempFile}`, { encoding: 'utf-8' });
    const data = JSON.parse(output);
    if (data.code !== 0) {
      console.error(`Create error: ${data.msg}`);
      console.error('Details:', JSON.stringify(data).substring(0, 500));
    } else {
      console.log(`  Created ${batch.length} records`);
    }
  }

  console.log('=== Feishu write complete ===');
  return true;
}

// === Main ===
async function main() {
  console.log('Launching headless Chrome (muted)...');
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled', '--mute-audio']
  });

  try {
    const page = await browser.newPage();
    await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
    await page.setViewport({ width: 1920, height: 1080 });

    const biliData = await collectBilibili(page);
    console.log('---');

    const client = await page.target().createCDPSession();
    await client.send('Network.clearBrowserCookies');

    const xhsData = await collectXiaohongshu(page);
    console.log('---');

    await client.send('Network.clearBrowserCookies');

    const dyData = await collectDouyin();
    console.log('---');

    const allData = [...biliData, ...xhsData, ...dyData];
    console.log(`\nTotal collected: ${allData.length} items`);
    console.log(`  B站: ${biliData.length}, 小红书: ${xhsData.length}, 抖音: ${dyData.length}`);

    fs.writeFileSync(path.join(OUTPUT_DIR, 'collected_data.json'), JSON.stringify(allData, null, 2));

    if (allData.length === 0) {
      console.log('ERROR: No data collected!');
      return;
    }

    allData.forEach(item => {
      console.log(`  ${item.platform} #${item.rank} | ${item.title.substring(0, 40)} | ${item.publishTime} | ${item.keywords}`);
    });

    console.log('\n=== Writing to Feishu ===');
    await writeToFeishu(page, allData);

    console.log('\n=== Done ===');
    console.log(`Collection date: ${today}`);
    console.log(`Total items: ${allData.length}`);

  } catch (error) {
    console.error('Error:', error.message);
    console.error(error.stack);
  } finally {
    await browser.close();
  }
}

main();
