{ pkgs, agenix, herdrSource, ... }:
let
  backupHomeManagerFile = pkgs.writeShellApplication {
    name = "backup-home-manager-file";
    runtimeInputs = [ pkgs.coreutils ];
    text = ''
      target="$1"
      backup_dir="$(mktemp -d -- "$target.bak.XXXXXXXX")"
      if ! mv -- "$target" "$backup_dir/"; then
        rmdir -- "$backup_dir"
        exit 1
      fi
      printf 'Backed up %s to %s/\n' "$target" "$backup_dir"
    '';
  };
in
{
  home-manager = {
    useGlobalPkgs = true;
    backupCommand = "${backupHomeManagerFile}/bin/backup-home-manager-file";
    extraSpecialArgs = { inherit herdrSource; };

    users.twhitney = {
      # Pass our custom pkgs to home-manager modules
      _module.args.pkgs = pkgs;

      # Do not need to change this when updating home-manager versions.
      # Only change when release notes indicate it's required, as it
      # usually requires some manual intervention.
      home.stateVersion = "24.05";

      imports = [
        agenix.homeManagerModules.default
        {
          home.packages = [
            agenix.packages.aarch64-darwin.default
          ];
        }

        ../../home-manager/hosts/fiction.nix
      ];
    };
  };
}

