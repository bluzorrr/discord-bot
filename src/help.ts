import { type Result } from "./discord.ts";
import { catalog, type Command, type Opt } from "./commands.ts";

const usage = (path: string, options: Opt[]) =>
  [`b!${path}`, ...options.map((o) => (o.required ? `<${o.name}>` : `[${o.name}]`))].join(" ");

export function helpMenu(command: Command): Result {
  const subs = command.options.filter((o) => o.type === 1);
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
  text: ["Moderation", "Roles", "Leveling", "Giveaways", "Verification", "Messages", "General"]
    .map((m) => `**${m}**\n${catalog.filter((c) => c.module === m).map((c) => `\`b!${c.name}\` ${c.description}`).join("\n")}`)
    .join("\n\n"),
});
