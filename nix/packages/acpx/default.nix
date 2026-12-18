{ lib
, stdenvNoCC
, fetchPnpmDeps
, makeWrapper
, nodejs_24
, pnpm_11
, pnpmConfigHook
, src
}:

stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "acpx";
  inherit (builtins.fromJSON (builtins.readFile "${src}/package.json")) version;
  inherit src;

  nativeBuildInputs = [
    makeWrapper
    nodejs_24
    pnpm_11
    pnpmConfigHook
  ];

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    pnpm = pnpm_11;
    fetcherVersion = 5;
    hash = "sha256-5o1a7f0Gnt92OqO++GKSupTMWSoBqn4aGQZIbsIrpy0=";
  };

  buildPhase = ''
    runHook preBuild

    pnpm run build

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    rm -rf node_modules
    pnpm install --prod --offline --frozen-lockfile --ignore-scripts

    mkdir -p "$out/lib/acpx"
    cp -R dist node_modules skills package.json LICENSE README.md "$out/lib/acpx/"
    makeWrapper ${nodejs_24}/bin/node "$out/bin/acpx" \
      --add-flags "$out/lib/acpx/dist/cli.js" \
      --prefix PATH : ${lib.makeBinPath [ nodejs_24 ]}

    runHook postInstall
  '';

  meta = {
    description = "Command-line client for the Agent Client Protocol";
    homepage = "https://github.com/openclaw/acpx";
    license = lib.licenses.mit;
    mainProgram = "acpx";
    platforms = [
      "aarch64-darwin"
      "aarch64-linux"
      "x86_64-darwin"
      "x86_64-linux"
    ];
  };
})
