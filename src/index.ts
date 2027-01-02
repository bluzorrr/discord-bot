import { WorkerEntrypoint } from "cloudflare:workers";
import { type Env, type Interaction, type PrefixMessage, api, reply, verify, embeds, no, someoneElses } from "./discord.ts";
import { moderationCommand, warningsButton, historyButton, isModCommand } from "./moderation.ts";
import { levelingCommand, leaderboardButton, xpButton, gateway } from "./leveling.ts";
import { commands } from "./commands.ts";
import { verifyCommand, signIn, VERIFY_COMMANDS, robloxCallback, robloxConfirm, homePage } from "./verify.ts";
import { privacyPage, termsPage } from "./legal.ts";
import { giveawayCommand, giveawayComponent, giveawayAutocomplete } from "./giveaway.ts";
import { gifCommand } from "./gif.ts";
import { blacklistCommand } from "./blacklist.ts";
import { messageCommand, embedComponent, embedAutocomplete, greetingForm, MESSAGE_COMMANDS } from "./messages.ts";
import { imageLinkCommand } from "./imagelink.ts";
import { infoCommand, recordButton, INFO_COMMANDS } from "./info.ts";
import { runPrefix } from "./prefix.ts";
import { rateForm, rateSubmit } from "./rate.ts";
import { helpPage } from "./helppage.ts";
import { basicsReply } from "./basics.ts";
import { noteCommand, noteButton, NOTE_COMMANDS } from "./notes.ts";
import { lockdownCommand } from "./lockdown.ts";
import { appealPage, appealButton, appealLink } from "./appeals.ts";
import { afkCommand, unafkCommand, noteForm, noteSubmit } from "./afk.ts";
import { remindForm, remindSubmit, remindersCommand, remindersButton } from "./remind.ts";
import { dashboard, sessionFor } from "./dashboard.ts";
import { isOff, OFF_MESSAGE } from "./modules.ts";
import { autoresponderCommand, autoresponderAutocomplete } from "./autoresponder.ts";
import { snipeCommand } from "./snipe.ts";
import { starboardCommand } from "./starboard.ts";
import { jailCommand } from "./jail.ts";
import { applicationCommand, applicationAutocomplete, applicationMenu, applicationEdit, apply, decide } from "./apps.ts";
import { roleMenuSetup, roleMenuPick } from "./rolemenu.ts";
import { honeypotCommand, honeypotForm } from "./honeypot.ts";

export { Gateway } from "./gateway.ts";

/** Reachable only through the SELF binding, never from the internet. */
export class Prefix extends WorkerEntrypoint<Env> {
  run(message: PrefixMessage): Promise<void> {
    return runPrefix(this.env, message);
  }
}

const WEBSITE = "https://bluzor.dev/";

/** Puts the website in the bot's About Me. Bots can't have profile buttons, so a link is what there is. */
async function linkWebsite(env: Env): Promise<void> {
  const { description } = await api<{ description?: string }>(env, "GET", "/applications/@me");
  if (description?.includes("bluzor.dev")) return;
  const next = [description, `🌐 ${WEBSITE}`].filter(Boolean).join("\n\n");
  if (next.length <= 400) await api(env, "PATCH", "/applications/@me", { description: next }); // Discord's limit
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    // Visit /register once after commands change. It only ever sends the fixed list.
    if (req.method === "GET" && url.pathname === "/register") {
      try {
        await api(env, "PUT", `/applications/${env.DISCORD_APPLICATION_ID}/commands`, commands);
        await gateway(env).ensure(true);
        await linkWebsite(env).catch((err) => console.error(err)); // the commands still count if this fails
      } catch (err) {
        console.error(err);
        return new Response("Registration failed. Check the secrets and the Worker logs.", { status: 500 });
      }
      const images = await gateway(env).selfTest().then(() => "working", (err) => (console.error(err), "NOT working"));
      return new Response(`Commands registered. Image cards: ${images}.`);
    }
    if (req.method === "GET" && url.pathname === "/bot/commands") return helpPage();
    if (req.method === "GET" && url.pathname === "/bot/tos") return termsPage();
    if (req.method === "GET" && url.pathname === "/bot/policy") return privacyPage();
    const appeal = url.pathname.match(/^\/bot\/appeal\/(\d{17,20})\/?$/);
    if (appeal) {
      // The sign-in cookie only works on the public address.
      if (!req.headers.get("x-dashboard-proxy")) return Response.redirect(appealLink(env, appeal[1]), 302);
      return appealPage(env, req, url, appeal[1], await sessionFor(env, req));
    }
    if (url.pathname === "/bot" || url.pathname === "/bot/") return Response.redirect(env.DASHBOARD_URL!, 302);
    if (url.pathname === "/bot/dashboard" || url.pathname.startsWith("/bot/dashboard/")) return dashboard(env, req, url);
    if (req.method === "GET") {
      if (url.pathname === "/help") return helpPage();
      if (url.pathname === "/privacy") return privacyPage();
      if (url.pathname === "/terms") return termsPage();
      if (url.pathname === "/roblox/callback") return robloxCallback(env, url);
      return homePage();
    }
    if (req.method === "POST" && url.pathname === "/roblox/confirm") return robloxConfirm(env, req);
    if (req.method !== "POST") return new Response("Bot is running.");

    const body = await req.text();
    if (!(await verify(req, body, env.DISCORD_PUBLIC_KEY))) return new Response("Bad signature", { status: 401 });
    const i = JSON.parse(body) as Interaction;
    if (i.type === 1) return Response.json({ type: 1 });
    if (!i.guild_id || !i.member) return reply("Use this inside a server.");

    if (i.type === 4 && i.data!.name === "application") return applicationAutocomplete(env, i);
    if (i.type === 4 && i.data!.name === "autoresponder") return autoresponderAutocomplete(env, i);
    if (i.type === 4) return i.data!.name === "gw" ? giveawayAutocomplete(env, i) : embedAutocomplete(env, i);
    // Buttons, menus and forms.
    if (i.type === 3 || i.type === 5) {
      if (someoneElses(env, i)) {
        return Response.json({ type: 4, data: { embeds: embeds(no("Only the person who ran that command can use these.")), flags: 64 } });
      }
      if (i.data!.custom_id?.startsWith("ap:")) return apply(env, ctx, i);
      if (i.data!.custom_id?.startsWith("ar:")) return decide(env, ctx, i);
      if (i.data!.custom_id?.startsWith("ae:")) return applicationEdit(env, ctx, i);
      if (i.data!.custom_id?.startsWith("em:apps:")) return applicationMenu(env, ctx, i);
      if (i.data!.custom_id === "hp:setup") return honeypotForm(env, ctx, i);
      if (i.data!.custom_id?.startsWith("rr:")) return roleMenuPick(env, ctx, i);
      if (i.data!.custom_id?.startsWith("rm:") || i.data!.custom_id?.startsWith("em:menu:")) return roleMenuSetup(env, ctx, i);
      if (i.data!.custom_id?.startsWith("em:")) return embedComponent(env, ctx, i);
      if (i.data!.custom_id?.startsWith("msg:")) return greetingForm(env, i);
      if (i.data!.custom_id === "verify:start") return signIn(env, i, url.origin);
      if (i.data!.custom_id?.startsWith("gw:")) return giveawayComponent(env, ctx, i);
      if (i.data!.custom_id === "rate:save") return rateSubmit(env, ctx, i);
      if (i.data!.custom_id === "cmds:show") return basicsReply();
      if (i.data!.custom_id?.startsWith("notes:")) return noteButton(env, i);
      if (i.data!.custom_id?.startsWith("appeal:")) return appealButton(env, i);
      if (i.data!.custom_id?.startsWith("ui:record:")) return recordButton(env, i);
      if (i.data!.custom_id === "remind:open") return remindForm();
      if (i.data!.custom_id === "remind:save") return remindSubmit(env, i);
      if (i.data!.custom_id?.startsWith("rem:")) return remindersButton(env, i);
      if (i.data!.custom_id?.startsWith("afk:note:")) return noteForm(env, i);
      if (i.data!.custom_id?.startsWith("afk:save:")) return noteSubmit(env, i);
      if (i.data!.custom_id?.startsWith("hist:")) return historyButton(env, ctx, i);
      if (i.data!.custom_id?.startsWith("warns:")) return warningsButton(env, ctx, i);
      if (i.data!.custom_id?.startsWith("xp:")) return xpButton(env, i);
      if (i.data!.custom_id?.startsWith("lb:")) return leaderboardButton(env, ctx, i);
      return reply("That button belongs to an old version of the bot.");
    }

    const name = i.data!.name;
    if (await isOff(env, i.guild_id, name)) return reply(OFF_MESSAGE);
    if (name === "gw") return giveawayCommand(env, ctx, i);
    if (name === "application") return applicationCommand(env, ctx, i);
    if (name === "honeypot") return honeypotCommand(env, ctx, i);
    if (name === "autoresponder") return autoresponderCommand(env, ctx, i);
    if (name === "starboard") return starboardCommand(env, ctx, i);
    if (name === "snipe") return snipeCommand(env, ctx, i);
    if (name === "jail") return jailCommand(env, ctx, i);
    if (name === "rate") return rateForm();
    if (name === "commands") return basicsReply();
    if (NOTE_COMMANDS.includes(name)) return noteCommand(env, i);
    if (name === "lockdown") return lockdownCommand(env, ctx, i);
    if (name === "remind") return remindForm();
    if (name === "reminders") return remindersCommand(env, i);
    if (name === "afk") return afkCommand(env, i);
    if (name === "unafk") return unafkCommand(env, i);
    if (name === "gif") return gifCommand(env, ctx, i);
    if (name === "blacklist") return blacklistCommand(env, i);
    if (MESSAGE_COMMANDS.includes(name)) return messageCommand(env, ctx, i);
    if (name === "imagelink") return imageLinkCommand(env, ctx, i);
    if (VERIFY_COMMANDS.includes(name)) return verifyCommand(env, ctx, i, url.origin);
    if (INFO_COMMANDS.includes(name)) return infoCommand(env, ctx, i);
    if (isModCommand(name)) return moderationCommand(env, ctx, i);
    if (["rank", "leaderboard", "levels", "levelrole", "xp"].includes(name)) return levelingCommand(env, ctx, i);
    return reply("Unknown command.");
  },

  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    await gateway(env).ensure(false, env.VERSION?.id);
  },
};
