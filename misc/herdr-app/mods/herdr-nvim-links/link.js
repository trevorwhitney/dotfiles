import { appHome, exec, notify } from "herdr";

export async function handleLink({ link, source }) {
  if (link.kind !== "file" || !link.path || source.machine || !source.space || !source.tab) return "pass";
  // Let the system open HTML previews. A line number still links to the source.
  if (!link.line && /\.html?$/i.test(link.path)) return "pass";
  if ((await exec("/bin/test", ["-f", link.path])).code !== 0) return "pass";

  let target = link.path;
  if (link.line) {
    target += `:${link.line}`;
    if (link.column) target += `:${link.column}`;
  }
  const context = JSON.stringify({ space: source.space, tab: source.tab, terminal: source.terminal, pane: source.pane });
  const launcher = `${appHome()}/mods/herdr-nvim/bin/herdr-nvim`;
  const result = await exec(launcher, ["open", "--ctx", context, target], { timeout: 25000 });
  if (result.code !== 0) {
    notify({ title: "Neovim could not open the link", body: (result.stderr || result.stdout).trim().slice(-400), level: "error" });
  }
  return "handled";
}
