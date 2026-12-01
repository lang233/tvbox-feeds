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

function cards(html) {
  const list = new Map();
  for (const link of anchors(html)) {
    const id = itemPath(link.href);
    if (!id) continue;
    const title = heading(link.body, 3);
    const img = attrs((link.body.match(/<img\b[^>]*>/i) || [])[0] || '');
    if (title && img.src) {
      const badge = (link.body.match(/<span\b[^>]*>\s*(\d+(?::\d+){1,2}|\d+\s*集)\s*<\/span>/i) || [])[1];
      const pic = cover(img.src);
      const previous = list.get(id);
      if (!previous) list.set(id, { vod_id: id, vod_name: title, vod_pic: pic, vod_remarks: text(badge) });
      else if (!previous.vod_pic && pic) previous.vod_pic = pic;
    }
  }
  return Array.from(list.values());
}

function recommendationModule(module, tag) {
  if (tag === 'aside' && heading(module, 2) === '大家正在看') {
    return anchors(module).flatMap(link => {
      const id = itemPath(link.href);
      const name = text((link.body.match(/<span\b[^>]*\bclass="[^"]*\btruncate\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i) || [])[1]);
      return id && name ? [{ vod_id: id, vod_name: name, vod_pic: '', vod_remarks: '' }] : [];
    });
  }
  if (tag === 'section' && /<h2\b[^>]*\bclass="[^"]*\bart-title\b/i.test(module)) {
    const links = anchors(module).map(link => itemPath(link.href)).filter(Boolean);
    const id = links.find(link => link.startsWith('/s/')) || links[0];
    const name = heading(module, 2);
    const img = attrs((module.match(/<img\b[^>]*>/i) || [])[0] || '');
    return id && name ? [{ vod_id: id, vod_name: name, vod_pic: cover(img.src), vod_remarks: '' }] : [];
  }
  return cards(module);
}

function recommendations(html) {
  const modules = Array.from(html.matchAll(/<(section|aside)\b[^>]*>([\s\S]*?)<\/\1>/gi),
    ([, tag, module]) => recommendationModule(module, tag.toLowerCase())).filter(module => module.length);
  const artwork = new Map();
  for (const item of modules.flat()) {
    if (item.vod_pic && !artwork.has(item.vod_id)) artwork.set(item.vod_id, item);
  }
  const list = [];
  const seen = new Set();
  // 客户端首页先展示列表前几项，每轮从各模块取一张未展示的卡片。
  while (modules.some(module => module.length)) {
    for (const module of modules) {
      let item = module.shift();
      while (item && seen.has(item.vod_id)) item = module.shift();
      if (!item) continue;
      const art = artwork.get(item.vod_id);
      list.push({ ...item, vod_pic: item.vod_pic || art?.vod_pic || '', vod_remarks: item.vod_remarks || art?.vod_remarks || '' });
      seen.add(item.vod_id);
    }
  }
  return list;
}

function subcategories(path, html) {
  if (!html) return [];
  const group = (main(html).match(/<span\b[^>]*>\s*片商\s*\/\s*子標籤\s*<\/span>([\s\S]*?)<\/div>/i) || [])[1] || '';
  const options = new Map();
  for (const link of anchors(group)) {
    const name = text(link.body);
    if (tagPath(link.href) && link.href !== path && name) options.set(link.href, name);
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
  const sections = html.match(/<section\b[^>]*>[\s\S]*?<\/section>/gi) || [];
  const section = sections.find(block => heading(block, 2) === '選集') || '';
  const list = new Map();
  for (const link of anchors(section)) {
    const id = itemPath(link.href);
    if (id && id.startsWith('/v/') && !list.has(id)) {
      const label = text(link.body.replace(/<small\b[^>]*>[\s\S]*?<\/small>/gi, ''));
      if (label) list.set(id, label);
    }
  }
  return Array.from(list, ([id, name]) => name.replace(/[#$]/g, ' ') + '$' + id);
}

export default {
  init(ext) {
    pageRequest.init(ext);
    children.clear();
    library = '';
  },

  home() {
    return JSON.stringify(navigation());
  },

  homeVod() {
    return JSON.stringify({ list: recommendations(main(get('/home'))) });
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
    if (!path.startsWith('/v/')) return JSON.stringify({ parse: 0, url: '' });
    return JSON.stringify({ parse: 1, url: SITE + path, header: { 'User-Agent': UA, Referer: SITE + path } });
  }
};
