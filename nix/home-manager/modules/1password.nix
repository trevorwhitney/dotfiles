{ pkgs
, config
, lib
, ...
}:
let
  cfg = config.programs._1password;
  signingKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIObaPLIJ0t6iar5DTKRmKCQmFzG/P0gulLkL5hUZzslf";
  signingEmail = "trevorjwhitney@gmail.com";
  allowedSignersFile = "${config.home.homeDirectory}/.ssh/allowed_signers";
in
{
  options = {
    programs._1password = {
      host = {
        darwin = lib.mkOption {
          type = lib.types.bool;
          default = false;
          description = "set to true on darwin hosts to avoid some linux specific stuff";

        };
      };
      userSystemdUnit.enable = lib.mkOption {
        type = lib.types.bool;
        default = !cfg.host.darwin;
        description = "whether to enable the user systemd unit";
      };
      autostartDesktopFile.enable = lib.mkOption {
        type = lib.types.bool;
        default = !cfg.host.darwin;
        description = "whether to create the desktop file under ~/.config/autostart";
      };
      useNixPkgs = lib.mkOption {
        type = lib.types.bool;
        default = !cfg.host.darwin;
        description = "whether to install 1pssword via nix packages. Disable if installd elsewhere";
      };
      defaultAccount = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        example = "my.1password.com";
        description = "account the op CLI uses when --account is not given (sets OP_ACCOUNT)";
      };
    };

  };
  config = {
    home.packages = lib.mkIf cfg.useNixPkgs (
      with pkgs;
      [
        _1password
        _1password-gui
      ]
    );

    home.sessionVariables = lib.mkIf (cfg.defaultAccount != null) {
      OP_ACCOUNT = cfg.defaultAccount;
    };

    # Allowed signers file for verifying SSH-signed git commits.
    # See `man ssh-keygen` -> ALLOWED SIGNERS for the format.
    home.file.".ssh/allowed_signers".text = ''
      ${signingEmail} ${signingKey}
    '';

    # Automatcially start 1password
    xdg.configFile."autostart/1password.desktop" = lib.mkIf cfg.autostartDesktopFile.enable {
      executable = true;
      text = ''
        [Desktop Entry]
        Name=1Password
        Exec=${pkgs._1password-gui}/bin/1password --silent %U
        Terminal=false
        Type=Application
        Icon=1password
        StartupWMClass=1Password
        Comment=Password manager and secure wallet
        MimeType=x-scheme-handler/onepassword;
        Categories=Office;
      '';
    };

    systemd.user.services._1password = lib.mkIf cfg.userSystemdUnit.enable {
      Unit = {
        Description = "1Password password manager";
      };

      Service = {
        Type = "simple";
        ExecStart = "${pkgs._1password-gui}/bin/1password --silent %U";
        Restart = "always";
        RestartSec = 5;
      };

      Install = {
        WantedBy = [ "default.target" ];
      };
    };

    programs = {
      # use 1password ssh key for signing commits
      git = {
        signing = {
          signByDefault = true;
          format = "ssh";
          key = signingKey;
          signer = lib.mkIf cfg.host.darwin "/Applications/1Password.app/Contents/MacOS/op-ssh-sign";
        };
        settings = {
          # Used by `git log --show-signature`, `git verify-commit`, etc.
          # to verify SSH-signed commits against known keys.
          gpg.ssh.allowedSignersFile = allowedSignersFile;
        };
      };

      # use 1password ssh agent
      ssh = {
        enable = true;
        enableDefaultConfig = false;
        settings = {
          jerry = {
            ForwardAgent = false;
            User = "twhitney";
            HostName = "10.11.0.52";
          };
          mickey = {
            ForwardAgent = true;
            User = "twhitney";
            HostName = "10.11.0.74";
          };
          monterey = {
            ForwardAgent = false;
            User = "twhitney";
            HostName = "10.11.0.51";
          };
          omada = {
            ForwardAgent = true;
            HostName = "10.11.0.72";
          };
          proxmox = {
            ForwardAgent = true;
            User = "twhitney";
            HostName = "10.11.0.100";
          };
          homeassistant = {
            ForwardAgent = false;
            User = "twhitney";
            HostName = "10.11.0.90";
          };
        };
      };

      zsh.use1Password = true;
    };
  };
}
