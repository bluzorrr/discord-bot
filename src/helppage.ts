/** The public /help web page, built from the same command list Discord gets, so it can't fall behind. */
import { catalog, type Command, type Opt } from "./commands.ts";
import { page, escape, LEGAL_URL } from "./theme.ts";

const args = (options: Opt[]) => options.map((o) => (o.required ? ` <${o.name}>` : ` [${o.name}]`)).join("");

/** Each way of typing a command, with what it does. */
function uses(c: Command): [string, string][] {
  const subs = c.options.flatMap((o) => (o.type === 1 ? [o] : o.type === 2 ? o.options!.map((s) => ({ ...s, name: `${o.name} ${s.name}` })) : []));
  return subs.length
    ? subs.map((s) => [`/${c.name} ${s.name}${args(s.options!)}`, s.description])
    : [[`/${c.name}${args(c.options)}`, c.description]];
}

export function helpPage(): Response {
  const shown = catalog.filter((c) => c.name !== "help"); // there is no /help command, only b!help
  const sections = [...new Set(shown.map((c) => c.module))].map((module) =>
    `<h2>${escape(module)}</h2>${shown.filter((c) => c.module === module).map((c) =>
      `<details><summary><b>/${c.name}</b> ${escape(c.description)}</summary>${uses(c).map(([use, what]) => `<p><code>${escape(use)}</code><br>${escape(what)}</p>`).join("")}</details>`).join("")}`);
  return page("Commands",
    `<p>Tap a command to see how to use it. <code>&lt;this&gt;</code> is required, <code>[this]</code> is optional. Moderation and setup commands need the matching server permissions.</p>
<p>Moderators can also type most commands with <b>b!</b>, and <b>b!help</b> explains them in Discord.</p>${sections.join("")}
<p><a href="${LEGAL_URL}/privacy">Privacy policy</a> · <a href="${LEGAL_URL}/terms">Terms of service</a></p>`);
}
