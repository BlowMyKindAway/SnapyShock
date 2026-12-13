#!/usr/bin/env node
// Fills the Discord server slots with a free, open-licensed expression pack:
//   50 static emojis and 5 stickers from Twemoji (CC BY 4.0, jdecked/twemoji)
//   50 animated emojis from Google Noto Animated Emoji (CC BY 4.0, fonts.gstatic.com)
// Names follow the picture, with a technical twist. Existing names are skipped, so a rerun is safe.
//
// Usage:
//   node scripts/discord/fill-expression-pack.mjs --guild <guildId> [--dry-run] [--only emoji|animated|stickers]
//
// Token source is the same as setup-server.mjs: --token-file, DISCORD_TOKEN_FILE, or E:\tmp\token.rtf.

import fs from 'node:fs';

import sharp from 'sharp';

const API = 'https://discord.com/api/v10';
const TWEMOJI = 'https://raw.githubusercontent.com/jdecked/twemoji/main/assets/svg';
const NOTO = 'https://fonts.gstatic.com/s/e/notoemoji/latest';
const DEFAULT_TOKEN_FILE = 'E:\\tmp\\token.rtf';
const EMOJI_LIMIT_BYTES = 256 * 1024;
const STICKER_LIMIT_BYTES = 512 * 1024;

const argv = process.argv.slice(2);
const flagValue = (name) => {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
};
const DRY_RUN = argv.includes('--dry-run');
const ONLY = flagValue('--only');
const GUILD_ID = flagValue('--guild') ?? process.env.DISCORD_GUILD_ID;
const TOKEN_FILE = flagValue('--token-file') ?? process.env.DISCORD_TOKEN_FILE ?? DEFAULT_TOKEN_FILE;

// name, twemoji code. The animated pass uses the same codes under an anim_ name.
const EMOJI_PACK = [
  ['ship_it', '1f680'],
  ['on_fire', '1f525'],
  ['lgtm', '2705'],
  ['nope', '274c'],
  ['skill_issue', '1f480'],
  ['robot', '1f916'],
  ['big_brain', '1f9e0'],
  ['bug', '1f41b'],
  ['beetle', '1fab2'],
  ['hotfix', '1f9ef'],
  ['test_tube', '1f9ea'],
  ['hammer_wrench', '1f6e0'],
  ['gear', '2699'],
  ['package', '1f4e6'],
  ['meltdown', '1fae0'],
  ['sob', '1f62d'],
  ['clown', '1f921'],
  ['party', '1f389'],
  ['waiting', '23f3'],
  ['floppy', '1f4be'],
  ['desktop', '1f5a5'],
  ['joystick', '1f579'],
  ['alien_monster', '1f47e'],
  ['ufo', '1f6f8'],
  ['zap', '26a1'],
  ['idea', '1f4a1'],
  ['plug', '1f50c'],
  ['magnet', '1f9f2'],
  ['wrench', '1f527'],
  ['screwdriver', '1fa9b'],
  ['octopus', '1f419'],
  ['duck', '1f986'],
  ['spiral_eyes', '1f635-200d-1f4ab'],
  ['mind_blown', '1f92f'],
  ['woozy', '1f974'],
  ['huff', '1f624'],
  ['salute', '1fae1'],
  ['cool', '1f60e'],
  ['monocle', '1f9d0'],
  ['upside_down', '1f643'],
  ['nails', '1f485'],
  ['eyes', '1f440'],
  ['heart_hands', '1fa76'],
  ['moai', '1f5ff'],
  ['tombstone', '1faa6'],
  ['trophy', '1f3c6'],
  ['juice', '1f9c3'],
  ['scream', '1f631'],
  ['hundred', '1f4af'],
  ['shush', '1f92b'],
];

const STICKER_PACK = [
  ['ship_it_sticker', '1f680', 'Ship it. Right now.', '🚀'],
  ['robot_sticker', '1f916', 'Your new pair programmer.', '🤖'],
  ['skill_issue_sticker', '1f480', 'It is always the skill issue.', '💀'],
  ['bug_sticker', '1f41b', 'Not a feature. A bug.', '🐛'],
  ['alien_monster_sticker', '1f47e', 'Friendly little alien.', '👾'],
];

if (!GUILD_ID || !/^\d{15,25}$/.test(GUILD_ID)) {
  console.error('Missing or malformed guild id. Pass --guild <id> or set DISCORD_GUILD_ID.');
  process.exit(2);
}

const extractToken = (raw) => {
  const text = raw
    .replace(/\\par[d]?/gi, '\n')
    .replace(/\\'([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\[a-z]+-?\d* ?/gi, ' ')
    .replace(/[{}]/g, ' ');
  return /[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{25,}/.exec(text)?.[0];
};

let token;
try {
  token = extractToken(fs.readFileSync(TOKEN_FILE, 'utf8'));
} catch (error) {
  console.error(`Cannot read the token file ${TOKEN_FILE}: ${error.code ?? error.message}`);
  process.exit(2);
}
if (!token) {
  console.error(`No Discord bot token found in ${TOKEN_FILE}.`);
  process.exit(2);
}

const redact = (text) => String(text).split(token).join('[redacted]');

const request = async (method, path, body, attempt = 0) => {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bot ${token}`,
      'User-Agent': 'DiscordBot (SnapyShock setup, 1.0)',
      ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
    },
    body,
  });
  if (response.status === 429 && attempt < 5) {
    const wait = Number((await response.json()).retry_after ?? 1);
    await new Promise((resolve) => setTimeout(resolve, Math.ceil(wait * 1000)));
    return request(method, path, body, attempt + 1);
  }
  if (!response.ok) {
    const detail = redact(await response.text()).slice(0, 300);
    throw new Error(`${method} ${path} answered ${response.status}: ${detail}`);
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
};

const download = async (url) => {
  const response = await fetch(url, { headers: { 'User-Agent': 'SnapyShock setup' } });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};

const pngFromTwemoji = async (code, size) => {
  const svg = await download(`${TWEMOJI}/${code}.svg`);
  return sharp(svg, { density: 384 })
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
};

const gifFromNoto = async (code) => {
  const source = await download(`${NOTO}/${code}/512.gif`);
  for (const size of [96, 80, 64]) {
    const gif = await sharp(source, { animated: true })
      .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .gif()
      .toBuffer();
    if (gif.length <= EMOJI_LIMIT_BYTES) return { gif, size };
  }
  throw new Error(`${code} stays over the 256 KiB emoji limit`);
};

const dataUri = (buffer, mime) => `data:${mime};base64,${buffer.toString('base64')}`;

const main = async () => {
  const guild = await request('GET', `/guilds/${GUILD_ID}`);
  console.log(`Guild: ${guild.name} (${guild.id})`);
  if (DRY_RUN) console.log('Dry run: nothing is uploaded.');

  const existingEmojis = await request('GET', `/guilds/${GUILD_ID}/emojis`);
  const emojiNames = new Set(existingEmojis.map((emoji) => emoji.name));
  const created = [];
  const skipped = [];
  const failed = [];

  if (ONLY !== 'animated' && ONLY !== 'stickers') {
    for (const [name, code] of EMOJI_PACK) {
      if (emojiNames.has(name)) {
        skipped.push(name);
        continue;
      }
      try {
        const png = await pngFromTwemoji(code, 128);
        if (DRY_RUN) {
          created.push(name);
          continue;
        }
        await request('POST', `/guilds/${GUILD_ID}/emojis`, JSON.stringify({ name, image: dataUri(png, 'image/png') }));
        created.push(name);
      } catch (error) {
        failed.push(`${name}: ${error.message}`);
      }
    }
    console.log(`Static emojis: ${created.length} added, ${skipped.length} already there.`);
  }

  if (ONLY !== 'emoji' && ONLY !== 'stickers') {
    const animatedCreated = [];
    const animatedSkipped = [];
    for (const [name, code] of EMOJI_PACK) {
      const animatedName = `anim_${name}`;
      if (emojiNames.has(animatedName)) {
        animatedSkipped.push(animatedName);
        continue;
      }
      try {
        const { gif } = await gifFromNoto(code);
        if (DRY_RUN) {
          animatedCreated.push(animatedName);
          continue;
        }
        await request(
          'POST',
          `/guilds/${GUILD_ID}/emojis`,
          JSON.stringify({ name: animatedName, image: dataUri(gif, 'image/gif') }),
        );
        animatedCreated.push(animatedName);
      } catch (error) {
        failed.push(`${animatedName}: ${error.message}`);
      }
    }
    console.log(`Animated emojis: ${animatedCreated.length} added, ${animatedSkipped.length} already there.`);
  }

  if (ONLY !== 'emoji' && ONLY !== 'animated') {
    const stickers = await request('GET', `/guilds/${GUILD_ID}/stickers`);
    const stickerNames = new Set(stickers.map((sticker) => sticker.name));
    const stickerAdded = [];
    const stickerSkipped = [];
    for (const [name, code, description, tags] of STICKER_PACK) {
      if (stickerNames.has(name)) {
        stickerSkipped.push(name);
        continue;
      }
      try {
        const png = await pngFromTwemoji(code, 320);
        if (png.length > STICKER_LIMIT_BYTES) throw new Error('image over the 512 KiB sticker limit');
        if (DRY_RUN) {
          stickerAdded.push(name);
          continue;
        }
        const form = new FormData();
        form.append('name', name);
        form.append('description', description);
        form.append('tags', tags);
        form.append('file', new Blob([png], { type: 'image/png' }), `${name}.png`);
        await request('POST', `/guilds/${GUILD_ID}/stickers`, form);
        stickerAdded.push(name);
      } catch (error) {
        failed.push(`${name}: ${error.message}`);
      }
    }
    console.log(`Stickers: ${stickerAdded.length} added, ${stickerSkipped.length} already there.`);
  }

  if (failed.length > 0) {
    console.log(`Failed: ${failed.length}`);
    for (const line of failed) console.log(`  - ${line}`);
    process.exitCode = 1;
  }
  console.log(DRY_RUN ? 'Dry run finished.' : 'Expression pack finished.');
};

main().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : error));
  process.exit(1);
});
