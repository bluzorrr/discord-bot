const user = (required = true) => ({ type: 6, name: "user", description: "Member", required });
const reason = { type: 3, name: "reason", description: "Why", max_length: 400 };
const int = (name: string, description: string, min: number, max: number) => ({ type: 4, name, description, required: true, min_value: min, max_value: max });
const roleOpt = (name: string, description: string) => ({ type: 8, name, description, required: true });
const appName = (autocomplete: boolean) => ({ type: 3, name: "name", description: "The application's name", required: true, max_length: 32, ...(autocomplete && { autocomplete: true }) });
const sub = (name: string, description: string, options: Opt[] = []) => ({ type: 1, name, description, options });
const onOff = (name: string, description: string) => ({ type: 3, name, description, choices: ["on", "off"].map((c) => ({ name: c, value: c })) });
const giveawayOpt = { type: 3, name: "giveaway", description: "Start typing to see the list", required: true, autocomplete: true };
const embedName = { type: 3, name: "name", description: "Embed name", required: true, autocomplete: true };
const textChannel = (required: boolean) => ({ type: 7, name: "channel", description: "Text channel", required, channel_types: [0] });

const starChannel = { type: 7, name: "channel", description: "Channel or category", required: true, channel_types: [0, 2, 4, 5, 15] };

const blockChannel = { type: 7, name: "channel", description: "Channel", channel_types: [0, 2, 5] };
const area = (required: boolean) => ({ type: 3, name: "area", description: "Which part of the bot", required, choices: ["giveaways", "leveling", "applications"].map((c) => ({ name: c, value: c })) });
const blockOpts = [area(true), { type: 6, name: "user", description: "Member" }, { type: 8, name: "role", description: "Role" }, blockChannel];

const multiplier = { type: 3, name: "multiplier", description: "How much more XP (off removes it)", required: true, choices: [{ name: "off", value: "1" }, ...["1.25", "1.5", "2", "3", "5"].map((c) => ({ name: `${c}x`, value: c }))] };

export interface Opt { type: number; name: string; description: string; required?: boolean; options?: Opt[]; [key: string]: unknown }
export interface Command { name: string; description: string; module: string; example: string; options: Opt[]; usage?: string[] }

const cmd = (module: string, name: string, description: string, example: string, options: Opt[] = []): Command =>
  ({ module, name, description, example, options });

/** Every command, with what the b! help menus need. */
export const catalog: Command[] = [
  cmd("Moderation", "ban", "Bans a member.", "@User Spamming", [user(), reason, { type: 4, name: "delete_days", description: "Delete their messages from the last N days", min_value: 0, max_value: 7 }]),
  cmd("Moderation", "unban", "Unbans a user.", "123456789012345678", [{ type: 3, name: "user_id", description: "User ID", required: true, min_length: 17, max_length: 20 }, reason]),
  cmd("Moderation", "kick", "Kicks a member.", "@User", [user(), reason]),
  cmd("Moderation", "timeout", "Times out a member.", "@User 10", [user(), int("minutes", "Length in minutes (max 28 days)", 1, 40320), reason]),
  cmd("Moderation", "untimeout", "Removes a member's timeout.", "@User", [user(), reason]),
  cmd("Moderation", "setnick", "Changes a member's nickname. Use reset to clear it.", "@User Cool Name", [user(), { type: 3, name: "nickname", description: "New nickname, or reset", required: true, max_length: 32 }]),
  cmd("Moderation", "warn", "Warns a member.", "@User Be nice", [user(), reason]),
  cmd("Moderation", "warnings", "Displays all logged warnings of a member.", "@User", [user()]),
  cmd("Moderation", "clearwarnings", "Clears a member's warnings.", "@User", [user()]),
  cmd("Moderation", "modstats", "Shows how many actions a moderator has taken.", "@Moderator", [user()]),
  cmd("Moderation", "purge", "Deletes recent messages in this channel.", "20", [int("amount", "How many", 1, 100), reason]),
  cmd("Moderation", "slowmode", "Sets slowmode in this channel. 0 turns it off.", "10", [int("seconds", "0 turns it off", 0, 21600)]),
  cmd("Moderation", "lock", "Stops members talking in this channel.", "", [reason]),
  cmd("Moderation", "unlock", "Lets members talk in this channel again.", "", [reason]),
  cmd("Moderation", "revert-case", "Undoes a moderation case and deletes it.", "02d4f3d5", [{ type: 3, name: "case_id", description: "Case ID", required: true, max_length: 12 }]),
  cmd("Moderation", "note", "Saves a private staff note about a member.", "@User Asked about rules twice", [user(), { type: 3, name: "text", description: "The note", required: true, max_length: 500 }]),
  cmd("Moderation", "notes", "Shows the staff notes about a member.", "@User", [user()]),
  cmd("Moderation", "lockdown", "Locks or unlocks every public channel (administrators).", "start", [
    sub("start", "Stop members talking everywhere", [{ type: 8, name: "role", description: "Your member role, if channels are only open to it" }, reason]),
    sub("end", "Put channels back how they were"),
  ]),
  cmd("Moderation", "view", "Looks things up, such as a moderation case.", "case 02d4f3d5", [sub("case", "Show what a moderation case was", [{ type: 3, name: "case_id", description: "Case ID", required: true, max_length: 12 }])]),
  cmd("Moderation", "modlog", "Chooses where moderation actions are logged.", "#mod-log", [textChannel(true)]),
  cmd("Moderation", "warnexpiry", "Sets how many days warnings last. 0 means forever.", "30", [int("days", "Days (0 = never expire)", 0, 365)]),
  cmd("Moderation", "automod", "Turns the built-in AutoMod protection on or off.", "on block", [
    { type: 3, name: "state", description: "On or off", required: true, choices: ["on", "off"].map((c) => ({ name: c, value: c })) },
    { type: 3, name: "swearing", description: "Swearing at other people (default: block)", choices: ["allow", "block"].map((c) => ({ name: c, value: c })) },
  ]),
  cmd("Roles", "createrole", "Makes a new role with no permissions.", "Members #3fbfbb", [
    { type: 3, name: "name", description: "Role name", required: true, max_length: 100 },
    { type: 3, name: "color", description: "Hex colour, like #3fbfbb", max_length: 7 },
    onOff("hoist", "Show its members separately"),
    onOff("mentionable", "Let anyone mention it"),
  ]),
  cmd("Roles", "deleterole", "Deletes a role from the server.", "@Role", [roleOpt("role", "Role")]),
  cmd("Roles", "addrole", "Gives a member a role.", "@User @Role", [user(), roleOpt("role", "Role")]),
  cmd("Roles", "delrole", "Removes a role from a member.", "@User @Role", [user(), roleOpt("role", "Role")]),
  cmd("Roles", "moverole", "Moves a role above or below another role.", "@Role above @Other", [
    roleOpt("role", "Role to move"),
    { type: 3, name: "where", description: "Above or below", required: true, choices: ["above", "below"].map((c) => ({ name: c, value: c })) },
    roleOpt("other", "The role to move it next to"),
  ]),
  cmd("Roles", "roleall", "Gives a role to every member.", "@Role", [roleOpt("role", "Role")]),
  cmd("Roles", "rolebots", "Gives a role to every bot.", "@Role", [roleOpt("role", "Role")]),
  cmd("Leveling", "rank", "Shows a member's level.", "@User", [user(false)]),
  cmd("Leveling", "leaderboard", "Shows the members with the most XP.", ""),
  cmd("Leveling", "levels", "Leveling settings.", "on", [
    sub("on", "Turn leveling on"), sub("off", "Turn leveling off"),
    sub("channel", "Where level-ups are posted (empty: same channel)", [textChannel(false)]),
    { type: 2, name: "boost", description: "Extra XP for roles and channels", options: [
      sub("role", "Set a role's XP boost", [roleOpt("role", "Role"), multiplier]),
      sub("channel", "Set a channel's XP boost", [{ ...textChannel(true), channel_types: [0, 2, 5] }, multiplier]),
      sub("list", "Show the XP boosts"),
    ] },
  ]),
  cmd("Leveling", "xp", "Changes members' XP (admins).", "set level @User 5", [
    sub("add", "Give a member XP", [user(), int("amount", "How much XP", 1, 10_000_000)]),
    sub("remove", "Take XP from a member", [user(), int("amount", "How much XP", 1, 10_000_000)]),
    { type: 2, name: "set", description: "Set a member's level", options: [sub("level", "Put a member at a level", [user(), int("level", "Level", 0, 200)])] },
    { type: 2, name: "reset", description: "Reset XP", options: [sub("server", "Wipe everyone's XP in this server")] },
  ]),
  cmd("Leveling", "levelrole", "Roles given at levels.", "add 5 @Regular", [
    sub("add", "Give a role at a level", [int("level", "Level", 1, 200), { type: 8, name: "role", description: "Role", required: true }]),
    sub("remove", "Remove a level's role", [int("level", "Level", 1, 200)]),
    sub("list", "Show level roles"),
  ]),
  {
    ...cmd("Giveaways", "gw", "Runs giveaways.", "create 2h 1 Nitro", [
      sub("create", "Set up a giveaway and preview it", [
        { type: 3, name: "prize", description: "What can be won", required: true, max_length: 200 },
        int("winners", "How many winners", 1, 20),
        { type: 3, name: "duration", description: "Like 10m, 2h, 3d or 1d12h", required: true, max_length: 20 },
        { ...textChannel(false), channel_types: [0, 5] },
        onOff("role_entries", "Give some roles extra entries"),
        { type: 6, name: "host", description: "Who is hosting (default: you)" },
        { type: 8, name: "required_role", description: "Role needed to enter" },
        { type: 8, name: "bypass_role", description: "Role that skips the requirements" },
        { type: 8, name: "winner_role", description: "Role given to winners" },
        onOff("require_server_tag", "Entrants must wear this server's tag"),
        { type: 11, name: "thumbnail", description: "Small picture on the giveaway" },
        onOff("dm_winner", "DM the winners"),
        onOff("dm_hoster", "DM you when it ends"),
        { type: 4, name: "daily_messages", description: "Messages needed today to enter", min_value: 1, max_value: 1000 },
      ]),
      sub("template", "Start from a template saved in the dashboard", [
        { type: 3, name: "name", description: "Template name", required: true, autocomplete: true },
        { type: 3, name: "prize", description: "Use a different prize", max_length: 200 },
        { ...textChannel(false), channel_types: [0, 5] },
      ]),
      sub("delete", "Delete an active giveaway", [giveawayOpt]),
      sub("reroll", "Pick new winners for an ended giveaway", [giveawayOpt, { type: 4, name: "winners", description: "How many new winners (default 1)", min_value: 1, max_value: 20 }]),
      sub("blacklist", "Ban or unban a user, role or channel from giveaways", [
        { type: 6, name: "user", description: "User" }, { type: 8, name: "role", description: "Role" },
        blockChannel,
      ]),
      sub("blacklists", "Show the giveaway blacklist"),
      { type: 2, name: "host", description: "Who can host giveaways", options: [sub("role", "Add or remove a host role", [roleOpt("role", "Role")])] },
    ]),
    // b! takes these in a different order from the slash command.
    usage: ["gw create [#channel] <duration> <winners> <prize>", "gw template <name>", "gw delete <id>", "gw reroll <id> [winners]", "gw host role <role>", "gw blacklist <user, role or channel>", "gw blacklists"],
  },
  cmd("Verification", "verify", "Link your Roblox account.", ""),
  cmd("Verification", "unverify", "Unlink your Roblox account.", ""),
  cmd("Verification", "verifysetup", "Choose what verified members get.", "", [roleOpt("role", "Role for verified members"), onOff("nickname", "Nickname them Display [@Username] (default on)"), { ...textChannel(false), description: "Post the verification message here", channel_types: [0, 5] }]),
  cmd("Moderation", "honeypot", "Sets up channels that catch spam bots.", "setup", [
    sub("setup", "Open the honeypot menu"),
    sub("disable", "Turn a honeypot off", [{ ...textChannel(true), channel_types: [0, 5] }]),
  ]),
  cmd("Applications", "application", "Sets up applications members can fill in.", "create staff", [
    sub("create", "Make a new application", [appName(false)]),
    sub("edit", "Change its questions and settings", [appName(true)]),
    sub("open", "Start taking applications", [appName(true)]),
    sub("close", "Stop taking applications", [appName(true)]),
    sub("delete", "Delete it and its records", [appName(true)]),
    sub("list", "Show the applications"),
  ]),
  cmd("Messages", "embed", "Makes and edits your own embeds.", "create welcome", [
    sub("create", "Make a new embed", [{ type: 3, name: "name", description: "A short name, without spaces", required: true, max_length: 32 }]),
    sub("show", "Preview an embed", [embedName]),
    sub("list", "List your embeds"),
    sub("delete", "Delete an embed", [embedName]),
    { type: 2, name: "edit", description: "Change an embed", options: [
      sub("all", "Preview and edit everything in one place", [embedName]),
      ...["title", "description", "author", "footer", "color", "thumbnail", "image"].map((f) => sub(f, `Edit the embed ${f}`, [embedName])),
      sub("timestamp", "Show the time on the embed", [embedName, { ...onOff("state", "On or off"), required: true }]),
    ] },
  ]),
  cmd("Moderation", "history", "Shows the server's recent moderation cases.", "daily", [sub("daily", "Cases from the last 24 hours"), sub("weekly", "Cases from the last 7 days")]),
  cmd("Moderation", "snipe", "Shows what was just deleted, edited or unreacted here.", "message", [
    sub("message", "The last deleted message"), sub("edit", "The last edited message"), sub("reaction", "The last removed reaction"),
  ]),
  cmd("Moderation", "jail", "Locks a member into the jail channel.", "add @User Spamming", [
    sub("add", "Jail a member", [user(), reason]),
    sub("remove", "Unjail a member", [user(), reason]),
    sub("list", "View all jailed members"),
    sub("setup", "Create or refresh the jail role and channel", [{ ...roleOpt("role", "Use this role instead of a new one"), required: false }, textChannel(false)]),
  ]),
  cmd("Community", "autoresponder", "Makes me answer words or phrases.", "add hello Hi {user}!", [
    sub("add", "Add or change an automatic reply", [
      { type: 3, name: "trigger", description: "Word or phrase to watch for", required: true, max_length: 100 },
      { type: 3, name: "response", description: "What I answer (variables and {embed:name} work)", required: true, max_length: 1500 },
      { type: 3, name: "match", description: "When to answer", choices: [{ name: "as a whole word, anywhere", value: "contains" }, { name: "even inside other words (hi in ihi)", value: "inside" }, { name: "the whole message", value: "exact" }, { name: "start of the message", value: "starts" }] },
    ]),
    sub("remove", "Remove an automatic reply", [{ type: 3, name: "trigger", description: "Which one", required: true, autocomplete: true }]),
    sub("list", "Show the automatic replies"),
  ]),
  cmd("Community", "starboard", "Copies popular messages to a channel.", "setup #starboard", [
    sub("setup", "Turn the starboard on or change it", [
      textChannel(true),
      { type: 4, name: "needed", description: "Reactions needed (default 3)", min_value: 1, max_value: 100 },
      { type: 3, name: "emoji", description: "Which emoji (default ⭐)", max_length: 60 },
    ]),
    sub("disable", "Turn the starboard off"),
    sub("allow", "Let a channel or category reach the starboard", [starChannel]),
    sub("remove", "Take a channel or category off the allowed list", [starChannel]),
    sub("channels", "Show which channels can reach the starboard"),
  ]),
  cmd("Messages", "set", "Sets up welcome and boost messages, and my colour.", "greet channel #welcome", [
    ...(["greet", "boost"] as const).map((kind) => ({ type: 2, name: kind, description: kind === "greet" ? "Welcome messages" : "Boost messages", options: [
      sub("channel", `Where ${kind === "greet" ? "welcome" : "boost"} messages go`, [textChannel(true)]),
      sub("message", `What ${kind === "greet" ? "welcome" : "boost"} messages say`, [{ type: 3, name: "message", description: "Leave empty to write it in a box", max_length: 2000 }]),
    ] })),
    { type: 2, name: "custom", description: "Customize me", options: [sub("embedcolor", "Colour of my command responses", [{ type: 3, name: "color", description: "Hex like #ff0000, or reset", required: true, max_length: 7 }])] },
  ]),
  cmd("Messages", "disable", "Turns off welcome or boost messages.", "greet", [sub("greet", "Stop sending welcome messages"), sub("boost", "Stop sending boost messages")]),
  cmd("Messages", "test", "Sends a test welcome or boost message.", "greet", [sub("greet", "Test the welcome message"), sub("boost", "Test the boost message")]),
  cmd("Messages", "reset", "Deletes all of the server's embeds.", "server embeds", [{ type: 2, name: "server", description: "This server", options: [sub("embeds", "Delete every custom embed")] }]),
  cmd("Messages", "send", "Sends a message as the bot.", "#general Hello", [
    { type: 3, name: "message", description: "What to say", max_length: 2000 },
    { ...embedName, name: "embed", description: "A saved embed to attach", required: false },
    { ...textChannel(false), channel_types: [0, 5] },
  ]),
  cmd("Messages", "variables", "Shows the variables you can use in messages.", ""),
  {
    ...cmd("General", "blacklist", "Shuts members, roles or channels out of giveaways, XP and applications.", "add leveling #spam", [
      sub("add", "Blacklist a member, role or channel", blockOpts),
      sub("remove", "Take one off a blacklist", blockOpts),
      sub("list", "Show the blacklists", [area(false)]),
    ]),
    usage: ["blacklist add <giveaways|leveling|applications> <user, role or channel>", "blacklist remove <area> <user, role or channel>", "blacklist list [area]"],
  },
  cmd("General", "rate", "Rate this bot and leave feedback.", ""),
  { ...cmd("General", "commands", "Shows the commands everyone can use.", ""), usage: ["commands", "cmds"] },
  cmd("General", "imagelink", "Turns an image into a Discord link.", "", [{ type: 11, name: "file", description: "Image", required: true }]),
  cmd("General", "serverinfo", "Shows information about this server.", ""),
  cmd("General", "membercount", "Shows how many members the server has.", ""),
  cmd("General", "userinfo", "Shows information about a member.", "@User", [{ type: 6, name: "user", description: "Who (default: you)" }]),
  cmd("General", "avatar", "Shows someone's avatar.", "@User", [{ type: 6, name: "user", description: "Who (default: you)" }]),
  cmd("General", "gif", "Sends a random funny GIF.", ""),
  cmd("General", "afk", "Says you're away and takes messages for you.", "sleeping", [{ type: 3, name: "reason", description: "Why you're away", max_length: 200 }]),
  cmd("General", "unafk", "Ends your AFK.", ""),
  cmd("General", "remind", "Sends you a DM reminder later.", ""),
  cmd("General", "reminders", "Lists your reminders and removes them.", ""),
  cmd("General", "help", "Lists the commands, or explains one.", "warnings", [{ type: 3, name: "command", description: "Command name" }]),
];

// No default_member_permissions: Discord would hide commands from the owner. The bot checks permissions itself.
// Help exists only as b!help.
// Who sees each staff command in Discord's "/" list: only members with these permissions (administrators always do).
// This only hides them; every command still checks for itself. Server owners can change it under Integrations.
const bit = (n: number) => 1n << BigInt(n);
const [KICK, BAN, ADMIN, CHANNELS, SERVER, MESSAGES, NICKNAMES, ROLES, MODERATE] = [1, 2, 3, 4, 5, 13, 27, 28, 40].map(bit);
const STAFF: [bigint, string[]][] = [
  [BAN, ["ban", "unban"]],
  [KICK, ["kick"]],
  [MODERATE, ["timeout", "untimeout", "warn", "warnings", "clearwarnings", "modstats", "revert-case", "view", "history", "jail", "note", "notes"]],
  [MESSAGES, ["purge", "snipe", "embed", "send", "variables"]],
  [CHANNELS, ["slowmode", "lock", "unlock"]],
  [NICKNAMES, ["setnick"]],
  [ROLES, ["createrole", "deleterole", "addrole", "delrole", "moverole", "roleall", "rolebots"]],
  [SERVER, ["modlog", "warnexpiry", "automod", "levels", "verifysetup", "application", "autoresponder", "starboard", "set", "disable", "test", "reset", "blacklist"]],
  [SERVER | BAN, ["honeypot"]], // both are needed
  [ADMIN, ["xp", "lockdown"]],
];
const visibleTo = new Map(STAFF.flatMap(([needed, names]) => names.map((name) => [name, String(needed)])));

// /gw stays visible because giveaway host roles may be ordinary members, and /levelrole because anyone can list.
export const commands = catalog.filter((c) => c.name !== "help")
  .map((c) => ({ name: c.name, description: c.description.slice(0, 100), options: c.options, contexts: [0], default_member_permissions: visibleTo.get(c.name) }));
