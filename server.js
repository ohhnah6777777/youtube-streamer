import http from 'node:http';
import { Readable, pipeline } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { Innertube, Platform } from 'youtubei.js';

// Needed to decipher URLs. This runs code from YouTube's player,
// so keep the server local and don't expose it to other people.
Platform.shim.eval = async (data) => new Function(data.output)();

// YouTube changes which clients return usable URLs; reorder if one stops working.
const CLIENTS = ['IOS', 'ANDROID_VR', 'VISIONOS', 'TV', 'WEB'];
const PORT = Number(process.env.PORT) || 3000;
let session;
const cache = new Map(); // video id -> streams, used by /media

function getSession() {
  return (session ??= Innertube.create().catch((e) => { session = undefined; throw e; }));
}

async function search(query) {
  const results = await (await getSession()).search(query, { type: 'video' });
  return [...results.videos]
    .map((v) => ({
      id: v.video_id ?? v.content_id,
      title: (v.title ?? v.metadata?.title)?.toString(),
      channel: v.author?.name ?? '',
      length: v.duration?.text ?? ''
    }))
    .filter((v) => v.id && v.title);
}

async function fetchStreams(id) {
  const yt = await getSession();
  const errors = [];

  for (const client of CLIENTS) {
    try {
      const info = await yt.getBasicInfo(id, { client });
      const sd = info.streaming_data;
      const all = [...(sd?.formats ?? []), ...(sd?.adaptive_formats ?? [])];
      const streams = [];

      for (const f of all) {
        try {
          const url = await f.decipher(yt.session.player);
          if (!url) continue;
          streams.push({
            itag: f.itag,
            kind: f.has_video && f.has_audio ? 'video + audio' : f.has_video ? 'video only' : 'audio only',
            quality: f.quality_label ?? `${Math.round(f.bitrate / 1000)} kbps`,
            mime: f.mime_type,
            bytes: f.content_length ?? null,
            url
          });
        } catch (e) { errors.push(`${client} itag ${f.itag}: ${e.message}`); }
      }

      const hls = sd?.hls_manifest_url ?? null;
      if (streams.length) cache.set(id, streams);
      if (streams.length || hls)
        return { id, title: info.basic_info.title, client, hls, streams };
      errors.push(`${client}: ${info.playability_status?.reason ?? 'no stream URLs returned'}`);
    } catch (e) { errors.push(`${client}: ${e.message}`); }
  }
  throw new Error([...new Set(errors)].slice(0, 6).join('\n'));
}

http.createServer(async (req, res) => {
  const send = (code, type, body) => {
    res.writeHead(code, { 'content-type': `${type}; charset=utf-8` });
    res.end(body);
  };
  const json = (code, obj) => send(code, 'application/json', JSON.stringify(obj, null, 2));
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (pathname === '/') return send(200, 'text/html', await readFile(new URL('index.html', import.meta.url)));
    if (pathname === '/api/search') {
      const q = searchParams.get('q')?.trim();
      if (!q) return json(400, { error: 'Type something to search for.' });
      return json(200, await search(q));
    }
    if (pathname === '/media') {
      const stream = cache.get(searchParams.get('v'))
        ?.find((x) => String(x.itag) === searchParams.get('itag'));
      if (!stream) return json(404, { error: 'Fetch the video again.' });
      const abort = new AbortController();
      res.on('close', () => abort.abort());
      const upstream = await fetch(stream.url, {
        headers: req.headers.range ? { range: req.headers.range } : {},
        signal: abort.signal
      });
      const headers = { 'accept-ranges': 'bytes' };
      for (const h of ['content-type', 'content-length', 'content-range'])
        if (upstream.headers.has(h)) headers[h] = upstream.headers.get(h);
      res.writeHead(upstream.status, headers);
      if (!upstream.body) return res.end();
      return pipeline(Readable.fromWeb(upstream.body), res, () => {});
    }
    if (pathname !== '/api/streams') return json(404, { error: 'Not found' });
    const id = searchParams.get('v') ?? '';
    if (!/^[\w-]{11}$/.test(id)) return json(400, { error: 'Invalid video ID.' });
    json(200, await fetchStreams(id));
  } catch (e) {
    if (res.headersSent || res.destroyed) return res.destroy();
    console.error(e); // full details in the terminal
    json(502, { error: e.message });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Open http://localhost:${PORT}`));
