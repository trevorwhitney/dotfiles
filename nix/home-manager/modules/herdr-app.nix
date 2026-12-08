{ config, lib, pkgs, ... }:
let
  source = "${config.home.homeDirectory}/workspace/dotfiles/dotfiles/misc/herdr-app";
  target = "${config.xdg.configHome}/herdr-app";

  herdrSource = pkgs.fetchFromGitHub {
    owner = "herdrdev";
    repo = "herdr-app";
    rev = "v0.1.21";
    hash = "sha256-JC3gNoaSXypf6Zy5nukTGfYXSA1lzpIZAoTkjnBErsI=";
  };

  vimDocks = pkgs.runCommand "herdr-vim-docks" { nativeBuildInputs = [ pkgs.patch ]; } ''
    mkdir -p defaults/mods "$out"
    cp -r ${herdrSource}/defaults/mods/{sheet-side,files} defaults/mods/
    chmod -R u+w defaults/mods
    patch -p1 < ${./lib/herdr-dock-navigation.patch}
    mv defaults/mods/sheet-side "$out/sheet-side-vim"
    mv defaults/mods/files "$out/files-vim"
    install -m 644 ${herdrSource}/LICENSE "$out/sheet-side-vim/LICENSE"
    install -m 644 ${herdrSource}/LICENSE "$out/files-vim/LICENSE"
  '';
in
{
  imports = [ ./live-links.nix ];

  dotfiles.liveLinks = {
    "${target}/keys.json" = "${source}/keys.json";
    "${target}/programs.json" = "${source}/programs.json";
    "${target}/settings.json" = "${source}/settings.json";
    "${target}/layouts/trevor.json" = "${source}/layouts/trevor.json";
    "${target}/mods/changes-zed" = "${source}/mods/changes-zed";
    "${target}/mods/files-vim" = "${vimDocks}/files-vim";
    "${target}/mods/sheet-side-vim" = "${vimDocks}/sheet-side-vim";
    "${target}/mods/sheet-tabs-zed" = "${source}/mods/sheet-tabs-zed";
    "${target}/mods/split-menu" = "${source}/mods/split-menu";
    "${target}/mods/tab-menu" = "${source}/mods/tab-menu";
  };

  home.activation.retireHerdrLayouts = lib.hm.dag.entryAfter [ "ensureLiveLinks" ] ''
    herdr_layout_dir=${lib.escapeShellArg "${target}/layouts"}
    herdr_layout_source=${lib.escapeShellArg "${source}/layouts"}
    if [[ -f "$herdr_layout_dir/trevor.json" && "$(readlink "$herdr_layout_dir/trevor.json")" == "$herdr_layout_source/trevor.json" ]]; then
      for layout in main-zed.json main-zed-vim.json; do
        if [[ -L "$herdr_layout_dir/$layout" && "$(readlink "$herdr_layout_dir/$layout")" == "$herdr_layout_source/$layout" ]]; then
          run rm -- "$herdr_layout_dir/$layout"
        fi
      done
    fi
  '';
}
