{ config, lib, pkgs, herdrSource, ... }:
let
  source = "${config.home.homeDirectory}/workspace/dotfiles/dotfiles/misc/herdr-app";
  target = "${config.xdg.configHome}/herdr-app";

  claudeAgentSdk = pkgs.fetchurl {
    url = "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-0.3.337.tgz";
    hash = "sha512-hYyN5haRBmiYwIoGeOfpZ7NiboSXBk7rK1rUwzIMagiLXqJEiCjIw5ifZzg1OwhFwdSEcPnDJbX5vTuUq7QIyQ==";
  };

  herdrNvimVersion = "1.4.0";
  herdrNvimBundle = pkgs.fetchurl {
    url = "https://github.com/ChmaraX/herdr-nvim/releases/download/v${herdrNvimVersion}/herdr-nvim-app-aarch64-apple-darwin.tar.gz";
    hash = "sha256-nTCoCER8P79VfjJ0dgHJ3lgo62HR0hBP9g1aks9c+HI=";
  };

  herdrNvim = pkgs.runCommand "herdr-nvim-app-${herdrNvimVersion}" { nativeBuildInputs = [ pkgs.makeWrapper pkgs.patch ]; } ''
    mkdir -p "$out"
    tar -xzf ${herdrNvimBundle} --strip-components=1 -C "$out"
    patch -d "$out" -p1 < ${./lib/herdr-nvim-preview-cache.patch}
    patch -d "$out" -p1 < ${./lib/herdr-nvim-editor-only.patch}
    printf '%s\n' ${herdrNvimVersion} > "$out/runtime-stamp"
    install -m 644 ${../../../misc/herdr-app/mods/sheet-tabs-zed/herdr-nvim-header/LICENSE} "$out/LICENSE"

    # The upstream launcher depends on an install record written by its installer.
    makeWrapper "$out/bin/herdr-nvim" "$out/herdr-app/mods/herdr-nvim/bin/herdr-nvim" \
      --unset HERDR_NVIM_PLUGIN_ROOT \
      --set HERDR_NVIM_HOST app \
      --set-default HERDR_APP_HOME ${lib.escapeShellArg target} \
      --set-default HERDR_APP_BIN ${lib.escapeShellArg "${config.home.homeDirectory}/.local/bin/herdr-app"} \
      --set-default HERDR_NVIM_CONFIG ${lib.escapeShellArg "${config.xdg.configHome}/herdr-nvim/config.toml"}
  '';

  herdrMods = pkgs.runCommand "herdr-mods" { nativeBuildInputs = [ pkgs.jq pkgs.patch ]; } ''
    mkdir -p defaults/{frame,mods} "$out"
    cp -r ${herdrSource}/defaults/mods/{sheet-side,files,picker} defaults/mods/
    cp -r ${herdrSource}/defaults/frame/palette defaults/frame/
    chmod -R u+w defaults
    patch -p1 < ${./lib/herdr-dock-navigation.patch}
    patch -p1 < ${./lib/herdr-picker-navigation.patch}
    patch -p1 < ${./lib/herdr-session-palette.patch}
    mv defaults/mods/sheet-side "$out/sheet-side-vim"
    mv defaults/mods/files "$out/files-vim"
    mv defaults/mods/picker "$out/picker-vim"
    install -m 644 ${../../../misc/herdr-app/mods/sheet-tabs-zed/tab-title.js} "$out/picker-vim/tab-title.js"
    mv defaults/frame/palette "$out/session-palette"
    for mod in sheet-side-vim files-vim picker-vim session-palette; do
      install -m 644 ${herdrSource}/LICENSE "$out/$mod/LICENSE"
    done

    # Activate these bindings with the mods they open.
    jq -s '.[0] * .[1] | .global["cmd-shift-p"] = "mod.open:session-palette"' \
      ${../../../misc/herdr-app/keys.json} ${../../../misc/herdr-app/mods/tmux-prefix/keys.json} > "$out/keys.json"
    install -m 644 ${../../../misc/herdr-app/mods/session-palette/sessions.js} "$out/session-palette/sessions.js"
    install -m 755 ${../../../misc/herdr-app/mods/session-palette/list-sessions.mjs} "$out/session-palette/list-sessions"
    substituteInPlace "$out/session-palette/list-sessions" --replace-fail '@node@' '${lib.getExe pkgs.nodejs}'
    mkdir "$out/session-palette/claude-agent-sdk"
    tar -xzf ${claudeAgentSdk} --strip-components=1 -C "$out/session-palette/claude-agent-sdk"
  '';
in
{
  imports = [ ./live-links.nix ];

  dotfiles.liveLinks = {
    "${config.xdg.configHome}/herdr-nvim/config.toml" = "${source}/herdr-nvim.toml";
    "${target}/keys.json" = "${herdrMods}/keys.json";
    "${target}/programs.json" = "${source}/programs.json";
    "${target}/settings.json" = "${source}/settings.json";
    "${target}/layouts/trevor.json" = "${source}/layouts/trevor.json";
    "${target}/mods/changes-zed" = "${source}/mods/changes-zed";
    "${target}/mods/files-vim" = "${herdrMods}/files-vim";
    "${target}/mods/herdr-nvim" = "${herdrNvim}/herdr-app/mods/herdr-nvim";
    "${target}/mods/herdr-nvim-links" = "${source}/mods/herdr-nvim-links";
    "${target}/mods/picker-vim" = "${herdrMods}/picker-vim";
    "${target}/mods/session-palette" = "${herdrMods}/session-palette";
    "${target}/mods/sheet-side-vim" = "${herdrMods}/sheet-side-vim";
    "${target}/mods/sheet-tabs-zed" = "${source}/mods/sheet-tabs-zed";
    "${target}/mods/split-menu" = "${source}/mods/split-menu";
    "${target}/mods/start-work" = "${source}/mods/start-work";
    "${target}/mods/tab-menu" = "${source}/mods/tab-menu";
    "${target}/mods/tmux-prefix" = "${source}/mods/tmux-prefix";
  };

  home.activation.retireHerdrLinks = lib.hm.dag.entryAfter [ "ensureLiveLinks" ] ''
    herdr_layout_dir=${lib.escapeShellArg "${target}/layouts"}
    herdr_layout_source=${lib.escapeShellArg "${source}/layouts"}
    if [[ -f "$herdr_layout_dir/trevor.json" && "$(readlink "$herdr_layout_dir/trevor.json")" == "$herdr_layout_source/trevor.json" ]]; then
      for layout in main-zed.json main-zed-vim.json; do
        if [[ -L "$herdr_layout_dir/$layout" && "$(readlink "$herdr_layout_dir/$layout")" == "$herdr_layout_source/$layout" ]]; then
          run rm -- "$herdr_layout_dir/$layout"
        fi
      done
    fi

    herdr_mod_dir=${lib.escapeShellArg "${target}/mods"}
    herdr_mod_source=${lib.escapeShellArg "${source}/mods"}
    if [[ -f "$herdr_mod_dir/start-work/mod.json" &&
          "$(readlink "$herdr_mod_dir/start-work")" == "$herdr_mod_source/start-work" &&
          "$(readlink "$herdr_mod_dir/new-work")" == "$herdr_mod_source/new-work" ]]; then
      run rm -- "$herdr_mod_dir/new-work"
    fi
  '';
}
