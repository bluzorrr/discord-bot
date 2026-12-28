/** /gif: a random funny GIF, for moderators. */
import { type Env, type Interaction, type Result, defer, reply, isOwner, no, PERM } from "./discord.ts";

const MODERATOR = PERM.KICK | PERM.BAN | PERM.MANAGE_GUILD | PERM.MANAGE_MESSAGES | PERM.MODERATE | (1n << 3n);

async function randomGif(env: Env): Promise<Result> {
  const key = env.KLIPY_API_KEY?.trim();
  if (key) {
    // KLIPY answers in the same shape the old Tenor API did.
    const res = await fetch(`https://api.klipy.com/v2/search?q=funny&limit=50&contentfilter=medium&media_filter=gif&random=true&key=${encodeURIComponent(key)}`);
    const found = res.ok ? ((await res.json().catch(() => ({}))) as { results?: { media_formats?: { gif?: { url?: string } } }[] }).results ?? [] : [];
    const urls = found.map((g) => g.media_formats?.gif?.url).filter((u): u is string => !!u);
    if (urls.length) return { kind: "plain", text: "", image: urls[Math.floor(Math.random() * urls.length)], footer: "Powered by KLIPY" };
    console.error(`KLIPY answered ${res.status} with no GIFs`);
  }
  // Needs no key: a random cat GIF. The number stops Discord reusing an old one.
  return { kind: "plain", text: "", image: `https://cataas.com/cat/gif?n=${crypto.randomUUID()}` };
}

export function gifCommand(env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> {
  if (!isOwner(env, i) && (BigInt(i.member!.permissions) & MODERATOR) === 0n) return reply("Only moderators can use this.");
  return defer(env, ctx, i, () => randomGif(env).catch((err) => (console.error(err), no("I couldn't get a GIF. Try again."))));
}
