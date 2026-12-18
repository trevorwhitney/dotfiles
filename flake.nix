{
  description = "NixOS and Home Manager System Configs";

  inputs = {
    # Determinate Systems mirrors with a 7-day cooldown, so a compromised
    # upstream revision has a week to be caught before it reaches us.
    # https://determinate.systems/blog/nixpkgs-cooldown/
    nixpkgs.url = "https://flakehub.com/f/DeterminateSystems/nixpkgs-26.05-chilled/0.1";
    nixpkgs-unstable.url = "https://flakehub.com/f/DeterminateSystems/nixpkgs-weekly/0.1";

    nix-darwin.url = "github:nix-darwin/nix-darwin/nix-darwin-26.05";
    nix-darwin.inputs.nixpkgs.follows = "nixpkgs";

    determinate.url = "https://flakehub.com/f/DeterminateSystems/determinate/3";

    # my vim just the way I like it
    # neovim.url = "path:/Users/twhitney/workspace/tw-vim-lib";
    neovim.url = "github:trevorwhitney/tw-vim-lib";
    neovim.inputs.nixpkgs.follows = "nixpkgs";
    neovim.inputs.nixpkgs-unstable.follows = "nixpkgs-unstable";

    # agentd daemon + agentctl cli from the local checkout for faster feedback.
    agentmux.url = "path:/Users/twhitney/workspace/agentmux/agentmux";
    agentmux.inputs.nixpkgs.follows = "nixpkgs";
    agentmux.inputs.nixpkgs-unstable.follows = "nixpkgs-unstable";

    flake-utils.url = "github:numtide/flake-utils";

    home-manager.url = "github:nix-community/home-manager/release-26.05";
    home-manager.inputs.nixpkgs.follows = "nixpkgs";

    # run the latest jsonnet-language-server
    # jsonnet-language-server.url = "github:grafana/jsonnet-language-server?dir=nix&ref=update-license";
    jsonnet-language-server.url = "github:grafana/jsonnet-language-server?dir=nix";

    # for remotely deploying nixos to machines
    deploy-rs.url = "github:serokell/deploy-rs";

    # for Loki shell
    loki.url = "github:grafana/loki";

    # for secret management
    agenix.url = "github:ryantm/agenix";

    # Newer workmux revisions require ansi-to-tui 8.0.1, whose source fetch
    # currently fails during the Darwin closure build.
    workmux.url = "github:raine/workmux/5c1ca2fce51ff4958c2a877869e15224f84905fb";

    # non-nix sources to build packages from
    acpx.url = "github:openclaw/acpx";
    acpx.flake = false;
    alertist.url = "git+ssh://git@github.com/grafana/alertist?shallow=1";
    alertist.flake = false;
    herdr-app.url = "github:herdrdev/herdr-app";
    herdr-app.flake = false;
    slackcli.url = "git+ssh://git@github.com/grafana/slackcli";
    slackcli.flake = false;
    # Specify the default branch to avoid listing every remote ref.
    deployment-tools.url = "git+ssh://git@github.com/grafana/deployment_tools?ref=master&shallow=1";
    deployment-tools.flake = false;

    # Docker socket proxy for agent sandboxes. To upgrade, run
    # `nix flake update sockguard`, then update `sockguardVersion` below and
    # `vendorHash` in nix/packages/sockguard. It builds with go_1_27.
    sockguard.url = "github:CodesWhat/sockguard";
    sockguard.flake = false;

    # xsm provides cross agent messaging
    xsm.url = "github:ysys143/xsm";
    xsm.flake = false;
  };

  outputs =
    { self
    , acpx
    , agenix
    , agentmux
    , alertist
    , deploy-rs
    , determinate
    , flake-utils
    , herdr-app
    , home-manager
    , jsonnet-language-server
    , loki
    , neovim
    , nix-darwin
    , nixpkgs
    , nixpkgs-unstable
    , deployment-tools
    , slackcli
    , sockguard
    , workmux
    , xsm
    , ...
    }:
    let
      inherit (nixpkgs) lib;

      # Keep in sync with the release in the locked sockguard input.
      sockguardVersion = "3.5.4";

      systems = [
        "x86_64-linux"
        "aarch64-darwin"
      ];

      allPackages = lib.genAttrs systems (
        system:
        let
          # Certain packages are pulled from unstable to get the latest version
          unstablePackages = import nixpkgs-unstable {
            inherit system;
            config = {
              allowUnfree = true;
            };
          };

          base = import nixpkgs {
            inherit system;
            config = {
              allowUnfree = true;
            };
            overlays = [
              # Override inetutils to use version 2.6 which builds successfully
              (final: prev: {
                inetutils = prev.inetutils.overrideAttrs (old: rec {
                  version = "2.6";
                  src = prev.fetchurl {
                    url = "mirror://gnu/inetutils/inetutils-${version}.tar.gz";
                    sha256 = "sha256-zKolbg1kbffyhf8VijKR83zR/IOC83dNIvclQSdjXac=";
                  };
                });
              })
              # Skip direnv tests that hang in the sandbox
              (final: prev: {
                direnv = prev.direnv.overrideAttrs (old: {
                  doCheck = false;
                });
              })
            ];
          };
        in
        base
        // {
          inherit (unstablePackages)
            delve
            golangci-lint
            golangci-lint-langserver
            claude-code
            go
            gopls
            opencode
            pi-coding-agent
            snyk
            ;

          # The .NET hook tests require a source-built SDK, which pulls Swift
          # into the Darwin build. Skip those tests on Darwin.
          pre-commit = unstablePackages.pre-commit.overridePythonAttrs (old:
            lib.optionalAttrs base.stdenv.hostPlatform.isDarwin {
              nativeCheckInputs = lib.remove unstablePackages.dotnetCorePackages.sdk_8_0-source old.nativeCheckInputs;
              env = builtins.removeAttrs old.env [ "DOTNET_ROOT" "NuGetAudit" ];
              disabledTests = old.disabledTests ++ [ "test_dotnet_" ];

              # The local OrbStack proxy rejects SELinux relabeling on bind mounts.
              postPatch = (old.postPatch or "") + ''
                substituteInPlace pre_commit/languages/docker.py \
                  --replace-fail \
                  "    return (
                        'docker', 'run'," \
                  "    sockguard_socket = os.path.expanduser(
                        '~/.local/state/sockguard/run/docker.sock',
                    )
                    via_sockguard = (
                        os.environ.get('DOCKER_HOST') == f'unix://{sockguard_socket}'
                        and not os.environ.get('DOCKER_CONTEXT')
                    )
                    mount_mode = 'rw' if via_sockguard else 'rw,Z'
                    return (
                        'docker', 'run'," \
                  --replace-fail ':/src:rw,Z' ':/src:{mount_mode}'
              '';
            });
          # Use Loki's toolchain, which tracks its required Go patch version.
          inherit (loki.packages.${system}) loki logcli;

          go_1_24 = base.go;
          delve_1_24 = base.delve;
          golangci-lint_1_24 = base.golangci-lint;
          golangci-lint-langserver_1_24 = base.golangci-lint-langserver;
          gopls_1_24 = base.gopls;

          jsonnet-language-server = jsonnet-language-server.defaultPackage."${system}";
          neovim = neovim.neovim.${system};
          vrnsh = neovim.packages.${system}.vrnsh;
          agentmux = agentmux.packages.${system}.agentmux;
          agentd = agentmux.packages.${system}.agentd;
          agentctl = agentmux.packages.${system}.agentctl;
          faillint = base.callPackage ./nix/packages/faillint { };

          acpx = base.callPackage ./nix/packages/acpx { src = acpx; };
          alertist = base.callPackage ./nix/packages/alertist { src = alertist; };

          # Migrated from overlays
          argo = base.callPackage ./nix/packages/argo { };
          change-background = base.callPackage ./nix/packages/change-background { };
          golang-perf = base.callPackage ./nix/packages/golang-perf { };
          i3-gnome-flashback = base.callPackage ./nix/packages/i3-gnome-flashback { };
          inshellisense = base.callPackage ./nix/packages/inshellisense { };
          jdtls = base.callPackage ./nix/packages/jdtls { };
          pex = base.callPackage ./nix/packages/pex { };
          todoist-cli = base.callPackage ./nix/packages/todoist-cli { };
          chart-testing-3_8_0 = base.callPackage ./nix/packages/chart-testing/3_8_0.nix { };

          # Migrated from dotfiles.nix overlay
          tw-tmux-lib = (base.callPackage ./nix/packages/tmux-plugins { nixpkgs = base; }).tw-tmux-lib;
          dotfiles = base.callPackage ./nix/packages/dotfiles { };
          git-template = base.callPackage ./nix/packages/git-template { };
          kns-ktx = base.callPackage ./nix/packages/kns-ktx { };
          oh-my-zsh-custom = base.callPackage ./nix/packages/oh-my-zsh-custom { };
          gocomplete = base.callPackage ./nix/packages/gocomplete { };
          jsonnet-lint = base.callPackage ./nix/packages/jsonnet-lint { };
          mixtool = base.callPackage ./nix/packages/mixtool { };
          protoc-gen-gogofast = base.callPackage ./nix/packages/protoc-gen-gogofast { };
          protoc-gen-gogoslick = base.callPackage ./nix/packages/protoc-gen-gogoslick { };
          xk6 = base.callPackage ./nix/packages/xk6 { };
          slackcli = base.callPackage ./nix/packages/slackcli {
            src = slackcli;
            version = slackcli.shortRev;
            go = base.go_1_26;
          };
          sockguard = unstablePackages.callPackage ./nix/packages/sockguard {
            src = sockguard;
            version = sockguardVersion;
            rev = sockguard.shortRev or "unknown";
            go = unstablePackages.go_1_27;
          };
          stylua = base.callPackage ./nix/packages/stylua { };
          xsm = base.callPackage ./nix/packages/xsm { src = xsm; };

          # Upstream workmux's check phase calls home::home_dir() and tries to
          # create directories under HOME, which fails in the Nix sandbox
          # because HOME defaults to /homeless-shelter (a read-only path).
          # A few tests also read $USER to construct Lima guest home paths.
          # Provide both during checkPhase so the test suite passes.
          workmux = (workmux.packages.${system}.default).overrideAttrs (old: {
            preCheck = (old.preCheck or "") + ''
              export HOME=$TMPDIR
              export USER=''${USER:-nixbld}
            '';
          });
        }
      );
    in
    {
      nixosConfigurations = { };

      darwinConfigurations = {
        fiction = import ./nix/hosts/fiction {
          inherit
            self
            home-manager
            agenix
            loki
            nix-darwin
            determinate
            ;
          deploymentToolsSrc = deployment-tools;
          herdrSource = herdr-app;
          pkgs = allPackages.aarch64-darwin;
        };
      };

      # checks = builtins.mapAttrs (system: deployLib: deployLib.deployChecks self.deploy) deploy-rs.lib;

      overlays = {
        home-manager = final: prev: {
          chart-testing-3_8_0 = prev.callPackage ./nix/packages/chart-testing/3_8_0.nix { };
          git-template = prev.callPackage ./nix/packages/git-template { };
          gocomplete = prev.callPackage ./nix/packages/gocomplete { };
          jsonnet-lint = prev.callPackage ./nix/packages/jsonnet-lint { };
          kns-ktx = prev.callPackage ./nix/packages/kns-ktx { };
          oh-my-zsh-custom = prev.callPackage ./nix/packages/oh-my-zsh-custom { };
          protoc-gen-gogofast = prev.callPackage ./nix/packages/protoc-gen-gogofast { };
          protoc-gen-gogoslick = prev.callPackage ./nix/packages/protoc-gen-gogoslick { };
        };
      };
    }
    // (flake-utils.lib.eachSystem systems (system: {
      devShells = import ./nix/shells {
        inherit loki deploy-rs;
        pkgs = allPackages.${system};
      };

      apps = import ./nix/apps {
        inherit loki;
        pkgs = allPackages.${system};
      };

      packages = {
        inherit (allPackages.${system})
          acpx
          alertist
          argo
          change-background
          chart-testing-3_8_0
          claude-code
          delve
          delve_1_24
          dotfiles
          faillint
          git-template
          go
          go_1_24
          gocomplete
          golangci-lint
          golangci-lint_1_24
          golangci-lint-langserver
          golangci-lint-langserver_1_24
          golang-perf
          gopls
          gopls_1_24
          i3-gnome-flashback
          inshellisense
          jdtls
          jsonnet-language-server
          jsonnet-lint
          kns-ktx
          logcli
          loki
          mixtool
          oh-my-zsh-custom
          pex
          protoc-gen-gogofast
          protoc-gen-gogoslick
          slackcli
          sockguard
          stylua
          todoist-cli
          tw-tmux-lib
          xk6
          xsm
          ;
      };

      homeConfigurations = import ./nix/home-manager {
        inherit agenix home-manager system;

        pkgs = allPackages.${system};
      };

    }));
}
