// No default_member_permissions: Discord would hide commands from the owner. The bot checks permissions itself.
const cmd = (name: string, description: string, options: object[] = []) => ({ name, description, options, contexts: [0] });

const user = (required = true) => ({ type: 6, name: "user", description: "Member", required });
const reason = { type: 3, name: "reason", description: "Why", max_length: 400 };
const int = (name: string, description: string, min: number, max: number) => ({ type: 4, name, description, required: true, min_value: min, max_value: max });
const sub = (name: string, description: string, options: object[] = []) => ({ type: 1, name, description, options });
const textChannel = (required: boolean) => ({ type: 7, name: "channel", description: "Text channel", required, channel_types: [0] });

export const commands = [
  cmd("ban", "Ban a member", [user(), reason, { type: 4, name: "delete_days", description: "Delete their messages from the last N days", min_value: 0, max_value: 7 }]),
  cmd("unban", "Unban a user", [{ type: 3, name: "user_id", description: "User ID", required: true, min_length: 17, max_length: 20 }, reason]),
  cmd("kick", "Kick a member", [user(), reason]),
  cmd("timeout", "Time out a member", [user(), int("minutes", "Length in minutes (max 28 days)", 1, 40320), reason]),
  cmd("untimeout", "Remove a timeout", [user(), reason]),
  cmd("warn", "Warn a member", [user(), reason]),
  cmd("warnings", "Show a member's warnings", [user()]),
  cmd("clearwarnings", "Clear a member's warnings", [user()]),
  cmd("purge", "Delete recent messages here", [int("amount", "How many", 1, 100), reason]),
  cmd("slowmode", "Set slowmode here", [int("seconds", "0 turns it off", 0, 21600)]),
  cmd("lock", "Stop members talking here", [reason]),
  cmd("unlock", "Let members talk here again", [reason]),
  cmd("revert-case", "Undo a moderation case and delete it", [{ type: 4, name: "case_id", description: "Case number", required: true, min_value: 1 }]),
  cmd("modlog", "Choose where moderation actions are logged", [textChannel(true)]),
  cmd("rank", "Show a member's level", [user(false)]),
  cmd("leaderboard", "Top 10 by XP"),
  cmd("levels", "Leveling settings", [
    sub("on", "Turn leveling on"), sub("off", "Turn leveling off"),
    sub("channel", "Where level-ups are posted (empty: same channel)", [textChannel(false)]),
    sub("setxp", "Set a member's XP", [user(), int("amount", "Total XP", 0, 10_000_000)]),
  ]),
  cmd("levelrole", "Roles given at levels", [
    sub("add", "Give a role at a level", [int("level", "Level", 1, 200), { type: 8, name: "role", description: "Role", required: true }]),
    sub("remove", "Remove a level's role", [int("level", "Level", 1, 200)]),
    sub("list", "Show level roles"),
  ]),
  cmd("help", "List the commands"),
];
