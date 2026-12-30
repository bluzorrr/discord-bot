/**
 * Role menus: a "Make a selection" dropdown saved inside a custom embed. It is set up from the /embed editor
 * (custom IDs rm:) and used by members wherever the embed was sent (custom IDs rr:).
 * messages.ts and discord.ts import this file in a loop, so nothing here may use an import at the top level.
 */
import { type Env, type Interaction, api, embeds, reply, has, isOwner, ok, no, note, PERM, DANGEROUS } from "./discord.ts";
import { load, save, refreshPosts, type Custom } from "./messages.ts";

export interface Item { id: string; label: string; description?: string; emoji?: string }
export interface Menu { roles: Item[]; placeholder?: string; one?: boolean }
interface Role { id: string; name: string; position: number; permissions: string; managed: boolean }

/** `<:name:id>` or an ordinary emoji. Anything else would make Discord refuse the whole message. */
export function emojiOf(text: string): { id?: string; name: string; animated?: boolean } | null {
  const custom = /^<(a?):(\w+):(\d{17,20})>$/.exec(text);
  if (custom) return { id: custom[3], name: custom[2], animated: custom[1] === "a" };
  const one = text.length <= 16 && /^(\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]\uFE0F?\u20E3)/u.test(text) && !/[a-z\s]/i.test(text);
  return one ? { name: text } : null;
}

/** The dropdown rows for some embeds, to go under the message that shows them. */
export function menuRows(used: { name: string; data: Custom }[]): object[] {
  const seen = new Set<string>();
  // An embed can offer applications too (apps.ts answers these).
  const applications = used.filter((u) => u.data.apps?.length).map(({ name, data }) => ({ type: 1, components: [{
    type: 3, custom_id: `ap:menu:${name.toLowerCase()}`, placeholder: "Make a selection", min_values: 1, max_values: 1,
    options: data.apps!.map((app) => ({ value: app, label: app, description: "Apply" })),
  }] }));
  const roles = used.filter((u) => u.data.menu?.roles.length && !seen.has(u.name) && !!seen.add(u.name)).map(({ name, data }) => {
    const menu = data.menu!;
    return { type: 1, components: [{
      type: 3, custom_id: `rr:${name.toLowerCase()}`, placeholder: menu.placeholder || "Make a selection",
      min_values: 1, max_values: menu.one ? 1 : menu.roles.length,
      options: menu.roles.map((r) => {
        const emoji = r.emoji ? emojiOf(r.emoji) : null;
        return { value: r.id, label: r.label, ...(r.description && { description: r.description }), ...(emoji && { emoji }) };
      }),
    }] };
  });
  return [...roles, ...new Map(applications.map((a) => [a.components[0].custom_id, a])).values()].slice(0, 5); // Discord allows 5 rows
}

// --- setting it up

const row = (...components: object[]) => ({ type: 1, components });

function panel(name: string, menu: Menu, type: 4 | 7, warning = ""): Response {
  const list = menu.roles.map((r) => `${r.emoji ?? "•"} <@&${r.id}> **${r.label}**${r.description ? `: ${r.description}` : ""}`).join("\n");
  return Response.json({ type, data: {
    flags: 64,
    content: `**Role menu of \`${name}\`** (${menu.one ? "one role at a time" : "any number of roles"})\n${list || "No roles yet. Tick some below."}`.slice(0, 1800) +
      (warning && `\n\n${warning}`),
    allowed_mentions: { parse: [] },
    components: [
      row({ type: 6, custom_id: `rm:roles:${name}`, placeholder: "Which roles are in the menu?", min_values: 0, max_values: 25,
        default_values: menu.roles.map((r) => ({ id: r.id, type: "role" })) }),
      ...(menu.roles.length ? [row({ type: 3, custom_id: `rm:pick:${name}`, placeholder: "Edit a role's name, description or emoji",
        options: menu.roles.map((r) => ({ value: r.id, label: r.label })) })] : []),
      row({ type: 2, style: 2, label: "Menu settings", custom_id: `rm:settings:${name}` }),
    ],
  } });
}

const field = (custom_id: string, label: string, value: string | undefined, max: number, required: boolean) =>
  row({ type: 4, style: 1, custom_id, label, max_length: max, required, ...(value && { value }) });

/** Keeps the roles that may go in a menu, and says why the others can't. */
export async function choose(env: Env, i: Interaction, menu: Menu, picked: string[]): Promise<{ roles: Item[]; refused: string[] }> {
  const guild = await api<{ owner_id: string; roles: Role[] }>(env, "GET", `/guilds/${i.guild_id}`);
  const me = await api<{ roles: string[] }>(env, "GET", `/guilds/${i.guild_id}/members/${env.DISCORD_APPLICATION_ID}`);
  const top = (ids: string[]) => Math.max(0, ...guild.roles.filter((r) => ids.includes(r.id)).map((r) => r.position));
  const unlimited = isOwner(env, i) || i.member!.user.id === guild.owner_id;
  const old = new Map(menu.roles.map((r) => [r.id, r]));
  const roles: Item[] = [], refused: string[] = [];
  for (const id of picked) {
    const role = guild.roles.find((r) => r.id === id);
    if (!role) continue;
    const kept = old.get(id);
    const why = role.id === i.guild_id || role.managed ? "Discord manages it"
      : (BigInt(role.permissions) & DANGEROUS) !== 0n ? "it has moderation or admin permissions"
      : role.position >= top(me.roles) ? "it's above my role"
      : !kept && !unlimited && role.position >= top(i.member!.roles) ? "it isn't below your highest role"
      : null;
    if (why) refused.push(`<@&${id}>: ${why}`);
    else roles.push(kept ?? { id, label: role.name.slice(0, 100) });
  }
  // Highest role first, as in the server's list, whatever order they were ticked in.
  const position = (id: string) => guild.roles.find((r) => r.id === id)?.position ?? 0;
  return { roles: roles.sort((a, b) => position(b.id) - position(a.id)), refused };
}

/** Everything with an rm: custom ID, plus the editor's Role menu button. */
export async function roleMenuSetup(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!has(env, i, PERM.MANAGE_ROLES)) return reply("You need the Manage Roles permission to set up role menus.");
  const [prefix, action, name, id] = i.data!.custom_id!.split(":");
  const guild = i.guild_id!;
  const data = await load(env, guild, name);
  if (!data) return reply("That embed no longer exists.");
  const menu: Menu = data.menu ?? { roles: [] };
  const store = async () => {
    data.menu = menu;
    await save(env, guild, name, data);
    ctx.waitUntil(refreshPosts(env, guild, name)); // messages already sent follow along
  };

  if (prefix === "em") {
    // Discord refuses a picker that names a deleted role, so forget those first.
    const there = new Set((await api<{ roles: Role[] }>(env, "GET", `/guilds/${guild}`)).roles.map((r) => r.id));
    if (menu.roles.some((r) => !there.has(r.id))) {
      menu.roles = menu.roles.filter((r) => there.has(r.id));
      await store();
    }
    return panel(name, menu, 4);
  }
  if (action === "roles") {
    const { roles, refused } = await choose(env, i, menu, i.data!.values ?? []);
    menu.roles = roles;
    await store();
    return panel(name, menu, 7, refused.length ? `Left out:\n${refused.join("\n")}` : "");
  }
  if (action === "pick") {
    const item = menu.roles.find((r) => r.id === i.data!.values?.[0]);
    if (!item) return panel(name, menu, 7);
    return Response.json({ type: 9, data: { custom_id: `rm:item:${name}:${item.id}`, title: "Edit role", components: [
      field("label", "Name in the menu", item.label, 100, true),
      field("description", "Description (optional)", item.description, 100, false),
      field("emoji", "Emoji (optional)", item.emoji, 60, false),
    ] } });
  }
  if (action === "settings") {
    return Response.json({ type: 9, data: { custom_id: `rm:save:${name}`, title: "Menu settings", components: [
      { type: 18, label: "Placeholder", description: "The text on the closed menu", component: { type: 4, style: 1, custom_id: "placeholder", max_length: 150, required: false, ...(menu.placeholder && { value: menu.placeholder }) } },
      { type: 18, label: "How many roles can someone have from it?", component: { type: 21, custom_id: "mode", options: [
        { value: "many", label: "Any number", default: !menu.one },
        { value: "one", label: "Only one", description: "Picking another swaps it", default: !!menu.one },
      ] } },
    ] } });
  }

  // Submitted boxes.
  const typed: Record<string, string> = Object.fromEntries((i.data!.components ?? []).flatMap((c: any) => c.component ? [c.component] : c.components)
    .map((c: any) => [c.custom_id, String(c.value ?? "").trim()]));
  let warning = "";
  if (action === "item") {
    const item = menu.roles.find((r) => r.id === id);
    if (!item) return reply("That role isn't in the menu any more.");
    item.label = typed.label || item.label;
    item.description = typed.description || undefined;
    if (typed.emoji && !emojiOf(typed.emoji)) warning = "That emoji didn't work. Paste the emoji itself, or `<:name:id>` for a server one.";
    else item.emoji = typed.emoji || undefined;
  } else {
    menu.placeholder = typed.placeholder || undefined;
    menu.one = typed.mode === "one";
  }
  await store();
  return panel(name, menu, i.message ? 7 : 4, warning);
}

// --- using it

/** A member chose something from a dropdown: add what they lack, take back what they have. */
export async function roleMenuPick(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const name = i.data!.custom_id!.slice(3);
  const guild = i.guild_id!;
  const data = await load(env, guild, name);
  const menu = data?.menu;
  if (!menu?.roles.length) return reply("This role menu no longer exists.");
  const chosen = (i.data!.values ?? []).filter((v) => menu.roles.some((r) => r.id === v));

  ctx.waitUntil((async () => {
    await new Promise((resolve) => setTimeout(resolve, 800)); // the follow-up has to come after the first answer
    const added: string[] = [], removed: string[] = [], failed: string[] = [];
    try {
      // Checked again now: a role may have gained permissions since it was put in the menu.
      const { roles } = await api<{ roles: Role[] }>(env, "GET", `/guilds/${guild}`);
      const safe = (id: string) => roles.some((r) => r.id === id && !r.managed && (BigInt(r.permissions) & DANGEROUS) === 0n);
      const mine = i.member!.roles;
      const drop = chosen.filter((id) => mine.includes(id));
      const give = chosen.filter((id) => !mine.includes(id));
      if (menu.one && give.length) drop.push(...menu.roles.map((r) => r.id).filter((id) => mine.includes(id) && !give.includes(id)));
      for (const [method, ids, done] of [["DELETE", drop, removed], ["PUT", give, added]] as const) {
        for (const id of ids) {
          if (!safe(id)) { failed.push(id); continue; }
          await api(env, method, `/guilds/${guild}/members/${i.member!.user.id}/roles/${id}`, undefined, "Role menu")
            .then(() => done.push(id), (err) => (console.error(err), failed.push(id)));
        }
      }
    } catch (err) {
      console.error(err);
    }
    const list = (ids: string[]) => ids.map((id) => `<@&${id}>`).join(", ");
    const lines = [added.length && `Added ${list(added)}.`, removed.length && `Removed ${list(removed)}.`,
      failed.length && `I couldn't change ${list(failed)}. An admin needs to check my role.`].filter(Boolean).join("\n");
    const result = failed.length ? no(lines) : added.length || removed.length ? ok(lines) : note("Something went wrong. Please try again.");
    await api(env, "POST", `/webhooks/${env.DISCORD_APPLICATION_ID}/${i.token}`, { embeds: embeds(result), flags: 64, allowed_mentions: { parse: [] } })
      .catch((err) => console.error(err));
  })());
  // Redrawing the menu clears the choice, so the same option can be picked again.
  return Response.json({ type: 7, data: { components: menuRows([{ name, data: data! }]) } });
}
