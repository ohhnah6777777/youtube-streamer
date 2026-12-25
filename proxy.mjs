// YouTube-only HTTPS proxy. No dependencies.
// Usage: node proxy.mjs
// Env: PORT, HOST, PROXY_AUTH=user:password (required if HOST is not local)
import http from 'node:http';
import net from 'node:net';
import { createHash, timingSafeEqual } from 'node:crypto';

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '127.0.0.1';
const AUTH = process.env.PROXY_AUTH;
const IDLE_MS = 120_000;
const DOMAINS = [
  'youtube.com', 'youtu.be', 'youtube-nocookie.com', 'googlevideo.com',
  'ytimg.com', 'ggpht.com', 'youtubei.googleapis.com'
];

if (HOST !== '127.0.0.1' && !AUTH) {
  console.error('Set PROXY_AUTH=user:password before listening publicly.');
  process.exit(1);
}

const allowed = (host) => DOMAINS.some((d) => host === d || host.endsWith('.' + d));
const hash = (s) => createHash('sha256').update(s).digest();
const expected = AUTH && hash('Basic ' + Buffer.from(AUTH).toString('base64'));
const authorized = (req) =>
  !AUTH || timingSafeEqual(hash(req.headers['proxy-authorization'] ?? ''), expected);

const server = http.createServer((req, res) => {
  res.writeHead(405).end('HTTPS only\n');
});

server.on('connect', (req, client, head) => {
  client.on('error', () => client.destroy());
  const reply = (status, extra = '') =>
    client.end(`HTTP/1.1 ${status}\r\n${extra}Connection: close\r\n\r\n`);

  if (!authorized(req))
    return reply('407 Proxy Authentication Required', 'Proxy-Authenticate: Basic realm="proxy"\r\n');

  const match = /^([a-z0-9.-]+):443$/i.exec(req.url);
  const host = match?.[1].toLowerCase();
  if (!host || !allowed(host)) return reply('403 Forbidden');

  let open = false;
  const upstream = net.connect(443, host, () => {
    open = true;
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
    console.log('open', host);
  });
  upstream.on('error', (e) => {
    console.error(host, e.code);
    open ? client.destroy() : reply('502 Bad Gateway');
  });
  for (const socket of [client, upstream])
    socket.setTimeout(IDLE_MS, () => { client.destroy(); upstream.destroy(); });
  client.on('close', () => upstream.destroy());
});

server.listen(PORT, HOST, () => console.log(`Proxy on ${HOST}:${PORT}`));
