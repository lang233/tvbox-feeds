// fongmi_fixed.js — 2026-11-10 播放接口适配
// FongMi / 影视TV QuickJS Spider adapter —— 优化版
// 基于 huangguo.js 重构，站点抓取/解析逻辑保持不变，重点修复：
import 'assets://js/lib/crypto-js.js';
const PROXY_MAX_TIMEOUT = 120000;

function readPageRequestExtension(ext) {
  if (typeof ext === 'string') {
    // 影视仓电视版收到原始 JSON 时会在宿主线程调用 QuickJS 解析。
    if (ext.indexOf('json:') === 0) ext = ext.slice(5);
    try { ext = JSON.parse(ext); }
    catch (error) { return {}; }
  }
  return ext && typeof ext === 'object' && !Array.isArray(ext) ? ext : {};
}

function postProxy(endpoint, body) {
  let code;
  let result;
  try {
    const response = req(endpoint, {
      method: 'post',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeout: PROXY_MAX_TIMEOUT + 10000
    });
    code = Number(response && response.code);
    if (!(code >= 200 && code < 300)) throw new Error('HTTP ' + code);
    result = typeof response.content === 'string' ? JSON.parse(response.content) : response.content;
  } catch (error) {
    if (code === 500 && body.cmd === 'request.get' && body.session !== undefined) {
      try {
        postProxy(endpoint, { cmd: 'sessions.destroy', session: body.session });
      } catch (destroyError) {
        // 保留取页失败的提示。
      }
    }
    throw new Error('代理请求失败，请检查代理服务');
  }
  if (!result || result.status !== 'ok') throw new Error('代理服务返回失败');
  return result;
}

function unwrapBrowserJson(content) {
  const pre = /^\s*</.test(content) && content.match(/<pre\b[^>]*>([\s\S]*?)<\/pre>/i);
  if (!pre) return content;
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return pre[1].replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => entities[name]);
}

function createPageRequest() {
  let proxy;
  let sessionId;

  return {
    init(ext) {
      const config = readPageRequestExtension(ext);
      proxy = config.cfProxy;
      sessionId = undefined;
      if (proxy && proxy.session !== undefined && proxy.session !== null && proxy.session !== '') {
        sessionId = proxy.session;
      }
      return config;
    },

    get enabled() { return !!proxy; },

    get(url, options, expectJson = false) {
      if (!proxy) return req(url, options);
      const { solution } = postProxy(proxy.url, {
        cmd: 'request.get', url, maxTimeout: PROXY_MAX_TIMEOUT, session: sessionId
      });
      const code = Number(solution && solution.status);
      if (!solution || !(code >= 100 && code < 600) || typeof solution.response !== 'string') {
        throw new Error('代理响应缺少网页内容或状态码');
      }
      return { code, content: expectJson ? unwrapBrowserJson(solution.response) : solution.response };
    }
  };
}


const SITE = 'https://huangguoai.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const IMG_KEY = 'f5d965df75336270';
const IMG_IV = '97b60394abc2fbe1';
const TIMEOUT_MS = 7000;      // 单封面取图超时(ms)
const pageRequest = createPageRequest();
const DEBUG = false;          // 置 true 可打印取图/解密失败原因
// 服务端解密Worker地址。填上后封面 URL 直接指向明文图（TV端稳定，推荐）：
// 留空 '' 则回退到蜘蛛 proxy() 运行时解密（依赖 app 把封面请求走代理，TV 上不稳）。
const DECRYPT_HOST = 'https://huangguo-cover.qq308375072.workers.dev';

const EMPTY_IMAGE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=';

const HEADERS = {
  'User-Agent': UA,
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9',
  'Referer': SITE + '/'
};

const CLASSES = [
  { type_id: 'original', type_name: '全部' },
  { type_id: 'tags', type_name: '标签分类' },
  { type_id: 'topics', type_name: '专题' },
  { type_id: 'ai-duanju',  type_name: '短剧' },
  { type_id: 'ai-manju',   type_name: '漫剧' },
  { type_id: 'ranks/hot',  type_name: '排行榜' }
];

const CHANNEL_SORTS = {
  key: 'sort', name: '排序', options: [
    { n: '最新更新', v: 'latest', suffix: '', panel: 'latest' },
    { n: '当前热播', v: 'hot', suffix: 'hot', panel: 'hot' },
    { n: '精选推荐', v: 'random', suffix: 'random', panel: 'random' }
  ]
};

const CHANNEL_FILTERS = {
  original: {
    key: 'type', name: '内容类型', options: [
      { n: '全部原创', v: 'all', suffix: '', panel: 'drama' },
      { n: '原创漫剧', v: 'manju', suffix: 'manju', panel: 'comic' },
      { n: '原创短剧', v: 'duanju', suffix: 'duanju', panel: 'short' }
    ]
  },
  'ai-duanju': CHANNEL_SORTS,
  'ai-manju': CHANNEL_SORTS,
  'ranks/hot': {
    key: 'board', name: '榜单', options: [
      { n: '热播榜', v: 'hot', route: 'ranks/hot' },
      { n: '推荐榜', v: 'recommend', route: 'ranks/recommend' },
      { n: '飙升榜', v: 'potential', route: 'ranks/potential' }
    ]
  }
};

function log(msg) {
  if (!DEBUG) return;
  try {
    if (typeof console !== 'undefined' && console.log) console.log('[huangguo] ' + msg);
  } catch (e) {}
}

function fix(u) {
  if (!u) return '';
  u = String(u).replace(/&amp;/g, '&');
  if (u.indexOf('//') === 0) return 'https:' + u;
  if (u.indexOf('/') === 0) return SITE + u;
  return u;
}

function coverUrl(u) {
  u = fix(u).replace(/\?.*$/, '');
  if (!/^https?:\/\//i.test(u)) return '';
  // 优先走服务端解密：封面变成明文图，TV 端直接加载，稳定可靠，绕开 proxy() 链路。
  // 未配置 DECRYPT_HOST 时回退到蜘蛛 proxy() 运行时解密。
  if (DECRYPT_HOST) return DECRYPT_HOST + '/?url=' + encodeURIComponent(u);
  return getProxy(true) + '&siteKey=huangguo&url=' + encodeURIComponent(u);
}

function imageType(b64) {
  if (b64.indexOf('/9j/') === 0) return 'image/jpeg';
  if (b64.indexOf('iVBOR') === 0) return 'image/png';
  if (b64.indexOf('UklGR') === 0) return 'image/webp';
  if (b64.indexOf('R0lGOD') === 0) return 'image/gif';
  return '';
}

// ---------- 解密（优化核心） ----------

// 字节数组 -> 小写十六进制
function bytesToHex(buf) {
  let h = '';
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i] & 0xff;
    h += (c < 16 ? '0' : '') + c.toString(16);
  }
  return h;
}

// 把 req 返回的“任意形态”响应体，统一转成【原始密文的十六进制】
// 覆盖四种情况：base64 字符串 / latin1 原始字节字符串 / ArrayBuffer / Uint8Array
function toCipherHex(content) {
  if (content == null) return '';
  if (typeof content === 'string') {
    const s = String(content).replace(/\s+/g, '');
    // 形态A：base64 字符串（buffer:2 的常见返回），解码后长度须为 16 的倍数
    if (s.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s)) {
      try {
        const wa = CryptoJS.enc.Base64.parse(s);
        if (wa.sigBytes && wa.sigBytes % 16 === 0) return CryptoJS.enc.Hex.stringify(wa);
      } catch (e) { log('base64 parse failed: ' + e); }
    }
    // 形态B：latin1 原始字节字符串（部分引擎把 buffer:2 当成原始字节返回）
    const arr = new Array(s.length);
    for (let i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
    return bytesToHex(arr);
  }
  // 形态C：ArrayBuffer / Uint8Array / 数字数组
  if (content instanceof ArrayBuffer) return bytesToHex(new Uint8Array(content));
  if (content instanceof Uint8Array) return bytesToHex(content);
  if (Array.isArray(content)) return bytesToHex(Uint8Array.from(content));
  if (content && typeof content.byteLength === 'number') {
    try { return bytesToHex(new Uint8Array(content.buffer || content)); } catch (e) { log('arraybuffer convert failed'); }
  }
  return '';
}

// 对密文 hex 做 AES-128-CBC(NoPadding) 解密，去填充、截尾，返回 base64 图片；失败返回 ''
function decryptHex(hex) {
  if (!hex || hex.length % 32) { log('cipher hex length invalid: ' + (hex || '').length); return ''; }
  const ciphertext = CryptoJS.enc.Hex.parse(hex);
  const plaintext = CryptoJS.AES.decrypt(
    { ciphertext: ciphertext },
    CryptoJS.enc.Utf8.parse(IMG_KEY),
    { iv: CryptoJS.enc.Utf8.parse(IMG_IV), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.NoPadding }
  );
  let h = CryptoJS.enc.Hex.stringify(plaintext).toLowerCase();
  if (!/^(ffd8|89504e470d0a1a0a|52494646|47494638)/.test(h)) { log('bad image magic: ' + h.slice(0, 8)); return ''; }
  // 去 PKCS#7 填充
  const pad = parseInt(h.slice(-2), 16);
  if (pad > 0 && pad <= 16 && h.slice(-2 * pad) === pad.toString(16).padStart(2, '0').repeat(pad)) {
    h = h.slice(0, -2 * pad);
  }
  // 截断到图片真正结尾，丢弃尾部多余字节（JPEG 到 FFD9，PNG 到 IEND）
  let end = h.lastIndexOf('ffd9');
  if (h.indexOf('ffd8') === 0 && end >= 0) h = h.slice(0, end + 4);
  end = h.lastIndexOf('49454e44ae426082');
  if (h.indexOf('89504e47') === 0 && end >= 0) h = h.slice(0, end + 16);
  const out = CryptoJS.enc.Base64.stringify(CryptoJS.enc.Hex.parse(h));
  if (!imageType(out)) { log('decoded output is not a valid image'); return ''; }
  return out;
}

// ---------- HTML 解析（保持原逻辑不变） ----------

function stripTags(s) {
  return String(s || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function getHtml(url, referer) {
  const headers = Object.assign({}, HEADERS);
  if (referer) headers.Referer = referer;
  const r = pageRequest.get(url, { method: 'get', headers: headers, timeout: TIMEOUT_MS }, url.indexOf(SITE + '/api/') === 0);
  const code = Number(r && r.code);
  // 下线页和错误页也包含推荐卡片，不能作为分类或详情继续解析。
  if (!(code >= 200 && code < 300)) throw new Error('HTTP ' + code);
  return typeof r.content === 'string' ? r.content : '';
}

function gridSlices(html, allGrids) {
  const re = /<div\s+class="[^"]*\bhg-card-grid\b[^"]*"[^>]*>/g;
  const starts = [];
  let m;
  while ((m = re.exec(html)) !== null) starts.push(m.index + m[0].length);
  if (!starts.length) return [html];
  const slices = [];
  const n = allGrids ? starts.length : 1;
  for (let i = 0; i < n; i++) {
    const to = i + 1 < starts.length ? starts[i + 1] : html.length;
    slices.push(html.slice(starts[i], to));
  }
  return slices;
}

function cardBlocks(slice) {
  const re = /<div\s+class="[^"]*\bhg-drama-card\b[^"]*"[^>]*>/g;
  const starts = [];
  let m;
  while ((m = re.exec(slice)) !== null) starts.push(m.index + m[0].length);
  const blocks = [];
  for (let i = 0; i < starts.length; i++) {
    const to = i + 1 < starts.length ? starts[i + 1] : slice.length;
    blocks.push(slice.slice(starts[i], to));
  }
  return blocks;
}

function parseCardBlock(block) {
  // New site uses /video/ID/ ; old source used /detail/ID/
  const a = block.match(/href="[^"]*\/(?:detail|video)\/(\d+)\/[^"]*"/);
  if (!a) return null;
  const vid = a[1];

  const imgM = block.match(/data-src="([^"]+)"/) || block.match(/src="([^"]+)"/);
  let title = '';

  const t = block.match(/hg-drama-card__title[^>]*>([\s\S]*?)<\/a>/);
  if (t) title = stripTags(t[1]);

  if (!title) {
    const tt = block.match(/<a[^>]+href="[^"]*\/(?:detail|video)\/\d+\/[^"]*"[^>]*>([\s\S]*?)<\/a>/);
    if (tt) title = stripTags(tt[1]);
  }
  if (!title) return null;

  const ep = block.match(/hg-drama-card__episode[^>]*>([\s\S]*?)<\/span>/);
  const score = block.match(/hg-drama-card__score[^>]*>([\s\S]*?)<\/span>/);
  const rem = ep ? stripTags(ep[1]) : '';
  const sc = score ? stripTags(score[1]) : '';

  return {
    vod_id: vid,
    vod_name: title,
    vod_pic: coverUrl(imgM ? imgM[1] : ''),
    vod_remarks: rem && sc ? rem + ' · ' + sc : (rem || sc)
  };
}

function parseGridCards(html, allGrids) {
  if (!html) return [];
  const list = [];
  const seen = {};
  const slices = gridSlices(html, allGrids);

  for (let si = 0; si < slices.length; si++) {
    const blocks = cardBlocks(slices[si]);
    for (let bi = 0; bi < blocks.length; bi++) {
      try {
        const item = parseCardBlock(blocks[bi]);
        if (!item || seen[item.vod_id]) continue;
        seen[item.vod_id] = true;
        list.push(item);
      } catch (e) {}
    }
  }

  // Fallback for site layout changes: parse links around /video/ID/
  if (!list.length) {
    const re = /<a\b[^>]*href="([^"]*\/video\/(\d+)\/)[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const id = m[2];
      if (seen[id]) continue;
      let name = stripTags(m[3]);
      name = name.replace(/全集在线观看\s*$/g, '').trim();
      if (!name || /^\d+$/.test(name)) continue;
      seen[id] = true;
      list.push({ vod_id: id, vod_name: name, vod_pic: '', vod_remarks: '' });
    }
  }

  return list;
}

function channelGrid(html, panel) {
  const grids = /<div\b[^>]*\bclass="[^"]*\bhg-card-grid\b[^"]*"[^>]*>/gi;
  let hasPanels = false;
  let grid;
  while ((grid = grids.exec(html)) !== null) {
    const marker = grid[0].match(/\bdata-channel-panel="([^"]+)"/i);
    if (!marker) continue;
    hasPanels = true;
    if (marker[1] !== panel) continue;

    const divs = /<\/?div\b[^>]*>/gi;
    divs.lastIndex = grids.lastIndex;
    let depth = 1;
    let div;
    while ((div = divs.exec(html)) !== null) {
      depth += div[0][1] === '/' ? -1 : 1;
      if (!depth) {
        const cards = html.slice(grids.lastIndex, div.index).trim();
        if (cards) return cards;
        // 官网首次打开频道时，把其他面板的卡片放在各自的模板中。
        const template = html.match(new RegExp('<template\\b[^>]*\\bdata-panel-cards="' + panel + '"[^>]*>([\\s\\S]*?)</template>', 'i'));
        return template ? template[1] : '';
      }
    }
    return '';
  }
  return hasPanels ? '' : html;
}

function channelPagecount(html, url, page) {
  let pagecount = page;
  const links = html.match(/<a\b[^>]*\bclass="[^"]*\bhg-pager__(?:page|arrow)\b[^"]*"[^>]*>/g) || [];
  for (const link of links) {
    const href = fix((link.match(/\bhref="([^"]+)"/) || [])[1]);
    if (href.indexOf(url) !== 0) continue;
    const number = href.slice(url.length).match(/^(\d+)\/$/);
    if (number) pagecount = Math.max(pagecount, Number(number[1]));
  }
  return pagecount;
}

function filteredChannel(tid, page, extend, filter) {
  if (typeof extend === 'string') {
    try { extend = JSON.parse(extend); }
    catch (e) { extend = null; }
  }
  const selected = filter.options.find(option => extend && option.v === extend[filter.key]) || filter.options[0];
  if (selected.route) {
    const list = page === 1 ? parseRanks(getHtml(SITE + '/' + selected.route + '/')) : [];
    return { list: list, page: page, pagecount: page, limit: list.length };
  }

  const route = selected.suffix ? tid + '/' + selected.suffix : tid;
  const url = SITE + '/' + route + '/';
  const html = getHtml(page > 1 ? url + page + '/' : url);
  const list = parseGridCards(channelGrid(html, selected.panel), false);
  return { list: list, page: page, pagecount: list.length ? channelPagecount(html, url, page) : page, limit: list.length };
}

function parseRanks(html) {
  if (!html) return [];
  const list = [];
  const seen = {};

  const listM = html.match(/<div\s+class="[^"]*\bhg-rank-list\b[^"]*"[^>]*>/);
  const slice = html.slice(listM ? listM.index + listM[0].length : 0);
  const re = /<div\s+class="[^"]*\bhg-rank-item\b[^"]*"[^>]*>/g;
  const starts = [];
  let m;
  while ((m = re.exec(slice)) !== null) starts.push(m.index + m[0].length);

  for (let i = 0; i < starts.length; i++) {
    const to = i + 1 < starts.length ? starts[i + 1] : slice.length;
    const block = slice.slice(starts[i], to);
    const a = block.match(/href="[^"]*\/(?:detail|video)\/(\d+)\/[^"]*"/);
    if (!a || seen[a[1]]) continue;

    const id = a[1];
    const imgM = block.match(/data-src="([^"]+)"/) || block.match(/src="([^"]+)"/);
    let title = '';
    const t = block.match(/hg-rank-item__title[^>]*>([\s\S]*?)<\/h2>/);
    if (t) title = stripTags(t[1]);
    if (!title) {
      const tt = block.match(/<a[^>]+href="[^"]*\/(?:detail|video)\/\d+\/[^"]*"[^>]*>([\s\S]*?)<\/a>/);
      if (tt) title = stripTags(tt[1]);
    }
    if (!title) continue;

    const tags = block.match(/hg-rank-item__tags[^>]*>([\s\S]*?)<\/div>/);
    seen[id] = true;
    list.push({
      vod_id: id,
      vod_name: title,
      vod_pic: coverUrl(imgM ? imgM[1] : ''),
      vod_remarks: tags ? stripTags(tags[1]) : ''
    });
  }

  return list.length ? list : parseGridCards(html, true);
}

function parseTitle(html, fallback) {
  const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) return stripTags(h1[1]);
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (title) return stripTags(title[1]).replace(/\s*[-|｜].*$/, '').trim();
  return fallback || '';
}

function parsePic(html) {
  const data = html.match(/id=["']videoInitialData["'][^>]*>([\s\S]*?)<\/script>/i);
  if (data) {
    try {
      const pic = JSON.parse(data[1]).coverSrc;
      if (pic) return coverUrl(pic);
    } catch (e) {}
  }
  const og = html.match(/<meta\b[^>]*(?:property|name)="og:image"[^>]*content="([^"]+)"[^>]*>/i) ||
             html.match(/<meta\b[^>]*content="([^"]+)"[^>]*(?:property|name)="og:image"[^>]*>/i);
  if (og) return coverUrl(og[1]);
  const pic = html.match(/<img\b[^>]*(?:class="[^"]*hg-web-detail[^\"]*"[^>]*)?(?:data-src|src)="([^"]+)"/i);
  return coverUrl(pic ? pic[1] : '');
}

function parseEpisodes(html, id) {
  const eps = [];
  const seen = {};

  // First try the dedicated episode grid used by the original site source.
  const gridM = html.match(/<div\s+class="[^"]*\bhg-web-detail__ep-grid\b[^"]*"[^>]*>([\s\S]*?)<\/div>/);
  const scope = gridM ? gridM[1] : html;
  const are = /<a\b[^>]*>[\s\S]*?<\/a>/g;
  let m;
  while ((m = are.exec(scope)) !== null) {
    const tag = m[0];
    const hrefM = tag.match(/href="([^"]+)"/);
    if (!hrefM) continue;
    const href = fix(hrefM[1]);
    if (href.indexOf('/video/' + id + '/') === -1 && href.indexOf('/detail/' + id + '/') === -1) continue;

    let ep = '';
    const eidM = tag.match(/data-ep-id="([^"]*)"/);
    if (eidM && eidM[1]) ep = eidM[1];
    if (!ep) {
      const p = href.match(/\/ep-(\d+)\/?/);
      if (p) ep = p[1];
    }
    if (!ep) {
      const tx = stripTags(tag).match(/(\d+)/);
      if (tx) ep = String(parseInt(tx[1], 10));
    }
    if (!ep) ep = '1';
    if (seen[ep]) continue;
    seen[ep] = true;
    eps.push({ ep: ep, url: href });
  }

  // If the grid selector changed, search the full page for /video/ID/ep-N/ links.
  const vre = new RegExp('href="([^"]*/video/' + id + '/(?:ep-(\\d+)/)?)"', 'g');
  while ((m = vre.exec(html)) !== null) {
    const ep = m[2] || '1';
    if (seen[ep]) continue;
    seen[ep] = true;
    eps.push({ ep: ep, url: fix(m[1]) });
  }

  if (!eps.length) eps.push({ ep: '1', url: SITE + '/video/' + id + '/' });
  eps.sort(function (a, b) { return parseInt(a.ep, 10) - parseInt(b.ep, 10); });
  return eps;
}

function normalizePlayUrl(u) {
  if (!u) return '';
  u = String(u)
    .replace(/\\u0026/g, '&')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .trim();
  if (u.indexOf('//') === 0) u = 'https:' + u;
  if (u.indexOf('/') === 0) u = SITE + u;
  return u;
}

function extractPlay(html, ep) {
  let play = '';
  const m = html.match(/id=["']videoInitialData["'][^>]*>([\s\S]*?)<\/script>/i);
  if (m) {
    try {
      const data = JSON.parse(m[1]);
      const srcs = data && data.epPlaySrcs ? data.epPlaySrcs : {};
      play = srcs[String(ep || '1')] || (data && data.videoSrc) || '';
    } catch (e) {}
  }

  play = normalizePlayUrl(play);

  if (!/^https?:\/\//i.test(play)) {
    const direct = html.match(/https?:\\?\/\\?\/[^"]+?\.m3u8(?:\?[^"'<>\s]*)?/i) ||
                   html.match(/https?:\/\/[^"'<>\s]+?\.m3u8(?:\?[^"'<>\s]*)?/i);
    if (direct) play = normalizePlayUrl(direct[0]);
  }
  return play;
}

// 新版页面不再内嵌播放地址；每次播放重新申请带签名的 URL，不缓存。
function requestPlayback(videoId, ep, referer) {
  const headers = Object.assign({}, HEADERS, {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'Referer': referer
  });
  const r = req(SITE + '/api/videos/' + videoId + '/episodes/' + ep + '/playback', {
    method: 'post', headers: headers, body: '{}', timeout: 10000
  });
  if (!r || Number(r.code) !== 200) throw new Error('playback HTTP ' + (r && r.code));
  const result = typeof r.content === 'string' ? JSON.parse(r.content) : r.content;
  if (!result || (result.status !== 1 && result.code !== 200)) {
    throw new Error(result && result.msg || 'playback rejected');
  }
  const data = result.data;
  if (!data || data.manifest_method !== 'GET' || String(data.id) !== videoId ||
      String(data.ep) !== ep || !data.streams) throw new Error('invalid playback payload');
  const url = normalizePlayUrl(data.streams.main);
  if (!/^https?:\/\//i.test(url)) throw new Error('missing playback stream');
  const playHeaders = { 'User-Agent': UA, 'Referer': SITE + '/' };
  const cdn = data.cdn || {};
  if ((cdn.m3u8Enabled || cdn.otherEnabled) && cdn.authKey && cdn.authValue && cdn.app) {
    playHeaders[cdn.authKey] = String(cdn.authValue);
    playHeaders['x-cdn-app'] = String(cdn.app);
  }
  return { parse: 0, url: url, header: playHeaders };
}

// ---------- 对外接口 ----------

// 标签分类目录和对应的视频列表。
function tagCategory(name, page) {
  const result = JSON.parse(getHtml(SITE + '/api/videos/tag/' + encodeURIComponent(name) + '?page=' + page));
  if (!result || result.status !== 1 || !result.data || !Array.isArray(result.data.items)) {
    throw new Error('invalid tag payload');
  }
  const data = result.data;
  const list = data.items.filter(function (item) { return item && item.id && item.title; }).map(function (item) {
    const episodes = item.episode_count || item.total_episodes;
    return {
      vod_id: String(item.id), vod_name: stripTags(item.title), vod_pic: coverUrl(item.cover),
      vod_remarks: episodes ? (item.is_finished ? '全' : '更新至') + episodes + '集' : ''
    };
  });
  const pagination = data.pagination || {};
  return {
    list: list, page: page, pagecount: Math.max(page, Number(pagination.pages) || page),
    limit: Number(pagination.size) || list.length, total: Number(pagination.total) || 0
  };
}

function tagFolders(page) {
  const result = JSON.parse(getHtml(SITE + '/api/tags'));
  if (!result || result.status !== 1 || !result.data || !Array.isArray(result.data.categories)) throw new Error('invalid tags payload');
  const list = [];
  const seen = Object.create(null);
  result.data.categories.forEach(function (category) {
    if (!category || !Array.isArray(category.tags)) return;
    category.tags.forEach(function (tag) {
      const name = tag && typeof tag.name === 'string' ? tag.name.trim() : '';
      if (!name || seen[name]) return;
      seen[name] = true;
      list.push({ vod_id: 'tag:' + name, vod_name: name, vod_pic: '', vod_tag: 'folder', vod_remarks: '标签' });
    });
  });
  // 影视仓按首项是否文件夹选择布局；操作卡片让目录及下级页面保留海报网格。
  if (list.length) list.unshift({ vod_id: 'tags:help', vod_name: SITE, vod_pic: '', vod_remarks: '标签分类', action: 'tags:help' });
  const limit = 30;
  return { list: list.slice((page - 1) * limit, page * limit), page: page, pagecount: Math.max(1, Math.ceil(list.length / limit)), limit: limit, total: list.length };
}

function topicFolders(page) {
  const list = [];
  const seen = Object.create(null);
  let pages = 1;
  // 先取全站点的分页目录，再按客户端卡片数量分页，网址卡片只占首项。
  for (let current = 1; current <= pages; current++) {
    const result = JSON.parse(getHtml(SITE + '/api/topics?size=30&page=' + current));
    if (!result || result.status !== 1 || !result.data || !Array.isArray(result.data.items)) {
      throw new Error('invalid topics payload');
    }
    const data = result.data;
    if (current === 1) pages = Math.max(1, parseInt(data.pagination && data.pagination.pages, 10) || 1);
    data.items.forEach(function (topic) {
      const slug = topic && typeof topic.slug === 'string' ? topic.slug.trim() : '';
      const title = topic && typeof topic.title === 'string' ? stripTags(topic.title) : '';
      if (!slug || !title || seen[slug]) return;
      seen[slug] = true;
      const count = Number(topic.video_count);
      list.push({
        vod_id: 'topic:' + slug, vod_name: title, vod_pic: coverUrl(topic.cover), vod_tag: 'folder',
        vod_remarks: Number.isFinite(count) && count >= 0 ? count + '部剧集' : '专题'
      });
    });
  }
  if (list.length) list.unshift({ vod_id: 'topics:help', vod_name: SITE, vod_pic: '', vod_remarks: '专题', action: 'topics:help' });
  const limit = 30;
  return { list: list.slice((page - 1) * limit, page * limit), page: page, pagecount: Math.max(1, Math.ceil(list.length / limit)), limit: limit, total: list.length };
}

function topicCategory(slug, page) {
  const result = JSON.parse(getHtml(SITE + '/api/topics/' + encodeURIComponent(slug) + '?page=' + page));
  const data = result && result.data && result.data.videos;
  if (!result || result.status !== 1 || !data || !Array.isArray(data.items)) {
    throw new Error('invalid topic videos payload');
  }
  const list = data.items.filter(function (item) { return item && item.id && item.title; }).map(function (item) {
    const episodes = Number(item.episode_count || item.total_episodes) || 0;
    const total = Number(item.total_episodes) || 0;
    const finished = item.is_finished || (total > 0 && episodes >= total);
    const remarks = [];
    if (episodes > 0) remarks.push((finished ? '全' : '更新至') + episodes + '集');
    const score = Number(item.score);
    if (Number.isFinite(score) && score > 0 && score <= 10) remarks.push(score.toFixed(1) + '分');
    return {
      vod_id: String(item.id), vod_name: stripTags(item.title), vod_pic: coverUrl(item.cover),
      vod_remarks: remarks.join(' · ')
    };
  });
  const pagination = data.pagination || {};
  return {
    list: list, page: page, pagecount: Math.max(page, Number(pagination.pages) || page),
    limit: Number(pagination.size) || list.length, total: Number(pagination.total) || 0
  };
}

export default {
  init(ext) { pageRequest.init(ext); },

  action(id) {
    return JSON.stringify(id === 'tags:help' || id === 'topics:help' ? { toast: SITE } : {});
  },

  home(filter) {
    const filters = {};
    for (const [tid, { key, name, options }] of Object.entries(CHANNEL_FILTERS)) {
      filters[tid] = [{ key, name, init: options[0].v, value: options.map(({ n, v }) => ({ n, v })) }];
    }
    return JSON.stringify({ class: CLASSES, filters: filters });
  },

  homeVod() {
    try {
      const html = getHtml(SITE + '/recommend');
      return JSON.stringify({ list: parseGridCards(html, true) });
    } catch (e) {
      return JSON.stringify({ list: [] });
    }
  },

  category(tid, pg, filter, extend) {
    const page = Math.max(1, parseInt(pg || '1', 10) || 1);
    try {
      const route = String(tid || '').replace(/^\/+|\/+$/g, '');
      if (route === 'ai-huanlian' || route === 'ai-mogai') return JSON.stringify({ list: [], page: page, pagecount: page });
      if (tid === 'tags') return JSON.stringify(tagFolders(page));
      if (tid === 'topics') return JSON.stringify(topicFolders(page));
      if (String(tid).indexOf('topic:') === 0) {
        const slug = String(tid).slice(6).trim();
        if (!slug) return JSON.stringify({ list: [], page: page, pagecount: page });
        return JSON.stringify(topicCategory(slug, page));
      }
      if (String(tid).indexOf('tag:') === 0) {
        const name = String(tid).slice(4).trim();
        if (!name) return JSON.stringify({ list: [], page: page, pagecount: page });
        return JSON.stringify(tagCategory(name, page));
      }
      if (Object.prototype.hasOwnProperty.call(CHANNEL_FILTERS, route)) {
        return JSON.stringify(filteredChannel(route, page, extend, CHANNEL_FILTERS[route]));
      }
      let url;
      if (tid === 'home') {
        url = SITE + '/';
      } else {
        url = SITE + '/' + route + '/' + (page > 1 ? page + '/' : '');
      }
      const html = getHtml(url);
      const isRank = String(tid).indexOf('rank') !== -1;
      const list = isRank ? parseRanks(html) : parseGridCards(html, false);
      // 排行榜是单页固定列表：站点 /ranks/hot/N/ 在 N>1 时并不分页，只会返回兜底重复内容，
      // 若宣称“有下一页”会让 app 持续请求并追加重复条目（实测第2页==第3页，永不返回空）。
      // 故只有“非排行榜且有数据”才宣称有下一页；普通分类页在下一页返回空时仍会自然终止。
      const hasNext = !isRank && list.length > 0;
      const n = list.length || 20;
      return JSON.stringify({
        list: list,
        page: page,
        pagecount: hasNext ? page + 1 : page,
        limit: n,
        total: hasNext ? (page + 1) * n : page * n
      });
    } catch (e) {
      return JSON.stringify({ list: [], page: page, pagecount: page });
    }
  },

  detail(id) {
    id = String(id || '').trim();
    if (!id) return JSON.stringify({ list: [] });
    try {
      const url = SITE + '/video/' + id + '/';
      const html = getHtml(url, SITE + '/');
      const eps = parseEpisodes(html, id);
      const playList = [];
      for (let i = 0; i < eps.length; i++) {
        const ep = eps[i];
        const name = '第' + ep.ep + '集';
        // Pass exact episode page URL + episode number to play().
        playList.push(name + '$' + ep.url + '|||' + ep.ep);
      }

      const vod = {
        vod_id: id,
        vod_name: parseTitle(html, id),
        vod_pic: parsePic(html),
        vod_play_from: '黄果',
        vod_play_url: playList.join('#')
      };
      return JSON.stringify({ list: [vod] });
    } catch (e) {
      return JSON.stringify({ list: [] });
    }
  },

  search(wd, quick, pg) {
    const key = String(wd || '').trim();
    const page = Math.max(1, parseInt(pg || '1', 10) || 1);
    if (!key) return JSON.stringify({ list: [], page: page, pagecount: page });
    try {
      let url = SITE + '/search/video/' + encodeURIComponent(key) + '/';
      if (page > 1) url += page + '/';
      const html = getHtml(url, SITE + '/');
      const list = parseGridCards(html, false);
      return JSON.stringify({
        list: list,
        page: page,
        pagecount: list.length ? page + 1 : page,
        limit: list.length || 20,
        total: list.length ? (page + 1) * (list.length || 20) : page * 20
      });
    } catch (e) {
      return JSON.stringify({ list: [], page: page, pagecount: page });
    }
  },

  play(flag, id, vipFlags) {
    try {
      const raw = String(id || '');
      const parts = raw.split('|||');
      const pageUrl = fix(parts[0]);
      const pathEp = pageUrl.match(/\/ep-(\d+)(?:\/|[?#]|$)/);
      const ep = String(parseInt(parts.length > 1 ? parts[1] : (pathEp ? pathEp[1] : '1'), 10) || 1);
      if (!pageUrl) return JSON.stringify({ parse: 0, url: '' });

      const video = pageUrl.match(/\/(?:video|detail)\/(\d+)(?:\/|[?#]|$)/);
      if (video) {
        try {
          return JSON.stringify(requestPlayback(video[1], ep, pageUrl));
        } catch (e) { log('playback API failed: ' + e); }
      }

      // 兼容仍内嵌地址的旧页面。
      const html = getHtml(pageUrl, SITE + '/');
      const play = extractPlay(html, ep);
      if (!play) return JSON.stringify({ parse: 0, url: '' });

      return JSON.stringify({
        parse: 0,
        url: play,
        header: {
          'User-Agent': UA,
          'Referer': SITE + '/'
        }
      });
    } catch (e) {
      log('play failed: ' + e);
      return JSON.stringify({ parse: 0, url: '' });
    }
  },

  proxy(params) {
    try {
      const url = String(params && params.url || '');
      if (!/^https?:\/\//i.test(url)) { log('proxy: invalid url'); return [200, 'image/png', EMPTY_IMAGE, {}, 1]; }
      const r = req(url, { method: 'get', headers: HEADERS, buffer: 2, timeout: TIMEOUT_MS });
      if (!r || Number(r.code) !== 200 || !r.content) {
        log('proxy: fetch fail for ' + url + ' code=' + (r && r.code));
        return [200, 'image/png', EMPTY_IMAGE, {}, 1];
      }
      // 统一归一化响应体 -> 密文 hex -> 解密（自动适配 buffer 返回形态）
      const image = decryptHex(toCipherHex(r.content));
      if (!image) {
        log('proxy: decrypt fail for ' + url);
        return [200, 'image/png', EMPTY_IMAGE, {}, 1];
      }
      return [200, imageType(image), image, { 'Cache-Control': 'public, max-age=3600' }, 1];
    } catch (e) {
      log('proxy: error ' + e);
      return [200, 'image/png', EMPTY_IMAGE, {}, 1];
    }
  }
};
