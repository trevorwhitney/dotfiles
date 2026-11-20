{ lib, buildGoModule, fetchurl, go_1_27, src }:

let
  # Alertist requires Go 1.27.3 or later.
  go =
    if lib.versionAtLeast go_1_27.version "1.27.3" then
      go_1_27
    else
      go_1_27.overrideAttrs (finalAttrs: _: {
        version = "1.27.4";
        src = fetchurl {
          url = "https://go.dev/dl/go${finalAttrs.version}.src.tar.gz";
          hash = "sha256-c8+4VxrsDAEXdofbhxY9Rqog6XeWcncokaoXZU2aYJk=";
        };
      });
in
(buildGoModule.override { inherit go; }) rec {
  pname = "alertist";
  version = src.shortRev;
  inherit src;

  vendorHash = "sha256-8g2B54iL5VWraQLZIpQJ6sqpc4ZO1m2QIgq0rCiTj8g=";
  subPackages = [ "cmd/alertist" ];
  env.CGO_ENABLED = "0";

  ldflags = [
    "-s"
    "-w"
    "-X main.version=${version}"
    "-X main.commit=${src.rev}"
  ];

  meta = with lib; {
    description = "Terminal UI for managing Grafana OnCall alert groups";
    homepage = "https://github.com/grafana/alertist";
    license = licenses.unfree;
    mainProgram = "alertist";
    platforms = platforms.linux ++ platforms.darwin;
  };
}
