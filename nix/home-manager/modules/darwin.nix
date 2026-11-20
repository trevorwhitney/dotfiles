{ config, pkgs, ... }:
let
  inherit (pkgs) dotfiles;
  dotfilesPath = "${config.home.homeDirectory}/workspace/dotfiles/dotfiles";
  configHome = config.xdg.configHome;
in
{
  imports = [
    ./live-links.nix
    ./sockguard.nix
  ];

  programs = {
    java = {
      enable = true;
      package = pkgs.jdk11;
    };

    zsh = {
      shellAliases = {
        brew = "/opt/homebrew/bin/brew ";
        rebuild = "sudo darwin-rebuild switch --flake $HOME/workspace/dotfiles/dotfiles ";
      };
      useBrew = true;
    };
  };

  home = {
    file = {
      ".ctags".source = "${dotfiles}/ctags";
      ".dircolors".source = "${dotfiles}/dircolors";
      ".git-authors".source = "${dotfiles}/git-authors";
      ".prettierrc".source = "${dotfiles}/prettierrc.json";
      ".markdownlint.json".source = "${dotfiles}/markdownlint.json";
      ".todo/config".source = "${dotfiles}/todo.cfg";
      ".ideavimrc".source = "${dotfiles}/ideavimrc";
      ".gnupg/gpg.conf".text = ''
        default-key  78F930867F302694

        keyserver  hkp://pool.sks-keyservers.net
        use-agent
      '';
    };

    packages = with pkgs; [
      bat
      bind
      cmake
      coreutils
      curl
      diffutils
      dotfiles
      fd
      fzf
      gnused
      gnumake
      jq
      k9s
      lsof
      lua51Packages.luarocks
      luajit
      mosh
      ncurses
      ngrok
      nixd
      nmap
      rbenv
      rclone
      ripgrep
      unixtools.watch
      virtualenv
      yq-go
    ];
  };

  home.sessionVariables = {
    # macOS has no systemd/pam to provide XDG_RUNTIME_DIR.
    XDG_RUNTIME_DIR = "${config.home.homeDirectory}/.local/runtime";

    # Claude Code (Node) does not pick up the macOS system CAs on its own
    # (NODE_USE_SYSTEM_CA alone fails with UNABLE_TO_GET_ISSUER_CERT_LOCALLY).
    # Point it at the nix-darwin CA bundle, which is readable in the sandbox.
    NODE_EXTRA_CA_CERTS = "/etc/ssl/certs/ca-certificates.crt";
  };

  dotfiles.liveLinks = {
    "${configHome}/workmux/config.yaml" = "${dotfilesPath}/workmux/config.yaml";
    "${configHome}/workmux/branch-name.sh" = "${dotfilesPath}/workmux/branch-name.sh";
  };

  # The sandbox policy is installed from the Nix store, not live-linked into
  # the working copy. A sandboxed agent can write to ~/workspace, so a live link
  # would let it rewrite its own policy; the store copy only changes when you
  # run `rebuild`. New files under sandbox-exec/ must be `git add`ed first or
  # the flake won't see them.
  xdg.configFile = {
    "sandbox-exec/agent.sb".source = ../../../sandbox-exec/agent.sb;
    "sandbox-exec/agents".source = ../../../sandbox-exec/agents;
    "sandbox-exec/features".source = ../../../sandbox-exec/features;
    # Docker client config for --docker sessions. Deliberately not ~/.docker,
    # which holds registry credentials. No auths, just the plugins.
    "sandbox-exec/docker-config/config.json".text = "{}\n";
    "sandbox-exec/docker-config/cli-plugins/docker-compose".source =
      config.lib.file.mkOutOfStoreSymlink "/Applications/OrbStack.app/Contents/MacOS/xbin/docker-compose";
    "sandbox-exec/docker-config/cli-plugins/docker-buildx".source =
      config.lib.file.mkOutOfStoreSymlink "/Applications/OrbStack.app/Contents/MacOS/xbin/docker-buildx";
    "sandbox-exec/run-sandboxed.sh" = {
      source = ../../../sandbox-exec/run-sandboxed.sh;
      executable = true;
    };
    # Which checkout the wrapper treats as the (write-locked) control plane.
    "sandbox-exec/control-plane".text = dotfilesPath;
  };
}
