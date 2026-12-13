#!/usr/bin/env node
// Builds the SnapyShock Discord server: roles, categories, channels and permission overwrites.
// The bot token is read from a file (plain text or RTF) and never printed, logged or echoed.
//
// Usage:
//   node scripts/discord/setup-server.mjs --guild <guildId> [--dry-run] [--rename "SnapyShock"]
//
// Token source, first match wins:
//   --token-file <path>      explicit path
//   DISCORD_TOKEN_FILE       environment variable with a path
//   E:\tmp\token.rtf         default path
//
// The bot needs the Administrator permission and must already be in the guild.
// The run is idempotent: an existing role or channel with the same name is left alone.

import fs from 'node:fs';

const API = 'https://discord.com/api/v10';
const USER_AGENT = 'DiscordBot (https://github.com/BlowMyKindAway/SnapyShock, 1.0)';
const DEFAULT_TOKEN_FILE = 'E:\\tmp\\token.rtf';

const argv = process.argv.slice(2);
const flagValue = (name) => {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
};
const DRY_RUN = argv.includes('--dry-run');
const GUILD_ID = flagValue('--guild') ?? process.env.DISCORD_GUILD_ID;
const TOKEN_FILE = flagValue('--token-file') ?? process.env.DISCORD_TOKEN_FILE ?? DEFAULT_TOKEN_FILE;
const RENAME = flagValue('--rename');
const DESCRIPTION =
  flagValue('--description') ??
  'SnapyShock is the shared web, desktop, VS Code and mobile UI for OpenCode. Talk with other builders, get help, follow every release, and ship your own agents.';

// Permission bits, see https://discord.com/developers/docs/topics/permissions
const PERMISSIONS = {
  ADMINISTRATOR: 1n << 3n,
  KICK_MEMBERS: 1n << 1n,
  BAN_MEMBERS: 1n << 2n,
  MANAGE_CHANNELS: 1n << 4n,
  MANAGE_GUILD: 1n << 5n,
  VIEW_AUDIT_LOG: 1n << 7n,
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  EMBED_LINKS: 1n << 14n,
  ATTACH_FILES: 1n << 15n,
  READ_MESSAGE_HISTORY: 1n << 16n,
  MENTION_EVERYONE: 1n << 17n,
  ADD_REACTIONS: 1n << 6n,
  CONNECT: 1n << 20n,
  SPEAK: 1n << 21n,
  MANAGE_ROLES: 1n << 28n,
  MANAGE_WEBHOOKS: 1n << 29n,
  MANAGE_THREADS: 1n << 34n,
  CREATE_PUBLIC_THREADS: 1n << 35n,
  CREATE_PRIVATE_THREADS: 1n << 36n,
  SEND_MESSAGES_IN_THREADS: 1n << 38n,
  MODERATE_MEMBERS: 1n << 40n,
};

const bits = (names = []) => names.reduce((total, name) => total | (PERMISSIONS[name] ?? 0n), 0n).toString();
const CHANNEL_TYPE = { text: 0, voice: 2, announcement: 5 };

const ROLE_PLAN = [
  { name: 'Owner', color: 0xf4c430, hoist: true, permissions: ['ADMINISTRATOR'] },
  { name: 'Admin', color: 0xe74c3c, hoist: true, permissions: ['ADMINISTRATOR'] },
  {
    name: 'Moderator',
    color: 0xe67e22,
    hoist: true,
    permissions: [
      'VIEW_AUDIT_LOG',
      'KICK_MEMBERS',
      'BAN_MEMBERS',
      'MODERATE_MEMBERS',
      'MANAGE_MESSAGES',
      'MANAGE_THREADS',
      'MANAGE_CHANNELS',
      'MANAGE_ROLES',
      'MENTION_EVERYONE',
    ],
  },
  { name: 'Developer', color: 0x3498db, hoist: true, permissions: ['MANAGE_WEBHOOKS'] },
  { name: 'Beta Tester', color: 0x9b59b6, hoist: true, permissions: [] },
  { name: 'Bug Hunter', color: 0x2ecc71, hoist: false, permissions: [] },
  { name: 'Supporter', color: 0x1abc9c, hoist: false, permissions: [] },
  { name: 'Member', color: 0x99aab5, hoist: false, permissions: [] },
  { name: 'Bots', color: 0x95a5a6, hoist: true, permissions: [] },
];

const STAFF_ROLES = ['Owner', 'Admin', 'Moderator'];

const CATEGORY_PLAN = [
  {
    name: 'START HERE',
    channels: [
      { name: 'welcome', topic: 'Welcome to SnapyShock. Start with #rules, then take your roles in #roles.', locked: true },
      { name: 'rules', topic: 'Read before you post. Staff enforces these rules.', locked: true },
      { name: 'announcements', topic: 'Official SnapyShock announcements.', locked: true, announcement: true },
      { name: 'roles', topic: 'Pick the roles you want. Reactions only.', locked: true },
    ],
  },
  {
    name: 'UPDATES',
    channels: [
      { name: 'updates', topic: 'Every SnapyShock release, as it ships.', locked: true, announcement: true },
      { name: 'changelog', topic: 'Detailed changes for each version.', locked: true },
      { name: 'status', topic: 'Server, API and relay status notices.', locked: true },
    ],
  },
  {
    name: 'COMMUNITY',
    channels: [
      { name: 'general', topic: 'Talk about SnapyShock and coding agents.' },
      { name: 'introductions', topic: 'Say hi and tell us what you build.' },
      { name: 'showcase', topic: 'Show what you made with SnapyShock.' },
    ],
  },
  {
    name: 'SUPPORT',
    channels: [
      { name: 'support', topic: 'Ask for help. Include your version and the exact error.', slowmode: 10 },
      { name: 'bug-reports', topic: 'One bug per message: steps, expected, actual, logs.', slowmode: 30 },
      { name: 'feature-requests', topic: 'Describe the problem first, then the change.' },
    ],
  },
  {
    name: 'DEVELOPMENT',
    channels: [
      { name: 'dev-talk', topic: 'Architecture, providers, UI and SDK work.' },
      { name: 'pull-requests', topic: 'Open pull requests and review talk.' },
    ],
  },
  {
    name: 'STAFF',
    staffOnly: true,
    channels: [
      { name: 'staff-chat', topic: 'Staff talk. Nothing here leaves this channel.' },
      { name: 'mod-log', topic: 'Moderation actions and reports.', locked: true },
    ],
  },
  {
    name: 'VOICE',
    channels: [
      { name: 'General', type: 'voice' },
      { name: 'Dev Room', type: 'voice' },
    ],
  },
];

// Command-line-argument sanity checks before any network call.
if (!GUILD_ID || !/^\d{15,25}$/.test(GUILD_ID)) {
  console.error('Missing or malformed guild id. Pass --guild <id> or set DISCORD_GUILD_ID.');
  process.exit(2);
}

const extractToken = (raw) => {
  // An RTF file wraps the token in control words and braces; a plain file does not.
  const text = raw
    .replace(/\\par[d]?/gi, '\n')
    .replace(/\\'([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\[a-z]+-?\d* ?/gi, ' ')
    .replace(/[{}]/g, ' ');
  const match = /[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{25,}/.exec(text);
  return match?.[0];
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

const request = async (method, path, body) => {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bot ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = redact(await response.text()).slice(0, 400);
    throw new Error(`${method} ${path} answered ${response.status}: ${detail}`);
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
};

const overwrites = (channel, category, roleIds) => {
  const list = [];
  const denySend = ['SEND_MESSAGES', 'SEND_MESSAGES_IN_THREADS', 'CREATE_PUBLIC_THREADS', 'CREATE_PRIVATE_THREADS'];
  if (category.staffOnly) {
    list.push({ id: GUILD_ID, type: 0, allow: '0', deny: bits(['VIEW_CHANNEL']) });
    for (const name of STAFF_ROLES) {
      list.push({ id: roleIds[name], type: 0, allow: bits(['VIEW_CHANNEL', 'SEND_MESSAGES']), deny: '0' });
    }
    return list;
  }
  if (channel.locked) {
    list.push({ id: GUILD_ID, type: 0, allow: '0', deny: bits(denySend) });
    for (const name of STAFF_ROLES) {
      list.push({ id: roleIds[name], type: 0, allow: bits(['SEND_MESSAGES']), deny: '0' });
    }
  }
  return list;
};

const main = async () => {
  const me = await request('GET', '/users/@me');
  const guild = await request('GET', `/guilds/${GUILD_ID}`);
  console.log(`Bot: ${me.username} (${me.id})`);
  console.log(`Guild: ${guild.name} (${guild.id})`);
  if (DRY_RUN) console.log('Dry run: nothing is written.');

  if (DESCRIPTION && DESCRIPTION !== guild.description) {
    if (DRY_RUN) {
      console.log('Would set the guild description.');
    } else {
      await request('PATCH', `/guilds/${GUILD_ID}`, { description: DESCRIPTION });
      console.log('Set the guild description.');
    }
  }

  if (RENAME && RENAME !== guild.name) {
    if (DRY_RUN) {
      console.log(`Would rename the guild to ${RENAME}.`);
    } else {
      await request('PATCH', `/guilds/${GUILD_ID}`, { name: RENAME });
      console.log(`Renamed the guild to ${RENAME}.`);
    }
  }

  const existingRoles = await request('GET', `/guilds/${GUILD_ID}/roles`);
  const roleByLowerName = new Map(existingRoles.map((role) => [role.name.toLowerCase(), role]));
  const roleIds = { Owner: GUILD_ID, Admin: GUILD_ID, Moderator: GUILD_ID };
  const createdRoles = [];
  const skippedRoles = [];

  for (const plan of ROLE_PLAN) {
    const found = roleByLowerName.get(plan.name.toLowerCase());
    if (found) {
      roleIds[plan.name] = found.id;
      skippedRoles.push(plan.name);
      continue;
    }
    if (DRY_RUN) {
      roleIds[plan.name] = 'dry-run';
      createdRoles.push(plan.name);
      continue;
    }
    const created = await request('POST', `/guilds/${GUILD_ID}/roles`, {
      name: plan.name,
      color: plan.color,
      hoist: plan.hoist,
      mentionable: false,
      permissions: bits(plan.permissions),
    });
    roleIds[plan.name] = created.id;
    createdRoles.push(plan.name);
  }

  // The plan roles read top to bottom in the order above. A bot can only place roles under its own
  // top role, so it lifts its own role first. Ties are allowed and harmless, a wrong order is not.
  if (!DRY_RUN) {
    const botRole = existingRoles.find((role) => role.tags?.bot_id === me.id);
    const positions = ROLE_PLAN.map((plan, index) => ({ id: roleIds[plan.name], position: ROLE_PLAN.length - index }));
    if (botRole) positions.push({ id: botRole.id, position: ROLE_PLAN.length + 1 });
    await request('PATCH', `/guilds/${GUILD_ID}/roles`, positions);
  }

  const existingChannels = await request('GET', `/guilds/${GUILD_ID}/channels`);
  const categoryByName = new Map(
    existingChannels.filter((channel) => channel.type === 4).map((channel) => [channel.name.toLowerCase(), channel]),
  );
  const channelKeys = new Set(existingChannels.map((channel) => `${channel.type}:${channel.name.toLowerCase()}`));
  const canAnnounce = (guild.features ?? []).includes('COMMUNITY');
  const createdChannels = [];
  const skippedChannels = [];

  for (const categoryPlan of CATEGORY_PLAN) {
    let category = categoryByName.get(categoryPlan.name.toLowerCase());
    if (!category) {
      if (DRY_RUN) {
        category = { id: 'dry-run', name: categoryPlan.name };
      } else {
        category = await request('POST', `/guilds/${GUILD_ID}/channels`, {
          name: categoryPlan.name,
          type: 4,
          permission_overwrites: [],
        });
      }
      createdChannels.push(categoryPlan.name);
    } else {
      skippedChannels.push(categoryPlan.name);
    }

    for (const channelPlan of categoryPlan.channels) {
      const type = CHANNEL_TYPE[channelPlan.announcement && canAnnounce ? 'announcement' : (channelPlan.type ?? 'text')];
      const key = `${type}:${channelPlan.name.toLowerCase()}`;
      if (channelKeys.has(key)) {
        skippedChannels.push(channelPlan.name);
        continue;
      }
      if (DRY_RUN) {
        createdChannels.push(`#${channelPlan.name}`);
        channelKeys.add(key);
        continue;
      }
      const body = {
        name: channelPlan.name,
        type,
        parent_id: category.id,
        permission_overwrites: overwrites(channelPlan, categoryPlan, roleIds),
      };
      if (channelPlan.topic) body.topic = channelPlan.topic;
      if (channelPlan.slowmode) body.rate_limit_per_user = channelPlan.slowmode;
      await request('POST', `/guilds/${GUILD_ID}/channels`, body);
      createdChannels.push(`#${channelPlan.name}`);
      channelKeys.add(key);
    }
  }

  const currentChannels = DRY_RUN ? existingChannels : await request('GET', `/guilds/${GUILD_ID}/channels`);
  // Voice channels share names with text channels, so the lookup keeps only text and announcement channels.
  const idByName = new Map(
    currentChannels
      .filter((channel) => channel.type === 0 || channel.type === 5)
      .map((channel) => [channel.name.toLowerCase(), channel.id]),
  );

  // A Community guild shows its rules channel to every member before they join.
  // Discord gates public_updates_channel_id behind Discoverable, so the script leaves it to the client.
  if (canAnnounce && !DRY_RUN) {
    const rulesId = idByName.get('rules');
    if (rulesId && guild.rules_channel_id !== rulesId) {
      await request('PATCH', `/guilds/${GUILD_ID}`, { rules_channel_id: rulesId });
      console.log('Set the rules channel.');
    }
  }

  // Onboarding asks a new member what they want, then gives the answers their channels and roles.
  // Discord only enables it with at least 7 default channels, 5 of them writable by @everyone.
  const publicChannels = [
    'welcome', 'rules', 'announcements', 'roles', 'updates', 'changelog', 'status',
    'general', 'introductions', 'showcase', 'support', 'bug-reports', 'feature-requests',
    'dev-talk', 'pull-requests',
  ]
    .map((name) => idByName.get(name))
    .filter(Boolean);
  const option = (title, description, emoji, channels, roles) => ({
    title,
    description,
    emoji_name: emoji,
    channel_ids: channels.map((name) => idByName.get(name)).filter(Boolean),
    role_ids: roles.map((name) => roleIds[name]).filter((id) => id && id !== GUILD_ID),
  });
  const prompts = [
    {
      title: 'What do you want to do in this community?',
      type: 0,
      single_select: false,
      required: true,
      in_onboarding: true,
      options: [
        option('Get help', 'Ask about setup, errors and agents', '💬', ['support', 'bug-reports'], ['Member']),
        option('Follow updates', 'Release notes and status notices', '📣', ['updates', 'changelog', 'status'], ['Member']),
        option('Build with us', 'Talk code, UI and SDK', '🛠️', ['dev-talk', 'pull-requests'], ['Member', 'Developer']),
        option('Hang out', 'Chat and show your work', '🎉', ['general', 'introductions', 'showcase'], ['Member']),
      ],
    },
    {
      title: 'Which role fits you?',
      type: 0,
      single_select: false,
      required: false,
      in_onboarding: true,
      options: [
        option('Beta Tester', 'Try early builds', '🧪', ['updates'], ['Beta Tester']),
        option('Bug Hunter', 'Report and confirm bugs', '🐛', ['bug-reports'], ['Bug Hunter']),
        option('Supporter', 'Help other members', '💙', ['support'], ['Supporter']),
      ],
    },
  ];
  if (canAnnounce) {
    if (DRY_RUN) {
      console.log('Would enable onboarding with 2 prompts and 7 options.');
    } else {
      // Discord wants a snowflake id on every prompt and option, even a new one.
      const before = await request('GET', `/guilds/${GUILD_ID}/onboarding`);
      const snowflake = () => ((BigInt(Date.now()) - 1420070400000n) << 22n).toString();
      prompts.forEach((prompt, index) => {
        prompt.id = before.prompts?.[index]?.id ?? snowflake();
        for (const answer of prompt.options) answer.id = snowflake();
      });
      await request('PUT', `/guilds/${GUILD_ID}/onboarding`, {
        prompts,
        default_channel_ids: publicChannels,
        enabled: true,
        mode: 0,
      });
      const onboarding = await request('GET', `/guilds/${GUILD_ID}/onboarding`);
      const options = (onboarding.prompts ?? []).reduce((total, prompt) => total + prompt.options.length, 0);
      console.log(`Onboarding ${onboarding.enabled ? 'enabled' : 'off'}: ${onboarding.prompts?.length ?? 0} prompts, ${options} options.`);
    }
  }

  console.log(`Roles created: ${createdRoles.length ? createdRoles.join(', ') : 'none'}`);
  console.log(`Roles kept: ${skippedRoles.length ? skippedRoles.join(', ') : 'none'}`);
  console.log(`Channels created: ${createdChannels.length ? createdChannels.join(', ') : 'none'}`);
  console.log(`Channels kept: ${skippedChannels.length ? skippedChannels.join(', ') : 'none'}`);
  if (!canAnnounce) console.log('Announcement channels were created as text channels: the guild has no COMMUNITY feature yet.');
  console.log(DRY_RUN ? 'Dry run finished.' : 'Server setup finished.');
};

main().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : error));
  process.exit(1);
});
