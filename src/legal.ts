/** The terms and privacy policy. Keep them true: when the bot starts keeping something new, say so here. */
import { page, TOS_URL, POLICY_URL, COMMANDS_URL } from "./theme.ts";

const UPDATED = "2 January 2027";
const CONTACT = "send a direct message to <b>bluzor.</b> on Discord";

const list = (...items: string[]) => `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>`;
const section = (title: string, body: string) => `<h2>${title}</h2><section class="panel prose">${body}</section>`;

export const privacyPage = () => page("Privacy policy", `<p>Last updated: ${UPDATED}. This covers the Discord bot, its web dashboard and these web pages. <a href="${TOS_URL}">Terms of service</a></p>
${section("What the bot reads", `<p>In channels it can see, the bot receives messages, edits, deletions, reactions, member joins, voice channel changes and the server's audit log. It uses them for server logs, XP, commands, autoresponders, honeypot channels, starboards, giveaway requirements and <b>/snipe</b>.</p>`)}
${section("What is stored", `<p>Data is stored with Discord IDs for the member, server, channel or role it belongs to.</p>${list(
  "<b>Server settings:</b> everything set up with commands or the dashboard, such as log channels, welcome messages, custom embeds, autoresponders, giveaway templates, roles, XP boosts, blacklists and the bot's colour.",
  "<b>Moderation:</b> cases with the action, reason, moderator and time, warnings, and for jailed members their previous roles.",
  "<b>Leveling:</b> each member's XP and when they last earned it.",
  "<b>Giveaways:</b> entries, winners, and a count of each member's messages today (a number, not the messages).",
  "<b>Applications:</b> your answers, the decision and who made it.",
  "<b>Roblox verification:</b> your Roblox user ID and username. Your display name is used for your nickname. The bot never sees your Roblox password, and the sign-in token is not stored.",
  "<b>Reminders:</b> the name you give it, when it is due and the channel you set it in, until 24 hours after it is sent.",
  "<b>AFK:</b> your reason and when you left, plus messages people leave for you (with their ID, username and server), until you send a message again.",
  "<b>Anti-raid:</b> where a server switches it on, the IDs and join times of newcomers for a few minutes, to spot floods of joins.",
  "<b>Staff notes:</b> what a server's staff write about a member, who wrote it and when.",
  "<b>Sticky roles:</b> where a server switches it on, which roles each member has, so they can be given back.",
  "<b>Sticky messages:</b> the text a server set.",
  "<b>Ban appeals:</b> your Discord ID, your answers, the decision and who made it. Your answers and username are posted to the server's staff.",
  "<b>Lockdowns:</b> the channel permissions as they were, until the lockdown ends.",
  "<b>Ratings:</b> the score and feedback you send with <b>/rate</b>. These also go to the bot's owner.",
  "<b>Dashboard:</b> if you sign in with Discord, your ID, username and the names, icons and IDs of the servers you can manage.",
)}`)}
${section("How long it is kept", list(
  "Message text and image links: up to 6 hours, so moderators can see what was just deleted or edited. Something deleted, edited or unreacted can be shown with <b>/snipe</b> for up to 1 hour.",
  "In servers that log deleted or edited messages: message text, author and attachment links for up to 24 hours. The log itself, including deleted images, is posted in a channel the server chooses and stays there until the server removes it.",
  "Who is in which voice channel: only while they are in it.",
  "Unfinished Roblox sign-ins: 10 minutes. Dashboard sign-ins: 1 day.",
  "Ended giveaways: about 30 days, so winners can be rerolled.",
  "Application answers: until the server deletes that application.",
  "Technical error logs: a few days.",
  "Settings, moderation cases, XP, verification links and ratings: until they are removed with a command or you ask for deletion. Removing the bot from a server does not erase them by itself.",
))}
${section("Where it goes", `<p>Some content is shown in the server because a feature does that: moderation logs, server logs, starboard copies, application reviews, honeypot logs and welcome messages.</p><p>The bot runs on <b>Discord</b> and is hosted on <b>Cloudflare</b>, which stores the data. <b>Roblox</b> handles verification sign-in. GIFs come from <b>KLIPY</b> or <b>Cataas</b>, which are not sent anything about you. Pages on bluzor.dev pass through <b>Vercel</b>, and load their fonts from <b>Google Fonts</b>.</p><p>Data is not sold, and is not used for advertising or to train AI models.</p>`)}
${section("Cookies", `<p>The dashboard uses two cookies that are needed to sign you in: one during sign-in, and one that keeps you signed in for up to 1 day. There are no tracking or advertising cookies.</p>`)}
${section("Your choices", `<p>Run <b>/unverify</b> to delete your Roblox link in a server, and sign out of the dashboard to end that session. To see, correct or delete other data about you, or to have a server's data erased, ${CONTACT}. A server may need to keep moderation records to enforce its rules.</p>`)}
${section("Changes and contact", `<p>If this policy changes, the new version appears here with a new date. For any question, ${CONTACT}.</p>`)}`);

export const termsPage = () => page("Terms of service", `<p>Last updated: ${UPDATED}. By adding or using this bot or its dashboard you agree to these terms and the <a href="${POLICY_URL}">privacy policy</a>.</p>
${section("Who can use it", `<p>You must be old enough to use Discord where you live, and follow Discord's Terms and Community Guidelines. Verification also requires following Roblox's rules.</p>`)}
${section("Your part", list(
  "Only link a Roblox account that is yours.",
  "Don't abuse, overload, attack or try to break the bot or its pages.",
  "Don't use it to harass people, send spam, or post illegal or harmful content through its messages, embeds, images, giveaways or applications.",
  "Don't cheat XP or giveaways with alternate accounts or automated messages.",
))}
${section("Server admins", list(
  "You decide how moderation, automod, honeypots, jail, roles, applications and other features are used, and you are responsible for that.",
  "Honeypot channels act on <b>anyone</b> who posts in them, including moderators. Warn your members.",
  "<b>/snipe</b> shows recently deleted and edited messages to moderators. Tell your members if you use it.",
  "Giveaway prizes are given by the people hosting them, not by the bot or its owner.",
  "Check what your settings and role permissions allow before turning features on.",
))}
${section("The bot's owner", `<p>The bot's owner can run its commands, including moderation and setup commands, in any server it is in, for support and safety. The owner may also stop providing the bot to people or servers that break these terms.</p>`)}
${section("The service", `<p>The bot is free and provided as it is. There is no guarantee that it will always be available, work without mistakes or keep your data, and features can change or stop at any time. As far as the law allows, the owner is not liable for loss or damage from using it. The bot is not affiliated with or endorsed by Discord or Roblox.</p>`)}
${section("Changes and contact", `<p>If these terms change, the new version appears here with a new date; using the bot afterwards means you accept it. To ask a question or report a problem, ${CONTACT}. <a href="${COMMANDS_URL}">All commands</a></p>`)}`);
