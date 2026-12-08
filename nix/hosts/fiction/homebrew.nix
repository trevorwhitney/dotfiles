{ ... }:
{
  homebrew = {
    enable = true;
    onActivation = {
      autoUpdate = true;
      cleanup = "zap";
      upgrade = true;
      # Homebrew >= 5.1 requires --force with `brew bundle install --cleanup`.
      extraFlags = [ "--force" ];
    };

    # Taps live here rather than in `taps` because nix-darwin's tap submodule
    # cannot emit `trusted:`, which Homebrew >= 6 requires before it will load
    # formulae from a non-official tap.
    extraConfig = ''
      tap "eugene1g/safehouse", trusted: true
      tap "grafana/grafana", trusted: true
      tap "jundot/omlx", "https://github.com/jundot/omlx.git", trusted: true
      tap "schpet/tap", trusted: true
    '';

    brews = [
      "awscli"
      "bfg"
      "coreutils"
      "fswatch"
      "ffmpeg"
      "gitleaks"
      "googleworkspace-cli"
      "gnu-sed"
      "grafana/grafana/agento11y"
      "k6"
      "jundot/omlx/omlx"
      "mas"
      "pipx"
      "reattach-to-user-namespace"
      "schpet/tap/linear"
      "telnet"
      "tree"
      "trufflehog"
      "usbutils"
      "uv"
      "xk6"
      "zizmor"
      "eugene1g/safehouse/agent-safehouse"
    ];

    casks = [
      "1password-cli"
      "beekeeper-studio"
      "chatgpt"
      "codex"
      "discord"
      "deadbeef@nightly"
      "dotnet-sdk"
      "brave-browser@beta"
      "flux-app"
      "ghostty"
      "gstreamer-runtime"
      "iterm2"
      "little-snitch"
      "mullvad-vpn"
      "orbstack"
      "plexamp"
      "pocket-casts"
      "raycast"
      "spotify"
      "tailscale-app"
      "telegram"
      "todoist-app"
      "vimr"
      "vlc"
      "wine-stable"
      "wireshark-app"
    ];
  };
}
