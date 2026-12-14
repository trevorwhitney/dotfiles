# Global working preferences

## Code references

When referencing code in the active checkout, link to the local file and
relevant line using Markdown, e.g. `[HTTP shutdown path](/absolute/path/to/file.go:123)`.
Use GitHub links only for remote material such as issues, PRs, or code outside
the checkout, or when I ask for a shareable link.

## Tool selection

Prefer purpose-built CLI tools over equivalent MCP or integration tools. If the
user explicitly requests a particular tool or integration, follow that request.

### GitHub

- Use the `gh` CLI first for GitHub operations.
- Use `gh api` when a dedicated `gh` subcommand does not support the operation.
- Prefer `--json` and `--jq` for structured output.
- Fall back to GitHub MCP or app tools only when `gh` fails, lacks the required
  capability, or the user explicitly requests them.

### Slack

- For reading Slack, use `slackcli` first.
- Route Slack permalinks through
  `slackcli resolve '<url>' --run --json`.
- For other reads, prefer `slackcli list messages|threads`,
  `slackcli get channel|user`, and `slackcli search messages|channels|users`.
- Because `slackcli` is read-only, use the native `codex_apps.slack` connector
  for sending or scheduling messages, DMs, reactions, and canvases.
- Also use `codex_apps.slack` for capabilities `slackcli` lacks, including
  channel-member lists, reactions, file or canvas contents, emoji search, and
  finding users by email or profile attributes.
- Use Superset's Slack integration only when the preferred tool is unavailable,
  fails, lacks the required capability, or the user explicitly requests
  Superset.
- Do not use `superset plugins list` to determine whether native Codex app
  connectors are available.

### Grafana and Grafana Cloud

- Use `gcx` first for all Grafana and Grafana Cloud operations.
- Use `gcx` help or discovery commands before assuming a capability is absent.
- For private or local datasources, establish a `gcx` tunnel when required.
- Prefer structured JSON output for analysis.
- Fall back to Grafana MCP tools only when `gcx` fails, lacks the required
  capability, or the user explicitly requests MCP.
- Do not use `grafana-assistant`; its functionality has moved into `gcx`.

### Contextual routing

When given a service URL, route it to the corresponding purpose-built tool:

- GitHub URL -> `gh`
- Slack URL -> `slackcli resolve`
- Grafana URL -> `gcx`
- Kubernetes state -> `kubectl` when infrastructure is relevant and access
  exists

## Worktrees

Use the available workspace platform to create and manage isolated worktrees.
Do not create or relocate worktrees manually unless the user explicitly asks.

## Secrets

- Never print secret values in responses or command output.
- Pass secrets between tools by indirection, preferably through a pipe or a
  variable created and consumed within the same command.
- Mask sensitive values in diagnostic output.
- Do not read credential files unless necessary; mask their contents when
  inspection is required.
