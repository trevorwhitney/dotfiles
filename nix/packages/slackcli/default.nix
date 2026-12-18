{ lib, buildGoModule, go, src, version }:

(buildGoModule.override { inherit go; }) {
  pname = "slackcli";
  inherit src version;

  vendorHash = "sha256-2kfhX68larGg5Fk+ZuN3C9F+PxqCNyScMQ8WCUWq1ho=";

  ldflags = [
    "-s"
    "-w"
    "-X main.version=${version}"
  ];

  meta = with lib; {
    description = "Read-only CLI tool for querying the Slack API";
    homepage = "https://github.com/grafana/slackcli";
    license = licenses.asl20;
    maintainers = with maintainers; [ trevorwhitney ];
    platforms = platforms.linux ++ platforms.darwin;
  };
}
