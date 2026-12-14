{ lib
, stdenvNoCC
, makeWrapper
, coreutils
, git
, lsof
, openssh
, procps
, python3
, tmux
, src
}:

let
  runtimeInputs = [
    coreutils
    git
    lsof
    openssh
    python3
    tmux
  ] ++ lib.optional stdenvNoCC.hostPlatform.isLinux procps;
in
stdenvNoCC.mkDerivation {
  pname = "xsm";
  version = (builtins.fromJSON (builtins.readFile "${src}/.claude-plugin/plugin.json")).version;
  inherit src;

  nativeBuildInputs = [ makeWrapper ];
  dontBuild = true;

  patches = [
    ./darwin-process-ancestry.patch
  ];

  postPatch = ''
    # The optional network engine must build outside the read-only Nix store.
    substituteInPlace xsm/network.py \
      --replace-fail '    result = subprocess.run(["cargo", "build", "--release", "--locked"], cwd=source,' \
      '    target = root() / "target"
        _private_directory(target)
        result = subprocess.run(["cargo", "build", "--release", "--locked", "--target-dir", target], cwd=source,' \
      --replace-fail 'binary = source / "target" / "release" / "xsm-net"' \
      'binary = target / "release" / "xsm-net"'
  '';

  installPhase = ''
    runHook preInstall

    # The CLI locates its modules, hooks, and version metadata relative to the launcher.
    runtime="$out/share/xsm"
    mkdir -p "$runtime" "$out/bin"
    cp -R .agents .claude-plugin .codex-plugin .mcp.json LICENSE README.md \
      bin clients docs hooks integrations native scripts skills xsm "$runtime/"

    wrapProgram "$runtime/bin/xsm" --prefix PATH : ${lib.makeBinPath runtimeInputs}
    ln -s ../share/xsm/bin/xsm "$out/bin/xsm"

    runHook postInstall
  '';

  meta = {
    description = "Cross-session messaging for coding agents";
    homepage = "https://github.com/ysys143/xsm";
    license = lib.licenses.mit;
    mainProgram = "xsm";
    platforms = lib.platforms.darwin ++ lib.platforms.linux;
  };
}
