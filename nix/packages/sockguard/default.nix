{ lib, buildGoModule, go, src, version, rev }:

(buildGoModule.override { inherit go; }) {
  pname = "sockguard";
  inherit src version;

  # The module lives at the repo root, the binary under app/cmd.
  subPackages = [ "app/cmd/sockguard" ];

  vendorHash = "sha256-Dz3g80NAABzmSyGKaNokOViXpbGc8FvwPKnN8jYwsT0=";

  # Its test suite starts listeners and talks to a real Docker daemon in places.
  doCheck = false;

  ldflags = [
    "-s"
    "-w"
    "-X github.com/codeswhat/sockguard/v3/app/internal/version.Version=${version}"
    "-X github.com/codeswhat/sockguard/v3/app/internal/version.Commit=${rev}"
  ];

  meta = with lib; {
    description = "Default-deny Docker socket proxy with request-body inspection";
    homepage = "https://github.com/CodesWhat/sockguard";
    license = licenses.mit;
    maintainers = with maintainers; [ trevorwhitney ];
    mainProgram = "sockguard";
    platforms = platforms.linux ++ platforms.darwin;
  };
}
