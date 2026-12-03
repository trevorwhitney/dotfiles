{ config, ... }:
let
  homeDir = config.home.homeDirectory;
  dotfilesPath = "${homeDir}/workspace/dotfiles/dotfiles";
in
{
  imports = [ ./live-links.nix ];

  # Everything codex loads as instructions or code is live-linked into the
  # working copy, so edits made from a sandboxed session persist and show up
  # in `git diff`. sandbox-exec/agents/codex.sb makes the rest of these dirs
  # read-only; keep the two lists in sync.
  #
  # Codex stores project trust and overrides in its writable user config.toml.
  # nix-darwin installs the shared defaults at /etc/codex/config.toml.
  dotfiles.liveLinks = {
    "${homeDir}/.codex/hooks.json" = "${dotfilesPath}/codex/hooks.json";
    "${homeDir}/.codex/AGENTS.md" = "${dotfilesPath}/codex/AGENTS.md";
    "${homeDir}/.codex/USER.md" = "${dotfilesPath}/codex/USER.md";
    "${homeDir}/.codex/rules/default.rules" = "${dotfilesPath}/codex/rules/default.rules";
    "${homeDir}/.codex/skills/airbud" = "${dotfilesPath}/codex/skills/airbud";
  };
}
