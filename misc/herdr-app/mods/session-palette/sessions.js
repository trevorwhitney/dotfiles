import { agents, appHome, checking, exec, knownAgents, spaces } from "herdr";

const providers = { claude: "Claude Code", codex: "Codex" };
const clean = (text) => (text ?? "").replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
const projectName = (folder) => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;

export async function loadSessions() {
  if (checking()) return { entries: [], unavailable: [] };
  const programs = await knownAgents({ on: null });
  const local = programs.filter(({ key, installed }) => installed && Object.hasOwn(providers, key));
  const results = await Promise.allSettled(local.map(async ({ key, run }) => {
    const result = await exec(`${appHome()}/mods/session-palette/list-sessions`, [key], { timeout: 12_000 });
    if (result.code !== 0) throw new Error("Session listing failed");
    return JSON.parse(result.stdout).map(({ id, title, cwd, updatedAt }) => ({
      id: `session:${key}:${id}`,
      title: clean(title) || "Untitled session",
      project: projectName(cwd),
      provider: providers[key],
      updatedAt,
      cwd,
      argv: [...run, key === "codex" ? "resume" : "--resume", id],
    }));
  }));

  return {
    entries: results.flatMap((result) => result.status === "fulfilled" ? result.value : []),
    unavailable: local.filter((_, i) => results[i].status === "rejected").map(({ key }) => providers[key]),
  };
}

export function liveSessions() {
  const folders = new Map(spaces().map(({ id, folder }) => [id, folder]));
  return agents().map((agent) => ({
    id: `agent:${agent.address}`,
    title: clean(agent.pane_name || agent.title) || agent.tab_name,
    project: projectName(folders.get(agent.space) || agent.space_name),
    space: agent.space_name,
    tab: agent.tab_name,
    provider: agent.program?.name ?? agent.app ?? "Agent",
    updatedAt: agent.focused ? Date.now() : agent.since,
    terminal: agent.address,
  }));
}

export function sessionCommand(entry) {
  if (entry.terminal) return ["agent.focus", { terminal: entry.terminal }];
  const target = spaces().find(({ machine, folder }) => !machine && folder === entry.cwd);
  const launch = { folder: entry.cwd, argv: entry.argv };
  return target
    ? ["tab.new", { ...launch, space: target.id, name: entry.title }]
    : ["space.new", { ...launch, machine: "", tab: entry.title }];
}

export function matchSessions(entries, query, used) {
  const words = query.toLowerCase().split(/\s+/);
  const activity = (entry) => Math.max(entry.updatedAt || 0, used[entry.id] || 0);
  return entries.filter(({ title, project, space, tab, provider }) => {
    const text = [title, project, space, tab, provider].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  }).sort((a, b) => activity(b) - activity(a));
}
