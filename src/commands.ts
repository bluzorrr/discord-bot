import { PERM } from "./discord.ts";

const cmd = (name: string, description: string, perm: bigint | null, options: object[] = []) =>
  ({ name, description, options, contexts: [0], ...(perm !== null && { default_member_permissions: String(perm) }) });

const user = (required = true) => ({ type: 6, name: "user", description: "Member", required });
const reason = { type: 3, name: "reason", description: "Why", max_length: 400 };
const int = (name: string, description: string, min: number, max: number) => ({ type: 4, name, description, required: true, min_value: min, max_value: max });
const sub = (name: string, description: string, options: object[] = []) => ({ type: 1, name, description, options });
const textChannel = (required: boolean) => ({ type: 7, name: "channel", description: "Text channel", required, channel_types: [0] });

export const commands = [
  cmd("ban", "Ban a member", PERM.BAN, [user(), reason, { type: 4, name: "delete_days", description: "Delete their messages from the last N days", min_value: 0, max_value: 7 }]),
  cmd("unban", "Unban a user", PERM.BAN, [{ type: 3, name: "user_id", description: "User ID", required: true, min_length: 17, max_length: 20 }, reason]),
  cmd("kick", "Kick a member", PERM.KICK, [user(), reason]),
  cmd("timeout", "Time out a member", PERM.MODERATE, [user(), int("minutes", "Length in minutes (max 28 days)", 1, 40320), reason]),
  cmd("untimeout", "Remove a timeout", PERM.MODERATE, [user(), reason]),
  cmd("warn", "Warn a member", PERM.MODERATE, [user(), reason]),
  cmd("warnings", "Show a member's warnings", PERM.MODERATE, [user()]),
  cmd("clearwarnings", "Clear a member's warnings", PERM.MODERATE, [user()]),
  cmd("purge", "Delete recent messages here", PERM.MANAGE_MESSAGES, [int("amount", "How many", 1, 100), reason]),
  cmd("slowmode", "Set slowmode here", PERM.MANAGE_CHANNELS, [int("seconds", "0 turns it off", 0, 21600)]),
  cmd("lock", "Stop members talking here", PERM.MANAGE_CHANNELS, [reason]),
  cmd("unlock", "Let members talk here again", PERM.MANAGE_CHANNELS, [reason]),
  cmd("modlog", "Choose where moderation actions are logged", PERM.MANAGE_GUILD, [textChannel(true)]),
  cmd("rank", "Show a member's level", null, [user(false)]),
  cmd("leaderboard", "Top 10 by XP", null),
  cmd("levels", "Leveling settings", PERM.MANAGE_GUILD, [
    sub("on", "Turn leveling on"), sub("off", "Turn leveling off"),
    sub("channel", "Where level-ups are posted (empty: same channel)", [textChannel(false)]),
    sub("setxp", "Set a member's XP", [user(), int("amount", "Total XP", 0, 10_000_000)]),
  ]),
  cmd("levelrole", "Roles given at levels", PERM.MANAGE_GUILD, [
    sub("add", "Give a role at a level", [int("level", "Level", 1, 200), { type: 8, name: "role", description: "Role", required: true }]),
    sub("remove", "Remove a level's role", [int("level", "Level", 1, 200)]),
    sub("list", "Show level roles"),
  ]),
  cmd("help", "List the commands", null),
];
