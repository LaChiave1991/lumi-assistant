'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { readJson, writeJson, objectState } = require('./json-state-store.cjs');
const { getWbiMixinKey, signWbiParams, parseBiliDurationText } = require('./web-monitor.cjs');

const BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const authSchema = value => {
  const obj = objectState(value);
  if (obj.cookies !== undefined && (typeof obj.cookies !== 'object' || obj.cookies === null || Array.isArray(obj.cookies))) {
    throw new Error('Invalid bilibili auth cookies');
  }
  return obj;
};

function stripHtmlTags(raw) {
  return String(raw || '')
    .replace(/<em[^>]*>/gi, '')
    .replace(/<\/em>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function normalizeCoverUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text.startsWith('//')) return 'https:' + text;
  if (/^http:\/\//i.test(text)) return 'https://' + text.slice(7);
  return /^https:\/\//i.test(text) ? text : '';
}

function parseSetCookieHeaders(res) {
  const jar = {};
  const list = [];
  if (res?.headers && typeof res.headers.getSetCookie === 'function') {
    list.push(...res.headers.getSetCookie());
  } else if (res?.headers && typeof res.headers.get === 'function') {
    const raw = res.headers.get('set-cookie');
    if (raw) {
      // Split cookies carefully without breaking Expires=Wed, 01 Jan ...
      list.push(...raw.split(/,(?=\s*[A-Za-z0-9_.-]+=)/));
    }
  }
  for (const line of list) {
    const pair = String(line || '').split(';')[0].trim();
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const k = pair.slice(0, eq).trim();
    const v = pair.slice(eq + 1).trim();
    if (k && v) jar[k] = v;
  }
  return jar;
}

function formatCookieHeader(cookies = {}) {
  return Object.entries(cookies)
    .filter(([k, v]) => k && v !== undefined && v !== null && String(v).trim() !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function buildNetscapeCookieText(cookies = {}) {
  const lines = ['# Netscape HTTP Cookie File'];
  const exp = Math.floor(Date.now() / 1000) + 180 * 86400;
  for (const [k, v] of Object.entries(cookies || {})) {
    if (!k || !v) continue;
    lines.push(`.bilibili.com\tTRUE\t/\tFALSE\t${exp}\t${k}\t${v}`);
  }
  return lines.join('\n') + '\n';
}

function normalizeSearchItems(rawList) {
  const items = [];
  const seen = new Set();
  for (const row of Array.isArray(rawList) ? rawList : []) {
    const bvid = String(row?.bvid || '').trim();
    if (!bvid || seen.has(bvid)) continue;
    seen.add(bvid);
    const title = stripHtmlTags(row?.title || bvid);
    const author = stripHtmlTags(row?.author || '');
    const durationText = String(row?.duration || '').trim();
    const duration = parseBiliDurationText(durationText || row?.duration);
    const playCount = Number(row?.play || 0) || 0;
    const pubTs = Number(row?.pubdate || row?.senddate || 0);
    items.push({
      bvid,
      url: `https://www.bilibili.com/video/${bvid}/`,
      title: title || bvid,
      author,
      cover: normalizeCoverUrl(row?.pic || ''),
      duration,
      durationText: durationText || (duration > 0 ? `${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, '0')}` : ''),
      playCount,
      pubdate: Number.isFinite(pubTs) && pubTs > 1000000000 ? new Date(pubTs * 1000).toISOString() : ''
    });
  }
  return items;
}

class BilibiliAuthSearch {
  constructor({ stateDir, fetchImpl = globalThis.fetch } = {}) {
    this.stateDir = path.resolve(stateDir);
    this.fetchImpl = fetchImpl;
    this.wbiCache = { mixinKey: '', guestCookie: '', expiresAt: 0 };
    fs.mkdirSync(this.stateDir, { recursive: true });
    this.authFile = path.join(this.stateDir, 'bilibili-auth.json');
    const recovered = readJson(this.authFile, authSchema, { cookies: {}, user: null, updatedAt: '' });
    this.auth = {
      cookies: { ...(recovered.state.cookies || {}) },
      user: recovered.state.user || null,
      updatedAt: recovered.state.updatedAt || ''
    };
  }

  _save() {
    writeJson(this.authFile, this.auth, authSchema);
  }

  isLoggedIn() {
    return Boolean(this.auth?.cookies?.SESSDATA);
  }

  getCookieHeader() {
    return formatCookieHeader(this.auth?.cookies || {});
  }

  status() {
    return {
      loggedIn: this.isLoggedIn(),
      uname: this.auth?.user?.uname || '',
      mid: this.auth?.user?.mid || '',
      vipLabel: this.auth?.user?.vipLabel || '',
      updatedAt: this.auth?.updatedAt || ''
    };
  }

  logout() {
    this.auth = { cookies: {}, user: null, updatedAt: '' };
    this._save();
    return this.status();
  }

  writeTempCookieFile() {
    if (!this.isLoggedIn()) return '';
    const tempPath = path.join(os.tmpdir(), `lumi-bili-ck-${crypto.randomBytes(6).toString('hex')}.txt`);
    fs.writeFileSync(tempPath, buildNetscapeCookieText(this.auth.cookies), 'utf8');
    return tempPath;
  }

  async _ensureGuestBuvid() {
    if (this.auth?.cookies?.buvid3) return `buvid3=${this.auth.cookies.buvid3}${this.auth.cookies.buvid4 ? `; buvid4=${this.auth.cookies.buvid4}` : ''}`;
    if (this.wbiCache.guestCookie && this.wbiCache.expiresAt > Date.now()) return this.wbiCache.guestCookie;
    if (typeof this.fetchImpl !== 'function') return '';
    try {
      const res = await this.fetchImpl('https://api.bilibili.com/x/frontend/finger/spi', {
        headers: { 'User-Agent': BILI_UA, 'Referer': 'https://www.bilibili.com/' },
        signal: AbortSignal.timeout(6000)
      });
      if (res?.ok) {
        const json = await res.json();
        const b3 = json?.data?.b_3;
        const b4 = json?.data?.b_4;
        if (b3) {
          const ck = b4 ? `buvid3=${b3}; buvid4=${b4}` : `buvid3=${b3}`;
          this.wbiCache.guestCookie = ck;
          return ck;
        }
      }
    } catch {}
    return '';
  }

  async _getRequestCookie() {
    const userCk = this.getCookieHeader();
    if (userCk) {
      if (!/buvid3=/i.test(userCk)) {
        const guest = await this._ensureGuestBuvid();
        return guest ? `${userCk}; ${guest}` : userCk;
      }
      return userCk;
    }
    return this._ensureGuestBuvid();
  }

  async _getWbiMixinKey({ forceRefresh = false } = {}) {
    if (!forceRefresh && this.wbiCache.mixinKey && this.wbiCache.expiresAt > Date.now()) {
      return this.wbiCache.mixinKey;
    }
    if (typeof this.fetchImpl !== 'function') return '';
    const cookie = await this._getRequestCookie();
    try {
      const res = await this.fetchImpl('https://api.bilibili.com/x/web-interface/nav', {
        headers: { 'User-Agent': BILI_UA, 'Referer': 'https://www.bilibili.com/', ...(cookie ? { Cookie: cookie } : {}) },
        signal: AbortSignal.timeout(8000)
      });
      if (!res?.ok) return '';
      const json = await res.json();
      const imgUrl = String(json?.data?.wbi_img?.img_url || '');
      const subUrl = String(json?.data?.wbi_img?.sub_url || '');
      const imgKey = imgUrl.slice(imgUrl.lastIndexOf('/') + 1, imgUrl.lastIndexOf('.'));
      const subKey = subUrl.slice(subUrl.lastIndexOf('/') + 1, subUrl.lastIndexOf('.'));
      const mixinKey = getWbiMixinKey(imgKey, subKey);
      if (mixinKey) {
        this.wbiCache.mixinKey = mixinKey;
        this.wbiCache.expiresAt = Date.now() + 10 * 60 * 1000;
      }
      return mixinKey;
    } catch {
      return '';
    }
  }

  async refreshUserInfo() {
    if (!this.isLoggedIn() || typeof this.fetchImpl !== 'function') return this.status();
    const cookie = await this._getRequestCookie();
    try {
      const res = await this.fetchImpl('https://api.bilibili.com/x/web-interface/nav', {
        headers: { 'User-Agent': BILI_UA, 'Referer': 'https://www.bilibili.com/', Cookie: cookie },
        signal: AbortSignal.timeout(8000)
      });
      if (!res?.ok) return this.status();
      const json = await res.json();
      if (json?.code === 0 && json?.data?.isLogin) {
        this.auth.user = {
          uname: String(json.data.uname || '').trim(),
          mid: String(json.data.mid || '').trim(),
          vipLabel: String(json.data.vip_label?.text || (json.data.vipStatus === 1 ? '大会员' : '')).trim()
        };
        this.auth.updatedAt = new Date().toISOString();
        this._save();
      } else if (json?.code === -101 || json?.data?.isLogin === false) {
        this.auth = { cookies: {}, user: null, updatedAt: '' };
        this._save();
      }
    } catch {}
    return this.status();
  }

  async createLoginQr() {
    if (typeof this.fetchImpl !== 'function') throw new Error('当前环境缺少网络请求能力。');
    const res = await this.fetchImpl('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', {
      headers: { 'User-Agent': BILI_UA, 'Referer': 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(10000)
    });
    if (!res?.ok) throw new Error(`获取 B 站登录二维码失败（HTTP ${res?.status || 'err'}）`);
    const json = await res.json();
    if (json?.code !== 0 || !json?.data?.url || !json?.data?.qrcode_key) {
      throw new Error(`获取 B 站登录二维码失败：${json?.message || json?.code || '未知错误'}`);
    }
    return {
      url: String(json.data.url),
      qrcodeKey: String(json.data.qrcode_key)
    };
  }

  async pollLoginQr(qrcodeKey) {
    const key = String(qrcodeKey || '').trim();
    if (!key) throw new Error('缺少二维码标识。');
    if (typeof this.fetchImpl !== 'function') throw new Error('当前环境缺少网络请求能力。');
    const res = await this.fetchImpl(`https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(key)}`, {
      headers: { 'User-Agent': BILI_UA, 'Referer': 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(10000)
    });
    if (!res?.ok) throw new Error(`查询扫码状态失败（HTTP ${res?.status || 'err'}）`);
    const json = await res.json();
    const code = Number(json?.data?.code);
    if (code === 86101) return { status: 'waiting', message: '请使用 B 站 App 扫描二维码', auth: this.status() };
    if (code === 86090) return { status: 'scanned', message: '已扫码，请在手机端确认登录', auth: this.status() };
    if (code === 86038) return { status: 'expired', message: '二维码已过期，请点击刷新', auth: this.status() };
    if (code === 0) {
      const cookies = parseSetCookieHeaders(res);
      // Fallback: extract params from cross-domain redirect URL if Set-Cookie was stripped
      if (!cookies.SESSDATA && json?.data?.url) {
        try {
          const u = new URL(json.data.url);
          for (const name of ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5']) {
            const val = u.searchParams.get(name);
            if (val) cookies[name] = val;
          }
        } catch {}
      }
      if (!cookies.SESSDATA) {
        throw new Error('登录已确认但未获取到有效凭证，请重试。');
      }
      const guest = await this._ensureGuestBuvid();
      if (guest) {
        for (const pair of guest.split(';')) {
          const [k, v] = pair.trim().split('=');
          if (k && v && !cookies[k]) cookies[k] = v;
        }
      }
      this.auth = {
        cookies: { ...cookies },
        user: this.auth.user,
        updatedAt: new Date().toISOString()
      };
      this._save();
      const updated = await this.refreshUserInfo();
      return { status: 'confirmed', message: `登录成功：${updated.uname || 'B站用户'}`, auth: updated };
    }
    return { status: 'error', message: json?.data?.message || json?.message || `状态码 ${code}`, auth: this.status() };
  }

  async searchVideos(rawKeyword, { page = 1, order = 'totalrank', pageSize = 20 } = {}) {
    const keyword = String(rawKeyword || '').trim();
    if (!keyword) throw new Error('请输入要搜索的歌名、歌手或关键词。');
    if (typeof this.fetchImpl !== 'function') throw new Error('当前环境缺少网络请求能力。');

    const safePage = Math.max(1, Math.min(20, Number(page) || 1));
    const safeOrder = ['totalrank', 'click', 'pubdate', 'stow'].includes(order) ? order : 'totalrank';
    const safeSize = Math.max(10, Math.min(30, Number(pageSize) || 20));
    const cookie = await this._getRequestCookie();
    const headers = {
      'User-Agent': BILI_UA,
      'Referer': `https://search.bilibili.com/all?keyword=${encodeURIComponent(keyword)}`,
      'Origin': 'https://search.bilibili.com',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      ...(cookie ? { Cookie: cookie } : {})
    };

    const tryWbi = async forceRefresh => {
      const mixinKey = await this._getWbiMixinKey({ forceRefresh });
      if (!mixinKey) return null;
      const query = signWbiParams({
        search_type: 'video',
        keyword,
        page: safePage,
        page_size: safeSize,
        order: safeOrder
      }, mixinKey);
      const res = await this.fetchImpl(`https://api.bilibili.com/x/web-interface/wbi/search/type?${query}`, {
        headers,
        signal: AbortSignal.timeout(12000)
      });
      if (!res?.ok) return { retry: res?.status === 412 || res?.status === 429, error: `HTTP ${res?.status || 'err'}` };
      const json = await res.json();
      if (json?.code === 0) {
        return {
          ok: true,
          items: normalizeSearchItems(json?.data?.result),
          page: safePage,
          numPages: Number(json?.data?.numPages) || safePage,
          total: Number(json?.data?.numResults) || 0
        };
      }
      return { retry: json?.code === -352 || json?.code === -412, error: `code ${json?.code}: ${json?.message || ''}` };
    };

    let res = await tryWbi(false);
    if (res?.retry) {
      res = await tryWbi(true);
    }
    if (res?.ok) {
      return {
        keyword,
        order: safeOrder,
        page: res.page,
        numPages: res.numPages,
        total: res.total,
        items: res.items,
        loggedIn: this.isLoggedIn()
      };
    }

    // Fallback to classic search/type endpoint
    const fallbackUrl = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(keyword)}&page=${safePage}&page_size=${safeSize}&order=${encodeURIComponent(safeOrder)}`;
    const fbRes = await this.fetchImpl(fallbackUrl, { headers, signal: AbortSignal.timeout(12000) });
    if (fbRes?.ok) {
      const fbJson = await fbRes.json();
      if (fbJson?.code === 0) {
        return {
          keyword,
          order: safeOrder,
          page: safePage,
          numPages: Number(fbJson?.data?.numPages) || safePage,
          total: Number(fbJson?.data?.numResults) || 0,
          items: normalizeSearchItems(fbJson?.data?.result),
          loggedIn: this.isLoggedIn()
        };
      }
      throw new Error(`B 站搜索受限（${fbJson?.message || fbJson?.code}），建议先登录 B 站账号后再试。`);
    }
    throw new Error(`B 站搜索失败（${res?.error || `HTTP ${fbRes?.status || 'err'}`}），建议登录 B 站账号后重试。`);
  }
}

module.exports = {
  BilibiliAuthSearch,
  stripHtmlTags,
  parseSetCookieHeaders,
  formatCookieHeader,
  buildNetscapeCookieText,
  normalizeSearchItems
};
