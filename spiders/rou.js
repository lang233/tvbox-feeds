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


const SITE = 'https://rou.video';
const UA = 'Mozilla/5.0 (Linux; Android 15; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const SORT = [
  { n: '最新发布', v: 'createdAt' },
  { n: '观看最多', v: 'viewCount' },
  { n: '喜欢最多', v: 'likeCount' }
];
const pageRequest = createPageRequest();
const children = new Map();
let library = '';

function decode(value) {
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  return String(value || '').replace(/&(amp|quot|apos|lt|gt|nbsp|#x[\da-f]+|#\d+);/gi, (entity, name) => {
    name = name.toLowerCase();
    if (name[0] !== '#') return named[name];
    const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

function text(html) {
  return decode(String(html || '').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ').trim();
}

function attrs(tag) {
  const result = Object.create(null);
  const pattern = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = pattern.exec(tag))) result[match[1].toLowerCase()] = decode(match[2] ?? match[3]);
  return result;
}

function get(path, referer = SITE + '/') {
  try {
    const response = pageRequest.get(SITE + path, {
      method: 'get', timeout: 15000, headers: { 'User-Agent': UA, Referer: referer }
    });
    if (response && response.code >= 200 && response.code < 300 && typeof response.content === 'string') {
      return response.content;
    }
  } catch (error) {}
  return '';
}

function main(html) {
  return (html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i) || [])[1] || '';
}

function heading(html, level) {
  const pattern = new RegExp('<h' + level + '\\b[^>]*>([\\s\\S]*?)<\\/h' + level + '>', 'i');
  return text((html.match(pattern) || [])[1]);
}

function anchors(html) {
  return Array.from(html.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi), ([, tag, body]) => ({ ...attrs(tag), body }));
}

function itemPath(path) {
  return /^\/[vs]\/[a-z0-9_-]+$/i.test(String(path || '')) ? String(path) : '';
}

function tagPath(path) {
  return /^\/t\/[^/?#\s]+$/.test(path || '');
}

function cover(value) {
  if (/^https?:\/\/[^\s]+$/i.test(value || '')) return value;
  if (/^\/\/[^\s]+$/.test(value || '')) return 'https:' + value;
  return /^\/[^/\s][^\s]*$/.test(value || '') ? SITE + value : '';
}

function cardBadge(html) {
  for (const match of html.matchAll(/<span\b[^>]*>([^<]+)<\/span>/gi)) {
    const label = text(match[1]);
    if (/^(?:\d+(?::\d{1,2}){1,2}|\d+\s*集)$/.test(label)) return label;
    const duration = /^(?:(\d+)小[時时])?(?:(\d+)分)?(?:(\d+)秒)?$/.exec(label);
    if (duration && label) {
      const [, hours, minutes = '0', seconds = '0'] = duration;
      const time = minutes.padStart(2, '0') + ':' + seconds.padStart(2, '0');
      return hours ? hours + ':' + time : time;
    }
  }
  return '';
}

function cards(html) {
  const list = new Map();
  for (const link of anchors(html)) {
    const id = itemPath(link.href);
    if (!id) continue;
    const title = heading(link.body, 3);
    const img = attrs((link.body.match(/<img\b[^>]*>/i) || [])[0] || '');
    if (title && img.src) {
      const badge = cardBadge(link.body);
      const pic = cover(img.src);
      const previous = list.get(id);
      if (!previous) list.set(id, { vod_id: id, vod_name: title, vod_pic: pic, vod_remarks: badge });
      else {
        if (!previous.vod_pic && pic) previous.vod_pic = pic;
        if (!previous.vod_remarks && badge) previous.vod_remarks = badge;
      }
    }
  }
  return Array.from(list.values());
}

function sectionByTitle(html, title) {
  const sections = html.match(/<section\b[^>]*>[\s\S]*?<\/section>/gi) || [];
  return sections.find(section => heading(section, 2) === title) || '';
}

function subcategories(path, html) {
  if (!html) return [];
  const group = (main(html).match(/<span\b[^>]*>\s*片商\s*\/\s*子標籤\s*<\/span>([\s\S]*?)<\/div>/i) || [])[1] || '';
  const options = new Map();
  for (const link of anchors(group)) {
    if (!tagPath(link.href) || link.href === path) continue;
    const countSpan = /<span\b[^>]*>([^<]*)<\/span>\s*$/i.exec(link.body);
    const count = countSpan ? text(countSpan[1]) : '';
    const hasCount = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(count);
    const name = text(hasCount ? link.body.slice(0, countSpan.index) : link.body);
    if (name) options.set(link.href, hasCount ? name + '(' + count.replace(/,/g, '') + ')' : name);
  }
  const values = Array.from(options, ([v, n]) => ({ n, v }));
  children.set(path, values);
  return values;
}

function navigation() {
  library = get('/v');
  const filterBar = (main(library).match(/<div\b[^>]*aria-label="篩選"[^>]*>([\s\S]*?)(?:<label\b|<\/div>)/i) || [])[1] || '';
  const categories = anchors(filterBar).filter(link => link.href === '/v' || tagPath(link.href));
  const filters = {};
  const classes = categories.map(link => {
    const path = link.href;
    let options = [];
    if (path !== '/v') options = children.get(path) || subcategories(path, mainPage(path));
    filters[path] = [{ key: 'order', name: '排序', init: SORT[0].v, value: SORT }];
    if (options.length) {
      filters[path].unshift({ key: 'sub', name: '子分类', init: '', value: [{ n: '全部', v: '' }, ...options] });
    }
    return { type_id: path, type_name: text(link.body) };
  });
  return { class: classes, filters };
}

function mainPage(path) {
  return path === '/v' && library ? library : get(path);
}

function selection(extend) {
  if (typeof extend === 'string') {
    try { extend = JSON.parse(extend); } catch (error) { return {}; }
  }
  return extend && typeof extend === 'object' ? extend : {};
}

function pageNumber(value) {
  const number = parseInt(value, 10);
  return number > 0 ? number : 1;
}

function listing(html, page, path) {
  const body = main(html);
  const list = cards(body);
  const pager = (body.match(/<nav\b[^>]*aria-label="結果分頁"[^>]*>([\s\S]*?)<\/nav>/i) || [])[1] || '';
  let pagecount = page;
  for (const link of anchors(pager)) {
    const next = (link.href || '').match(/[?&]page=(\d+)(?:&|$)/);
    if (next && link.href.split('?')[0] === path) pagecount = Math.max(pagecount, Number(next[1]));
  }
  return { list, page, pagecount: list.length ? pagecount : page, limit: list.length };
}

function meta(html, name) {
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = attrs(match[0]);
    if (tag.property === name || tag.name === name) return tag.content || '';
  }
  return '';
}

function episodes(html) {
  const list = new Map();
  for (const link of anchors(sectionByTitle(html, '選集'))) {
    const id = itemPath(link.href);
    if (id && id.startsWith('/v/') && !list.has(id)) {
      const label = text(link.body.replace(/<small\b[^>]*>[\s\S]*?<\/small>/gi, ''));
      if (label) list.set(id, label);
    }
  }
  return Array.from(list, ([id, name]) => name.replace(/[#$]/g, ' ') + '$' + id);
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_CHARS = Uint8Array.from(BASE64, char => char.charCodeAt(0));
const BASE64_VALUES = new Uint8Array(128);
for (let i = 0; i < BASE64_CHARS.length; i++) BASE64_VALUES[BASE64_CHARS[i]] = i;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const MAX_MEDIA_BYTES = 16 * 1024 * 1024;
const PLAYLIST_TYPE = 'application/vnd.apple.mpegurl';
const MAX_PLAYLISTS = 8;
const MAX_RETRY_BODY = 8 * 1024 * 1024;
const mediaPlaylists = new Map();
let playlistSequence = 0;
let lastSegment;

function mediaBytes(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return Uint8Array.from(value);
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_MEDIA_BYTES / 3) * 4 ||
      value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error('invalid binary response');
  }
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(value);
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const bytes = new Uint8Array(value.length / 4 * 3 - padding);
  const end = value.length - (padding ? 4 : 0);
  for (let i = 0, j = 0; i < end; i += 4, j += 3) {
    const a = BASE64_VALUES[value.charCodeAt(i)];
    const b = BASE64_VALUES[value.charCodeAt(i + 1)];
    const c = BASE64_VALUES[value.charCodeAt(i + 2)];
    const d = BASE64_VALUES[value.charCodeAt(i + 3)];
    bytes[j] = (a << 2) | (b >> 4);
    bytes[j + 1] = (b << 4) | (c >> 2);
    bytes[j + 2] = (c << 6) | d;
  }
  if (padding) {
    const j = end / 4 * 3;
    const a = BASE64_VALUES[value.charCodeAt(end)];
    const b = BASE64_VALUES[value.charCodeAt(end + 1)];
    bytes[j] = (a << 2) | (b >> 4);
    if (padding === 1) bytes[j + 1] = (b << 4) | (BASE64_VALUES[value.charCodeAt(end + 2)] >> 2);
  }
  return bytes;
}

function mediaBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  // Build ASCII in a reusable buffer to avoid allocating strings for every three bytes.
  const chunk = new Uint8Array(8192);
  const parts = [];
  let i = 0;
  while (i < bytes.length) {
    let j = 0;
    for (; j < chunk.length && i < bytes.length; i += 3, j += 4) {
      const a = bytes[i], b = i + 1 < bytes.length ? bytes[i + 1] : 0;
      const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
      chunk[j] = BASE64_CHARS[a >> 2];
      chunk[j + 1] = BASE64_CHARS[((a & 3) << 4) | (b >> 4)];
      chunk[j + 2] = BASE64_CHARS[((b & 15) << 2) | (c >> 6)];
      chunk[j + 3] = BASE64_CHARS[c & 63];
    }
    if (i > bytes.length) chunk[j - 1] = 61; // '='
    if (i > bytes.length + 1) chunk[j - 2] = 61;
    parts.push(String.fromCharCode.apply(null, chunk.subarray(0, j)));
  }
  return parts.join('');
}

// QuickJS in 影视仓 does not expose DecompressionStream. PNG payloads use zlib.
function inflateMedia(data) {
  const header = (data[0] << 8) | data[1];
  if (data.length < 6 || (data[0] & 15) !== 8 || (data[0] >> 4) > 7 ||
      header % 31 || (data[1] & 32)) throw new Error('invalid zlib header');
  let bit = 16;
  const end = (data.length - 4) * 8;
  let output = new Uint8Array(4096);
  let size = 0;
  function read(count) {
    if (bit + count > end) throw new Error('truncated deflate block');
    let value = 0;
    for (let i = 0; i < count; i++, bit++) value |= ((data[bit >> 3] >> (bit & 7)) & 1) << i;
    return value;
  }
  function tree(lengths) {
    const counts = Array(16).fill(0);
    const tables = Array.from({ length: 16 }, () => []);
    for (const length of lengths) if (length) counts[length]++;
    let code = 0;
    for (let length = 1; length <= 15; length++) {
      code = (code + counts[length - 1]) << 1;
      if (code + counts[length] > (1 << length)) throw new Error('invalid Huffman tree');
      let next = code;
      lengths.forEach((size, symbol) => { if (size === length) tables[length][next++] = symbol; });
    }
    return tables;
  }
  function symbol(tables) {
    let code = 0;
    for (let length = 1; length <= 15; length++) {
      code = code * 2 + read(1);
      const value = tables[length][code];
      if (value !== undefined) return value;
    }
    throw new Error('invalid Huffman code');
  }
  function dynamicTrees() {
    const literals = read(5) + 257;
    const distances = read(5) + 1;
    const codes = read(4) + 4;
    const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
    const lengths = Array(19).fill(0);
    for (let i = 0; i < codes; i++) lengths[order[i]] = read(3);
    const encoding = tree(lengths);
    const combined = [];
    while (combined.length < literals + distances) {
      const code = symbol(encoding);
      if (code < 16) {
        combined.push(code);
        continue;
      }
      if (code === 16 && !combined.length) throw new Error('invalid Huffman repeat');
      const value = code === 16 ? combined[combined.length - 1] : 0;
      const count = code === 16 ? read(2) + 3 : code === 17 ? read(3) + 3 : read(7) + 11;
      if (combined.length + count > literals + distances) throw new Error('invalid Huffman length');
      for (let i = 0; i < count; i++) combined.push(value);
    }
    return [tree(combined.slice(0, literals)), tree(combined.slice(literals))];
  }

  const lengthBase = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59,
    67, 83, 99, 115, 131, 163, 195, 227, 258
  ];
  const distanceBase = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385,
    513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577
  ];
  const append = byte => {
    if (size === MAX_MEDIA_BYTES) throw new Error('deflate result too large');
    if (size === output.length) {
      const grown = new Uint8Array(output.length * 2);
      grown.set(output);
      output = grown;
    }
    output[size++] = byte;
  };
  let final;
  do {
    final = read(1);
    const type = read(2);
    if (type === 0) {
      bit = Math.ceil(bit / 8) * 8;
      const length = read(16);
      if ((length ^ read(16)) !== 65535) throw new Error('invalid deflate block length');
      for (let i = 0; i < length; i++) append(read(8));
      continue;
    }
    if (type === 3) throw new Error('invalid deflate block type');
    const [literals, distances] = type === 1 ? [
      tree(Array.from({ length: 288 }, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      tree(Array(32).fill(5))
    ] : dynamicTrees();
    for (;;) {
      const code = symbol(literals);
      if (code < 256) append(code);
      else if (code === 256) break;
      else {
        const index = code - 257;
        if (index >= lengthBase.length) throw new Error('invalid match length');
        const length = lengthBase[index] + read(index < 8 || index === 28 ? 0 : (index >> 2) - 1);
        const back = symbol(distances);
        if (back >= distanceBase.length) throw new Error('invalid match distance');
        const distance = distanceBase[back] + read(back < 4 ? 0 : (back >> 1) - 1);
        if (distance > size) throw new Error('match outside deflate window');
        for (let i = 0; i < length; i++) append(output[size - distance]);
      }
    }
  } while (!final);

  let a = 1, b = 0;
  for (let i = 0; i < size; i++) {
    a = (a + output[i]) % 65521;
    b = (b + a) % 65521;
  }
  const check = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(data.length - 4);
  if (b * 65536 + a !== check) throw new Error('invalid zlib checksum');
  return output.subarray(0, size);
}

function unwrapMedia(bytes) {
  if (bytes.length > MAX_MEDIA_BYTES || !PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) {
    throw new Error('invalid media PNG');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > bytes.length) break;
    if (view.getUint32(offset + 4) === 0x726f5564 && length > 1) { // roUd
      const flags = bytes[start];
      if (flags > 1) throw new Error('unsupported media flags');
      const payload = bytes.subarray(start + 1, end);
      return flags ? inflateMedia(payload) : payload;
    }
    offset = end + 4;
  }
  throw new Error('missing media chunk');
}

function mediaId(value) {
  return typeof value === 'string' && /^[a-z0-9_-]{1,100}$/i.test(value) ? value : '';
}

function segmentUrl(url, id) {
  if (typeof url !== 'string' || url.length > 2048) return false;
  const match = /^https:\/\/(?:v[1-4]\.)?[a-z]{4}\d{2}\.xyz\/hls\/([a-z0-9_-]+)\/[a-z0-9_-]+\/[a-z0-9_.-]+\.png\?[^#\s]+$/i.exec(url);
  return match && match[1] === id;
}

function mediaProxyUrl(id, playlist, index) {
  const base = getProxy(true);
  if (!base) throw new Error('local media proxy unavailable');
  // 影视仓 TV 2026 在指定 siteKey 时不会调用当前 QuickJS 爬虫。
  return base + (base.includes('?') ? '&' : '?') + 'id=' + id +
    (index === undefined ? '&file=index.m3u8' : '&file=segment.ts&playlist=' + playlist + '&segment=' + index);
}

function rewritePlaylist(bytes, id) {
  if (bytes.length > 1024 * 1024) throw new Error('playlist too large');
  let playlist = '';
  for (const byte of bytes) playlist += String.fromCharCode(byte);
  if (!playlist.startsWith('#EXTM3U\n') && !playlist.startsWith('#EXTM3U\r\n')) throw new Error('invalid playlist');
  const key = String(++playlistSequence);
  const segments = [];
  const rewritten = playlist.split(/\r?\n/).map(line => {
    const value = line.trim();
    if (!value) return '';
    if (value.startsWith('#')) {
      if (/URI\s*=|^#EXT-X-(?:KEY|STREAM-INF):/i.test(value)) throw new Error('unsupported playlist');
      return value;
    }
    if (!segmentUrl(value, id)) throw new Error('unexpected media origin');
    const index = segments.length;
    segments.push(value);
    return mediaProxyUrl(id, key, index);
  }).join('\n');
  if (!segments.length) throw new Error('empty playlist');
  // Keep the signed URLs in memory, and only let the player request an index in this manifest.
  mediaPlaylists.set(key, { id, segments });
  if (mediaPlaylists.size > MAX_PLAYLISTS) mediaPlaylists.delete(mediaPlaylists.keys().next().value);
  return rewritten;
}

function proxyMedia(params) {
  const id = mediaId(params && params.id);
  if (!id) return [400, 'text/plain', 'Invalid media request'];
  let segment;
  let retryKey;
  if (params.segment !== undefined || params.playlist !== undefined) {
    const playlistKey = String(params.playlist);
    const playlist = mediaPlaylists.get(playlistKey);
    const index = String(params.segment);
    if (!playlist || playlist.id !== id || !/^\d{1,6}$/.test(index)) {
      return [400, 'text/plain', 'Invalid media request'];
    }
    segment = playlist.segments[Number(index)];
    if (!segment) return [400, 'text/plain', 'Invalid media request'];
    retryKey = playlistKey + ':' + Number(index);
    if (lastSegment && lastSegment.key === retryKey) {
      return [200, 'video/mp2t', lastSegment.body, { 'Cache-Control': 'no-store' }, 1];
    }
  }
  const url = segment || SITE + '/api/hls/' + id;
  let response;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = req(url, {
        method: 'get', headers: { 'User-Agent': UA, Referer: SITE + '/', Origin: SITE },
        buffer: 2, timeout: 10000
      });
    } catch (error) {
      response = undefined;
    }
    const status = Number(response && response.code);
    if (status >= 200 && status < 500 && status !== 408) break;
  }
  // 影视仓 3.3.9 的本地 HTTP 服务无法返回 502。
  if (!response || Number(response.code) !== 200) return [500, 'text/plain', 'Media upstream unavailable'];
  try {
    const payload = unwrapMedia(mediaBytes(response.content));
    if (segment) {
      if (payload[0] !== 0x47 || payload[188] !== 0x47) throw new Error('invalid MPEG-TS');
      const body = mediaBase64(payload);
      // A player can time out while QuickJS finishes a segment and then request it again.
      lastSegment = body.length <= MAX_RETRY_BODY ? { key: retryKey, body } : undefined;
      return [200, 'video/mp2t', body, { 'Cache-Control': 'no-store' }, 1];
    }
    const playlist = rewritePlaylist(payload, id);
    return [200, PLAYLIST_TYPE, playlist, { 'Cache-Control': 'no-store' }];
  } catch (error) {
    return [500, 'text/plain', 'Invalid media response'];
  }
}

export default {
  init(ext) {
    pageRequest.init(ext);
    children.clear();
    mediaPlaylists.clear();
    lastSegment = undefined;
    library = '';
  },

  home() {
    return JSON.stringify(navigation());
  },

  homeVod() {
    const section = sectionByTitle(main(get('/home')), '國產AV');
    return JSON.stringify({ list: cards(section).slice(0, 10) });
  },

  category(tid, pg, filter, extend) {
    const page = pageNumber(pg);
    if (tid !== '/v' && !tagPath(tid)) return JSON.stringify(listing('', page, ''));
    const selected = selection(extend);
    const order = SORT.find(option => option.v === selected.order) || SORT[0];
    let path = tid;
    if (tid !== '/v' && selected.sub) {
      const options = children.get(tid) || subcategories(tid, mainPage(tid));
      if (options.some(option => option.v === selected.sub)) path = selected.sub;
    }
    const html = get(path + '?order=' + order.v + '&page=' + page);
    return JSON.stringify(listing(html, page, path));
  },

  search(wd, quick, pg) {
    const page = pageNumber(pg);
    const query = String(wd || '').trim();
    const html = query ? get('/search?q=' + encodeURIComponent(query) + '&page=' + page) : '';
    return JSON.stringify(listing(html, page, '/search'));
  },

  detail(ids) {
    const id = itemPath(Array.isArray(ids) ? ids[0] : ids);
    const html = id ? get(id) : '';
    const title = heading(main(html), 1) || meta(html, 'og:title');
    if (!title) return JSON.stringify({ list: [] });
    const playlist = id.startsWith('/s/') ? episodes(main(html)) : ['播放$' + id];
    return JSON.stringify({ list: [{
      vod_id: id, vod_name: title, vod_pic: cover(meta(html, 'og:image')),
      vod_content: meta(html, 'og:description') || meta(html, 'description'),
      vod_play_from: playlist.length ? '肉视频' : '', vod_play_url: playlist.join('#')
    }] });
  },

  play(flag, id) {
    const path = itemPath(id);
    const video = path.startsWith('/v/') && mediaId(path.slice(3));
    if (!video) return JSON.stringify({ parse: 0, url: '' });
    try {
      return JSON.stringify({ parse: 0, url: mediaProxyUrl(video), format: PLAYLIST_TYPE });
    } catch (error) {
      return JSON.stringify({ parse: 1, url: SITE + path, header: { 'User-Agent': UA, Referer: SITE + path } });
    }
  },

  proxy: proxyMedia
};
