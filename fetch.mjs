// Setup: npm install youtubei.js@18.3.0
// Usage: node fetch.mjs search words
import { Innertube, Platform, Log } from 'youtubei.js';

Log.setLevel(Log.Level.NONE);
// Runs code from YouTube's player to decipher URLs.
Platform.shim.eval = async (data) => new Function(data.output)();

const CLIENTS = ['IOS', 'ANDROID_VR', 'VISIONOS', 'TV', 'WEB'];
const query = process.argv.slice(2).join(' ') || 'music';

// Ask for the first two bytes to confirm the URL really serves media.
async function works(url) {
  try {
    const r = await fetch(url, { headers: { range: 'bytes=0-1' }, signal: AbortSignal.timeout(8000) });
    await r.body?.cancel();
    return r.ok;
  } catch { return false; }
}

async function main() {
  const yt = await Innertube.create();
  const results = await yt.search(query, { type: 'video' });
  const video = [...results.videos].find((v) => v.video_id ?? v.content_id);
  if (!video) throw new Error('No videos found');
  const id = video.video_id ?? video.content_id;

  for (const client of CLIENTS) {
    try {
      const info = await yt.getBasicInfo(id, { client });
      const sd = info.streaming_data;
      const streams = [];
      for (const f of [...(sd?.formats ?? []), ...(sd?.adaptive_formats ?? [])]) {
        try {
          const url = await f.decipher(yt.session.player);
          if (url && await works(url))
            streams.push({ itag: f.itag, quality: f.quality_label ?? f.audio_quality, mime: f.mime_type, url });
        } catch (e) { console.error(`${client} itag ${f.itag}: ${e.message}`); }
      }
      if (streams.length) {
        console.log(JSON.stringify({ id, title: info.basic_info.title, client, streams }, null, 2));
        return;
      }
      console.error(`${client}: ${info.playability_status?.reason ?? 'no working streams'}`);
    } catch (e) { console.error(`${client}: ${e.message}`); }
  }
  throw new Error('No client returned a working stream');
}

main().catch((e) => {
  console.error('Failed:', e.message, e.cause?.code ?? '');
  process.exitCode = 1;
});
