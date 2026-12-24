// song.js — ask a music bot for a song, take the first result, return the audio.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let queue = Promise.resolve(); // one search at a time, so replies don't mix

async function fetchSong(client, bot, query) {
  const sent = await client.sendMessage(bot, { message: query });
  let clicked = false;
  for (let i = 0; i < 90; i++) { // about 45 s
    await sleep(500);
    const replies = (await client.getMessages(bot, { limit: 10 }))
      .filter((m) => !m.out && m.id > sent.id);
    const media = replies.find((m) => m.audio || m.video);
    if (media) return media;
    const menu = replies.find((m) => m.buttons && m.buttons.length);
    if (menu && !clicked) {
      clicked = true;
      // Some bots answer a tap slowly, so don't block on it
      menu.click({ i: 0, j: 0 }).catch((e) => console.log('[song] click:', e.message));
    }
  }
  throw new Error('the music bot sent no audio');
}

// Returns a local audio file. Video gets its audio copied out with ffmpeg.
async function toAudioFile(client, m, dir) {
  const source = path.join(dir, m.video ? 'in.mp4' : 'song.mp3');
  fs.writeFileSync(source, await client.downloadMedia(m, {}));
  if (!m.video) return source;
  const out = path.join(dir, 'song.m4a');
  await run('ffmpeg', ['-y', '-i', source, '-vn', '-c:a', 'copy', out]);
  return out;
}

async function deliver(ctx, m) {
  const worker = process.env.SONG_WORKER_URL;
  if (!worker && m.audio) { // fastest: resend without downloading
    await ctx.client.sendFile(ctx.chatId, { file: m.media });
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'song-'));
  try {
    const file = await toAudioFile(ctx.client, m, dir);
    if (m.video) await ctx.client.sendFile(ctx.chatId, { file });
    else await ctx.client.sendFile(ctx.chatId, { file: m.media });
    if (worker) {
      const res = await fetch(worker, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': path.basename(file),
          Authorization: `Bearer ${process.env.SONG_WORKER_KEY || ''}`,
        },
        body: fs.readFileSync(file),
      });
      if (!res.ok) throw new Error(`worker returned ${res.status}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const EXTRA_COMMANDS = {
  song: {
    triggers: ['song'],
    async handler(ctx, args) {
      const query = args.join(' ').trim();
      if (!query) return 'usage: song <name>';
      const bot = process.env.SONG_BOT;
      if (!bot) return 'set SONG_BOT in .env first';
      const job = queue.then(async () => deliver(ctx, await fetchSong(ctx.client, bot, query)));
      queue = job.catch(() => {});
      try { await job; return null; } catch (e) { return `song failed: ${e.message}`; }
    },
  },
};

module.exports = { EXTRA_COMMANDS, fetchSong };
