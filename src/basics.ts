/** /commands, also b!cmds and b!commands: the commands anyone can use, shown only to whoever asked. */
import { COMMANDS_URL } from "./theme.ts";

const TEXT = [
  "`/rank` - shows your rank card in the server's level leaderboard if leveling module is enabled in the server.",
  "`/leaderboard` - shows the server's level leaderboard if the leveling module is enabled in the server.",
  "`/gif` - sends a random gif from Klipy.",
  "`/levelrole list` - shows all roles you can get from levels",
  "`/verify` - sends a message with a button that you can verify your roblox account with.",
  "`/unverify` - unlinks your roblox account.",
  "`/rate` - opens a menu which you can use to rate the bot from 1 to 5.",
  "`/remind` - sets a reminder that DMs you when it's time.",
  "`/reminders` - shows your reminders and lets you remove one.",
  "`/afk` - tells people you're away and takes messages for you.",
  "`/unafk` - ends your AFK. Sending a message does too.",
  "`/serverinfo` - shows the server's channels, owner, and more.",
  "`/membercount` - displays the server's member count.",
  "`/userinfo` - shows when someone joined, their account age and roles.",
  "`/avatar` - shows someone's avatar.",
  "-# These commands can be used by everyone.",
  "",
  `**[Click here to view all of the commands.](${COMMANDS_URL})**`,
].join("\n");

export const basicsReply = (): Response => Response.json({ type: 4, data: {
  flags: 64, allowed_mentions: { parse: [] },
  embeds: [{ title: "Basic Commands", description: TEXT, color: 0x0384fc, timestamp: new Date().toISOString() }],
} });

/** A typed message can't be answered privately, so b! gets a button that can. Only the person who typed it may press it. */
export const basicsButton = (messageId: string) => ({
  content: "",
  components: [{ type: 1, components: [{ type: 2, style: 1, custom_id: "cmds:show", label: "Show commands" }] }],
  message_reference: { message_id: messageId, fail_if_not_exists: false },
  allowed_mentions: { parse: [] },
});
