# vi: ft=nix
{ config
, pkgs
, lib
, ...
}:
let
  custom = pkgs.oh-my-zsh-custom;
  cfg = config.programs.zsh;
in
{
  options = {
    programs.zsh = {
      use1Password = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "whether to include logic for the 1Password ssh agent";
      };
      useBrew = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "whether to add /opt/homebrew/bin to PATH";
      };
      useDotNetTools = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "whether to add $HOME/.dotnet/tools to PATH";
      };
      includeSecrets = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "whether to include agenix secrets when rendering zshrc";
      };
    };
  };

  config = {
    programs.zsh = {
      enable = true;
      autocd = false;
      defaultKeymap = "viins";
      enableCompletion = false;

      autosuggestion = {
        enable = true;
        strategy = [
          "history"
          "completion"
        ];
      };

      oh-my-zsh = {
        enable = true;
        theme = "twhitney";
        plugins = [
          "ruby"
          "vi-mode"
          "mvn"
          "aws"
          "docker"
          "docker-compose"
        ];
        custom = "${custom}";
      };

      sessionVariables = {
        HYPHEN_INSENSITIVE = "true";
        KEYTIMEOUT = "17";
        WORDCHARS = "*?_-.[]~=&;!#$%^(){}<>";
      };

      history = {
        path = "$HOME/.zsh_history";
        save = 10000000;
        size = 10000000;
      };


      # Switch to enterprise accounts
      # export OPENAI_API_KEY="$(${pkgs.coreutils}/bin/cat ${config.age.secrets.openAiKey.path})";
      # export ANTHROPIC_API_KEY="$(${pkgs.coreutils}/bin/cat ${config.age.secrets.anthropicApiKey.path})";
      # export OPENROUTER_API_KEY="$(${pkgs.coreutils}/bin/cat ${config.age.secrets.openRouterApiKey.path})";
      envExtra = (lib.optionalString cfg.includeSecrets ''
        export GITHUB_EMAIL="trevorjwhitney@gmail.com"
        export GITHUB_NAME="Trevor Whitney"

        source ${config.age.secrets.ollamaCredentials.path}
        source ${config.age.secrets.grafana.path}
        source ${config.age.secrets.apiKeys.path}
      '');

      initContent = builtins.concatStringsSep "\n" (
        with pkgs;
        [
          (lib.optionalString cfg.useBrew ''
            eval "$(/opt/homebrew/bin/brew shellenv)"
          '')
          (lib.optionalString cfg.useDotNetTools ''
            PATH="$PATH:$HOME/.dotnet/tools"
          '')
          ''
            PATH="$HOME/.npm-global/bin:$HOME/.local/bin''${PATH+:''$PATH}"
          ''
          ''
            # Fuzzy completion for history
            [ -f "${fzf}/share/fzf/completion.zsh" ] && source "${fzf}/share/fzf/completion.zsh"
            [ -f "${fzf}/share/fzf/key-bindings.zsh" ] && source "${fzf}/share/fzf/key-bindings.zsh"

            # Use fd (https://github.com/sharkdp/fd) instead of the default find
            # command for listing path candidates.
            # - The first argument to the function ($1) is the base path to start traversal
            # - See the source code (completion.{bash,zsh}) for the details.
            _fzf_compgen_path() {
              fd --follow --no-ignore --hidden --exclude ".git" --exclude ".direnv" . "$1"
            }

            # Use fd to generate the list for directory completion
            _fzf_compgen_dir() {
              fd --type d --follow --no-ignore --hidden --exclude ".git" --exclude ".direnv" . "$1"
            }

            autoload -z edit-command-line
            zle -N edit-command-line
            bindkey "^X^E" edit-command-line

            bindkey -M viins 'jj' vi-cmd-mode

            # readline compatibility
            bindkey -M viins '^P'  up-history
            bindkey -M viins '^N'  down-history
            bindkey -M viins '^?'  backward-delete-char
            bindkey -M viins '^[d' kill-word
            bindkey -M viins '^w'  backward-kill-word
            bindkey -M viins '^u'  backward-kill-line
            bindkey -M viins '^f'  forward-char
            bindkey -M viins '^b'  backward-char
            bindkey -M viins '^[f' forward-word
            bindkey -M viins '^[b' backward-word

            # needed for vi-mode indication in theme
            function zle-line-init zle-keymap-select {
              zle reset-prompt
            }

            zle -N zle-line-init
            zle -N zle-keymap-select

            if [[ -e "$HOME/.cargo/env" ]]; then
              source "$HOME/.cargo/env"
            fi

            if [[ $(command -v luarocks) ]]; then
              eval "$(luarocks path --bin)"
            fi

            autoload -Uz compinit
            compinit -i

            source <(${pkgs.kubectl}/bin/kubectl completion zsh)
            complete -F __start_kubectl k

            autoload -U +X bashcompinit && bashcompinit
          ''
          (lib.optionalString cfg.use1Password ''
            if [ -z "$SSH_TTY" ]; then
              eval "export SSH_AUTH_SOCK=~/.1password/agent.sock"
            fi
          '')
          ''
            # The sandbox blocks the shared Codex server's process probe.
            unalias codex 2>/dev/null || true
            codex() {
              local arg
              local -a daemon_args=(--no-daemon)
              case "''${1-}" in
                agents|remote-control) daemon_args=() ;;
              esac
              for arg in "$@"; do
                case "$arg" in
                  --) break ;;
                  --no-daemon|--remote|--remote=*)
                    daemon_args=()
                    break
                    ;;
                esac
              done
              "$HOME/.config/sandbox-exec/run-sandboxed.sh" --agent=codex --docker /opt/homebrew/bin/codex "''${daemon_args[@]}" "$@"
            }
          ''
          ''
            # oc [--session <id>] [opencode args...] — fullscreen nvim+opencode.
            # --session resumes an agentd-managed session via AGENTD_SESSION_ID;
            # every remaining argument is forwarded verbatim to the opencode
            # process nvim launches, e.g. oc --prompt 'this is a test'.
            oc() {
              local session
              if [[ "$1" == "--session" ]]; then
                if [[ -z "$2" ]]; then
                  echo "oc: --session requires a session id" >&2
                  return 1
                fi
                session="$2"
                shift 2
              fi

              # :AgentFullscreen appends everything after the mode to the agent
              # command line as-is, and nvim's termopen re-parses that line with
              # $SHELL — so quote each argument here rather than relying on
              # vim's argument splitting.
              local cmd="AgentFullscreen opencode ''${(j: :)''${(q@)@}}"
              if [[ -n "$session" ]]; then
                AGENTD_SESSION_ID="$session" nvim "+$cmd"
              else
                nvim "+$cmd"
              fi
            }
          ''
          ''
            # Clone a repo following workspace worktree conventions:
            #   ~/workspace/<repo>/<repo>  ← main clone
            #   ~/workspace/<repo>/<branch> ← worktrees (siblings)
            clone() {
              local url="$1"
              if [[ -z "$url" ]]; then
                printf "ERROR: please specify a git URL\n"
                return 1
              fi
              local repo_name
              repo_name=$(basename "''${url%.git}")
              local parent_dir="$HOME/workspace/''${repo_name}"
              mkdir -p "''${parent_dir}"
              git clone "''${url}" "''${parent_dir}/''${repo_name}" && cd "''${parent_dir}/''${repo_name}"
            }
          ''
        ]
      );

      shellAliases = {
        dots = "cd $HOME/workspace/dotfiles/dotfiles";
        hm-switch = "${pkgs.home-manager}/bin/home-manager switch --flake $HOME/workspace/dotfiles/dotfiles -b backup ";
        rollback = "sudo nixos-rebuild switch --rollback";
        k = "${pkgs.kubectl}/bin/kubectl ";

        # corepack defaults its shim install dir to the directory holding the
        # node binary, which is the immutable Nix store. Force shims
        # into the user-owned npm prefix bin, which is already on PATH.
        corepack = "corepack --install-directory $HOME/.npm-global/bin ";

        # git
        gco = "git checkout \$(git branch | fzf)";
        g = "git";
        gpr = "git pull --rebase";
        gpp = "git pull --rebase && git push";
        gs = "git status";
        gst = "git status";
        gap = "git add -p";
        root = "cd \$(git root || pwd)";
        gwt = "git worktree ";

        ":q" = "exit";
        ":Q" = "exit";
        ":qa" = "exit";

        # vim
        v = "vim ";
        temp = "vim \$(mktemp)";
        vtemp = "vim \$(mktemp)";
        vimdiff = "vim -d ";

        # useful when piping output to vim
        vyaml = "nvim -c 'set filetype=yaml' -";
        vjson = "nvim -c 'set filetype=json' -";

        newt = "${pkgs.dotfiles}/bin/newwt";

        # sandboxed agent aliases
        # The wrapper (installed from the Nix store) builds the policy from
        # agent.sb + agents/<name>.sb and generates dynamic workdir + worktree
        # rules at launch time.
        # --agent=<name>[,<name>] picks which agents' state and tokens are
        # reachable; add every agent a session shells out to.
        # --docker gives the session Docker through the sockguard proxy (the
        # real OrbStack socket stays denied); `safe` has no Docker unless you
        # pass --docker yourself.
        # Use --add-dirs=<path> to grant additional read/write directories.
        # Tail sandbox denials while debugging a failing agent session.
        # Full path: zsh has a `log` builtin that shadows /usr/bin/log.
        sandbox-log = "/usr/bin/log stream --style compact --predicate 'sender == \"Sandbox\"' ";
        safe = "$HOME/.config/sandbox-exec/run-sandboxed.sh ";
        claude = "$HOME/.config/sandbox-exec/run-sandboxed.sh --agent=claude --docker ${pkgs.claude-code}/bin/claude --dangerously-skip-permissions ";
        oc-unboxed = "${pkgs.opencode}/bin/opencode ";
        opencode = "$HOME/.config/sandbox-exec/run-sandboxed.sh --agent=opencode --docker ${pkgs.opencode}/bin/opencode ";
        pi = "$HOME/.config/sandbox-exec/run-sandboxed.sh --agent=pi --docker $HOME/.npm-global/bin/pi ";
        pi-unboxed = "$HOME/.npm-global/bin/pi ";

        # aliases to launch agent in a vim context
        cld = "nvim '+AgentFullscreen claude'";
        cdx = "nvim '+AgentFullscreen codex'";
        p = "nvim '+AgentFullscreen pi'";
      };
    };
  };
}
