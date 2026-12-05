// 音乐内置后端：直接打包在 music.dshapp 里，由 dsh-phone 宿主半动态运行，无需额外装任何 DSH 插件。
//
// 支持方法：playlists.get / playlists.save / state.save / warmup / chart / search / url / lyric
// 并通过 /dsh-phone/app/music/stream?t=<token> 转发音频流（支持 Range 拖拽进度条）。
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

const GD_API = 'https://music-api.gdstudio.xyz/api.php';
const UA = 'Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)';
const CHART_SEEDS = ['周杰伦', '陈奕迅', '林俊杰', '邓紫棋', '五月天', '毛不易', '告五人', '孙燕姿'];

function parseLrc(raw) {
  const text = String(raw || '').trim();
  if (!text) return { lines: [], hasTimeline: false };
  const timed = [];
  const plain = [];
  const timeRe = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  for (const row of text.split(/\r?\n/)) {
    const line = row.trim();
    if (!line) continue;
    const times = [];
    let match;
    timeRe.lastIndex = 0;
    while ((match = timeRe.exec(line)) !== null) {
      const min = Number(match[1]);
      const sec = Number(match[2]);
      const ms = match[3] ? Number(match[3].padEnd(3, '0')) : 0;
      times.push(min * 60 + sec + ms / 1000);
    }
    const content = line.replace(timeRe, '').replace(/^\[[a-zA-Z]+:[^\]]*\]/, '').trim();
    if (times.length > 0) {
      if (content) {
        for (const t of times) timed.push({ t, text: content });
      }
    } else if (!/^\[[a-zA-Z]+:[^\]]*\]$/.test(line)) {
      plain.push({ t: 0, text: line });
    }
  }
  if (timed.length > 0) {
    timed.sort((a, b) => a.t - b.t);
    return { lines: timed, hasTimeline: true };
  }
  return { lines: plain, hasTimeline: false };
}

module.exports = function createServer(ctx) {
  const playlistsFile = path.join(ctx.dataDir, 'playlists.json');
  const stateFile = path.join(ctx.dataDir, 'state.json');
  const streamTokens = new Map(); // token -> { url, expiresAt }

  function registerStream(upstreamUrl) {
    const now = Date.now();
    for (const [k, v] of streamTokens) {
      if (v.expiresAt < now) streamTokens.delete(k);
    }
    const token = randomBytes(12).toString('hex');
    streamTokens.set(token, { url: upstreamUrl, expiresAt: now + 30 * 60 * 1000 });
    return '/dsh-phone/app/music/stream?t=' + token;
  }

  async function readJson(file, fallback) {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch {
      return fallback;
    }
  }

  async function writeJson(file, value) {
    await mkdir(ctx.dataDir, { recursive: true });
    await writeFile(file, JSON.stringify(value, null, 2), 'utf8');
  }

  async function fetchJson(url, timeoutMs = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await ctx.fetch(url, {
        headers: { 'user-agent': UA, accept: 'application/json,text/plain,*/*' },
        signal: controller.signal,
      });
      const text = await res.text();
      return JSON.parse(text);
    } finally {
      clearTimeout(timer);
    }
  }

  async function searchGd(source, keyword, count) {
    const platform = source === 'joox' ? 'tx' : 'wy';
    const url = `${GD_API}?types=search&source=${encodeURIComponent(source)}&name=${encodeURIComponent(keyword)}&count=${count}&pages=1`;
    const list = await fetchJson(url);
    if (!Array.isArray(list)) return [];
    return list
      .filter((one) => one && one.id && one.name)
      .map((one) => ({
        id: String(one.id),
        platform,
        title: String(one.name),
        artist: Array.isArray(one.artist) ? one.artist.join(' / ') : String(one.artist || ''),
        album: String(one.album || ''),
        duration: 0,
        cover: one.pic_id
          ? `/dsh-phone/app/music/pic?source=${encodeURIComponent(source)}&id=${encodeURIComponent(String(one.pic_id))}`
          : '',
        _source: source,
        _urlId: String(one.url_id || one.id),
        _lyricId: String(one.lyric_id || one.id),
      }));
  }

  async function searchKuwo(keyword, count) {
    const url = `http://search.kuwo.cn/r.s?all=${encodeURIComponent(keyword)}&ft=music&rformat=json&encoding=utf8&rn=${count}&pn=0`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const res = await ctx.fetch(url, { headers: { 'user-agent': UA }, signal: controller.signal });
      const raw = await res.text();
      const normalized = raw.replace(/'/g, '"');
      const data = JSON.parse(normalized);
      const list = Array.isArray(data && data.abslist) ? data.abslist : [];
      return list
        .filter((one) => one && one.DC_TARGETID && one.NAME)
        .map((one) => ({
          id: String(one.DC_TARGETID),
          platform: 'kw',
          title: String(one.NAME).replace(/&nbsp;/g, ' '),
          artist: String(one.ARTIST || '').replace(/&nbsp;/g, ' '),
          album: String(one.ALBUM || '').replace(/&nbsp;/g, ' '),
          duration: Number(one.DURATION) || 0,
          cover: '',
          _source: 'kuwo',
        }));
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  async function searchAll(keyword, limit = 15) {
    const [jooxRes, neRes, kwRes] = await Promise.allSettled([
      searchGd('joox', keyword, 8),
      searchGd('netease', keyword, 6),
      searchKuwo(keyword, 5),
    ]);
    const merged = [];
    const seen = new Set();
    const pushList = (res) => {
      if (res.status !== 'fulfilled') return;
      for (const item of res.value) {
        const key = `${item.platform}:${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(item);
      }
    };
    pushList(jooxRes);
    pushList(neRes);
    pushList(kwRes);
    return merged.slice(0, limit);
  }

  async function resolveStreamUrl(track) {
    if (!track || !track.id) return { ok: false, error: '缺少歌曲信息' };
    const source = track._source || (track.platform === 'kw' ? 'kuwo' : track.platform === 'tx' ? 'joox' : 'netease');
    if (source === 'kuwo') {
      const res = await ctx.fetch(
        `http://antiserver.kuwo.cn/anti.s?type=convert_url&rid=MUSIC_${encodeURIComponent(track.id)}&format=mp3&response=url`,
        { headers: { 'user-agent': UA } },
      );
      const upstream = (await res.text()).trim();
      if (!upstream.startsWith('http')) return { ok: false, error: '酷我音源暂不可用' };
      return { ok: true, data: { url: registerStream(upstream) } };
    }
    const targetId = track._urlId || track.id;
    const data = await fetchJson(
      `${GD_API}?types=url&source=${encodeURIComponent(source)}&id=${encodeURIComponent(targetId)}&br=320`,
    );
    const upstream = data && typeof data.url === 'string' ? data.url.trim() : '';
    if (!upstream.startsWith('http')) return { ok: false, error: '该音源暂未返回播放链接，试试列表里另一条' };
    return { ok: true, data: { url: registerStream(upstream) } };
  }

  async function resolveLyric(track) {
    if (!track || !track.id) return { ok: true, data: { lines: [], hasTimeline: false } };
    const source = track._source || (track.platform === 'tx' ? 'joox' : 'netease');
    if (source === 'kuwo') return { ok: true, data: { lines: [], hasTimeline: false } };
    try {
      const targetId = track._lyricId || track.id;
      const data = await fetchJson(
        `${GD_API}?types=lyric&source=${encodeURIComponent(source)}&id=${encodeURIComponent(targetId)}`,
      );
      const raw = (data && (data.lyric || data.tlyric)) || '';
      return { ok: true, data: parseLrc(raw) };
    } catch {
      return { ok: true, data: { lines: [], hasTimeline: false } };
    }
  }

  return {
    async handle(method, params) {
      if (method === 'warmup') {
        return { ok: true, data: { ready: true } };
      }
      if (method === 'playlists.get') {
        const playlists = await readJson(playlistsFile, []);
        const state = await readJson(stateFile, { last: null });
        return { ok: true, data: { playlists: Array.isArray(playlists) ? playlists : [], last: state.last || null } };
      }
      if (method === 'playlists.save') {
        const next = Array.isArray(params && params.playlists) ? params.playlists : [];
        await writeJson(playlistsFile, next);
        return { ok: true, data: { playlists: next } };
      }
      if (method === 'state.save') {
        const last = params && params.last ? params.last : null;
        await writeJson(stateFile, { last });
        return { ok: true, data: { last } };
      }
      if (method === 'chart') {
        const seed = CHART_SEEDS[Math.floor(Math.random() * CHART_SEEDS.length)];
        const items = await searchAll(seed, Number(params && params.limit) || 12);
        return { ok: true, data: { items } };
      }
      if (method === 'search') {
        const q = String((params && params.q) || '').trim();
        if (!q) return { ok: true, data: { items: [] } };
        const items = await searchAll(q, 16);
        return { ok: true, data: { items } };
      }
      if (method === 'url') {
        return await resolveStreamUrl(params && params.track);
      }
      if (method === 'lyric') {
        return await resolveLyric(params && params.track);
      }
      return { ok: false, error: '未知方法：' + method };
    },

    async http(request, response, subpath) {
      const full = new URL(request.url, 'http://localhost');
      if (subpath === '/stream') {
        const token = full.searchParams.get('t') || '';
        const item = streamTokens.get(token);
        if (!item) {
          response.writeHead(404);
          response.end('stream expired');
          return;
        }
        const headers = { 'user-agent': UA };
        if (request.headers && request.headers.range) headers.range = request.headers.range;
        const upstream = await ctx.fetch(item.url, { headers });
        const outHeaders = {
          'content-type': upstream.headers.get('content-type') || 'audio/mpeg',
          'accept-ranges': upstream.headers.get('accept-ranges') || 'bytes',
          'cache-control': 'no-store',
        };
        const len = upstream.headers.get('content-length');
        if (len) outHeaders['content-length'] = len;
        const cr = upstream.headers.get('content-range');
        if (cr) outHeaders['content-range'] = cr;
        response.writeHead(upstream.status, outHeaders);
        if (!upstream.body) {
          response.end();
          return;
        }
        const reader = upstream.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!response.writableEnded) response.write(Buffer.from(value));
          }
        } catch {
          /* 客户端断开 */
        } finally {
          if (!response.writableEnded) response.end();
        }
        return;
      }

      if (subpath === '/pic') {
        const source = full.searchParams.get('source') || 'joox';
        const picId = full.searchParams.get('id') || '';
        if (!picId) {
          response.writeHead(404);
          response.end();
          return;
        }
        try {
          const info = await fetchJson(
            `${GD_API}?types=pic&source=${encodeURIComponent(source)}&id=${encodeURIComponent(picId)}&size=300`,
            8000,
          );
          if (info && typeof info.url === 'string' && info.url.startsWith('http')) {
            const img = await ctx.fetch(info.url, { headers: { 'user-agent': UA } });
            const buf = Buffer.from(await img.arrayBuffer());
            response.writeHead(img.status, {
              'content-type': img.headers.get('content-type') || 'image/jpeg',
              'cache-control': 'public, max-age=86400',
              'content-length': buf.length,
            });
            response.end(buf);
            return;
          }
        } catch {
          /* 封面拉不到回 404，前端显示默认音符图 */
        }
        response.writeHead(404);
        response.end();
        return;
      }

      response.writeHead(404);
      response.end('not found');
    },

    dispose() {
      streamTokens.clear();
    },
  };
};
