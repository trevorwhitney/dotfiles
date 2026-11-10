{ pkgs, stdenv, ... }:
let
  pinnedPkgs =
    import
      (builtins.fetchTarball {
        # Fetch only the pinned source, without cloning nixpkgs history.
        name = "chart-testing-3.8.0";
        url = "https://github.com/NixOS/nixpkgs/archive/5a8650469a9f8a1958ff9373bd27fb8e54c4365d.tar.gz";
        sha256 = "sha256-mPsxREerkmDU2m7zi8j19ooc1F9wKPWBJ77S7swXMmI=";
      })
      {
        system = stdenv.hostPlatform.system;
      };
in
pinnedPkgs.chart-testing
