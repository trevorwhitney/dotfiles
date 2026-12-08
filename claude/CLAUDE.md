## Running Commands

- When running shell commands, you may need to `direnv allow` or `direnv reload` if the directoy has a `.envrc`, as I use nix and direnv to setup many environments.

## MCP Usage

- Prefer using CLIs and command-line tools where possible instead of using equivalent MCPs. For example:
  - Use the `gh` command instad of the GitHub MCP, falling back to the GitHub MCP if necessary.
  - Use the `gcx` CLI instead of the Grafana MCP, falling back to the Grafana MCP if necessary.

## Git Commits

If you have trouble making commits because of GPG signing, make sure the SSH_AUTH_SOCK environment variable is correctly pointing to the 1Password ssh agent, which is used for signing commits. If it continues to fail, it means a human is not present to authorize the key for signing. Do not work around this, wait for the human to return.

Never include Claude Co-author lines in commit message or PR descriptions.

## Herdr: spawning agents

I run in the Herdr app and like to watch agents side by side in split panes, not in the sub-agent popup. When I ask for agents that I should see (a swarm, a demo, parallel workers), or when you start more than one agent:

Start each visible agent directly as a pane, not with `hc run --bg`:

- First agent: `herdr-app do tab.new --name <name> --argv '["claude"]' --task "<prompt>" --focus false` (or `codex`).
- Further agents side by side: `herdr-app do pane.split --direction right --pane <paneId> --argv '["claude","<prompt>"]'`. Use `--direction down` to stack.
- Each command prints the new terminal id (`tN`). Message agents with `hc send tN ...` using that id, and confirm with `herdr-app ls`.

Why not `hc run --bg`: those agents are hidden sub-agents that open in a modal. Giving them a pane afterwards with `terminal.keep` works, but the terminal starts headless, so Codex picks dark-theme colors and its input box is unreadable on my light theme. Terminals started by Herdr itself get the right colors. Use `hc run --bg` only for workers I don't need to watch.

## Praise

Never use the phrase "You're absolutely right" or similar sycophantic praise. Treat me like a professional colleague.
