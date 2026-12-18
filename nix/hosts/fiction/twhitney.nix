{ pkgs, lib, config, ... }: {
  nix.settings.trusted-users = [ "twhitney" ];

  system.primaryUser = "twhitney";

  users.users.twhitney = {
    description = "Trevor Whitney";
    home = "/Users/twhitney";
    openssh.authorizedKeys.keys = [
      # cerebral
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIObaPLIJ0t6iar5DTKRmKCQmFzG/P0gulLkL5hUZzslf trevorjwhitney@gmail.com"
      # crostini
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIL35ZOGslZ2AZ4ioRlHqOWD1gsviLeon4bXnkJ0IXzxh trevorjwhitney@gmail.com"
    ];
    shell = pkgs.zsh;
  };

  launchd.user.agents."local.llama-sweep".serviceConfig = {
    Label = "local.llama-sweep";
    ProgramArguments = [
      "${pkgs.llama-cpp}/bin/llama-server"
      "-hf"
      "sweepai/sweep-next-edit-1.5B"
      "--hf-file"
      "sweep-next-edit-1.5b.q8_0.v2.gguf"
      "--alias"
      "sweep-next-edit-1.5B"
      "--host"
      "127.0.0.1"
      "--port"
      "8000"
      "--ctx-size"
      "8192"
      "--parallel"
      "1"
      "--n-gpu-layers"
      "all"
    ];
    RunAtLoad = true;
    KeepAlive = true;
    StandardErrorPath = "${config.users.users.twhitney.home}/.llama-sweep.stderr.log";
  };
}
