const user = (required = true) => ({ type: 6, name: "user", description: "Member", required });
const reason = { type: 3, name: "reason", description: "Why", max_length: 400 };
const int = (name: string, description: string, min: number, max: number) => ({ type: 4, name, description, required: true, min_value: min, max_value: max });
const roleOpt = (name: string, description: string) => ({ type: 8, name, description, required: true });
const sub = (name: string, description: string, options: Opt[] = []) => ({ type: 1, name, description, options });
const textChannel = (required: boolean) => ({ type: 7, name: "channel", description: "Text channel", required, channel_types: [0] });

export interface Opt { type: number; name: string; description: string; required?: boolean; options?: Opt[]; [key: string]: unknown }
export interface Command { name: string; description: string; module: string; example: string; options: Opt[] }

const cmd = (module: string, name: string, description: string, example: string, options: Opt[] = []): Command =>
  ({ module, name, description, example, options });

/** Every command, with what the b! help menus need. */
export const catalog: Command[] = [
  cmd("Moderation", "ban", "Bans a member.", "@User Spamming", [user(), reason, { type: 4, name: "delete_days", description: "Delete their messages from the last N days", min_value: 0, max_value: 7 }]),
  cmd("Moderation", "unban", "Unbans a user.", "123456789012345678", [{ type: 3, name: "user_id", description: "User ID", required: true, min_length: 17, max_length: 20 }, reason]),
  cmd("Moderation", "kick", "Kicks a member.", "@User", [user(), reason]),
  cmd("Moderation", "timeout", "Times out a member.", "@User 10", [user(), int("minutes", "Length in minutes (max 28 days)", 1, 40320), reason]),
  cmd("Moderation", "untimeout", "Removes a member's timeout.", "@User", [user(), reason]),
  cmd("Moderation", "warn", "Warns a member.", "@User Be nice", [user(), reason]),
  cmd("Moderation", "warnings", "Displays all logged warnings of a member.", "@User", [user()]),
  cmd("Moderation", "clearwarnings", "Clears a member's warnings.", "@User", [user()]),
  cmd("Moderation", "modstats", "Shows how many actions a moderator has taken.", "@Moderator", [user()]),
  cmd("Moderation", "purge", "Deletes recent messages in this channel.", "20", [int("amount", "How many", 1, 100), reason]),
  cmd("Moderation", "slowmode", "Sets slowmode in this channel. 0 turns it off.", "10", [int("seconds", "0 turns it off", 0, 21600)]),
  cmd("Moderation", "lock", "Stops members talking in this channel.", "", [reason]),
  cmd("Moderation", "unlock", "Lets members talk in this channel again.", "", [reason]),
  cmd("Moderation", "revert-case", "Undoes a moderation case and deletes it.", "02d4f3d5", [{ type: 3, name: "case_id", description: "Case ID", required: true, max_length: 12 }]),
  cmd("Moderation", "modlog", "Chooses where moderation actions are logged.", "#mod-log", [textChannel(true)]),
  cmd("Moderation", "warnexpiry", "Sets how many days warnings last. 0 means forever.", "30", [int("days", "Days (0 = never expire)", 0, 365)]),
  cmd("Moderation", "automod", "Turns the built-in AutoMod protection on or off.", "on block", [
    { type: 3, name: "state", description: "On or off", required: true, choices: ["on", "off"].map((c) => ({ name: c, value: c })) },
    { type: 3, name: "swearing", description: "Swearing at other people (default: block)", choices: ["allow", "block"].map((c) => ({ name: c, value: c })) },
  ]),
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
  cmd("Leveling", "levels", "Leveling settings.", "setxp @User 500", [
    sub("on", "Turn leveling on"), sub("off", "Turn leveling off"),
    sub("channel", "Where level-ups are posted (empty: same channel)", [textChannel(false)]),
    sub("setxp", "Set a member's XP", [user(), int("amount", "Total XP", 0, 10_000_000)]),
  ]),
  cmd("Leveling", "levelrole", "Roles given at levels.", "add 5 @Regular", [
    sub("add", "Give a role at a level", [int("level", "Level", 1, 200), { type: 8, name: "role", description: "Role", required: true }]),
    sub("remove", "Remove a level's role", [int("level", "Level", 1, 200)]),
    sub("list", "Show level roles"),
  ]),
  cmd("General", "help", "Lists the commands, or explains one.", "warnings", [{ type: 3, name: "command", description: "Command name" }]),
];

// No default_member_permissions: Discord would hide commands from the owner. The bot checks permissions itself.
// Help exists only as b!help.
export const commands = catalog.filter((c) => c.name !== "help")
  .map((c) => ({ name: c.name, description: c.description.slice(0, 100), options: c.options, contexts: [0] }));
