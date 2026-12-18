{ config, ... }:
let
  homeDir = config.home.homeDirectory;
  dotfilesPath = "${homeDir}/workspace/dotfiles/dotfiles";
in
{
  imports = [ ./live-links.nix ];

  dotfiles.liveLinks."${homeDir}/.acpx/config.json" = "${dotfilesPath}/acpx/config.json";
}
