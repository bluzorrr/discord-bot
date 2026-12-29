import { type Result } from "./discord.ts";
import { catalog, type Command, type Opt } from "./commands.ts";

const usage = (path: string, options: Opt[]) =>
  [`b!${path}`, ...options.map((o) => (o.required ? `<${o.name}>` : `[${o.name}]`))].join(" ");

export function helpMenu(command: Command): Result {
  // Grouped subcommands are listed as "group name".
  const subs = command.options.flatMap((o) => (o.type === 1 ? [o] : o.type === 2 ? o.options!.map((s) => ({ ...s, name: `${o.name} ${s.name}` })) : []));
  const uses = command.usage ? command.usage.map((u) => `b!${u}`) : subs.length ? subs.map((s) => usage(`${command.name} ${s.name}`, s.options!)) : [usage(command.name, command.options)];
  return {
    kind: "plain",
    author: { name: "Help Menu" },
    title: `Command: b!${command.name}`,
    text: `**Description:** ${command.description}\n\n**Usage:** ${uses.map((u) => `\`${u}\``).join("\n")}\n` +
      `**Example:** \`${`b!${command.name} ${command.example}`.trim()}\``,
    footer: `Module: ${command.module}`,
  };
}

export const commandList = (): Result => ({
  kind: "plain",
  author: { name: "Help Menu" },
  text: ["Moderation", "Roles", "Leveling", "Giveaways", "Verification", "Messages", "Applications", "Community", "General"]
    .map((m) => `**${m}**\n${catalog.filter((c) => c.module === m).map((c) => `\`b!${c.name}\` ${c.description}`).join("\n")}`)
    .join("\n\n"),
});
