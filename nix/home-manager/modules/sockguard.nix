{ config, pkgs, lib, ... }:
let
  home = config.home.homeDirectory;
  stateDir = "${home}/.local/state/sockguard";

  # Sandboxed agents reach Docker through this socket (run-sandboxed.sh
  # --docker); the real OrbStack socket stays denied to them. Keep the path
  # short: unix socket paths top out around 104 bytes.
  runDir = "${stateDir}/run";

  policy = (pkgs.formats.yaml { }).generate "sockguard.yaml" {
    upstream.socket = "${home}/.orbstack/run/docker.sock";

    listen = {
      socket = "${runDir}/docker.sock";
      socket_mode = "0600";
    };

    log = {
      level = "info";
      format = "json";
      access_log = true;
    };

    request_body = {
      container_create = {
        allow_privileged = false;
        allow_host_network = false;
        allow_host_pid = false;
        allow_host_ipc = false;
        allow_host_userns = false;
        allow_host_cgroupns = false;
        # Lexical match only: a symlink inside ~/workspace that points
        # elsewhere gets through. Known gap, see the sandbox notes.
        allowed_bind_mounts = [ "${home}/workspace" ];
        allow_all_devices = false;
        allowed_devices = [ ];
        allow_device_requests = false;
        allowed_device_requests = [ ];
        allow_device_cgroup_rules = false;
        allowed_device_cgroup_rules = [ ];
        allow_all_capabilities = false;
        allowed_capabilities = [ ];
        require_drop_all_capabilities = false;
        # Off: plain `docker run` and compose don't set it, so requiring it
        # rejects nearly every agent invocation.
        require_no_new_privileges = false;
        require_readonly_rootfs = false;
        deny_unconfined_seccomp = true;
        deny_unconfined_apparmor = true;
        allow_sysctls = false;
        image_trust.mode = "off";
      };
      container_remove.allow_force = true;
      exec = {
        allow_privileged = false;
        allow_root_user = true;
      };
      image_pull = {
        allow_all_registries = true;
        allow_imports = false;
      };
      build = {
        allow_remote_context = false;
        allow_host_network = false;
        allow_run_instructions = true;
      };
    };

    insecure_allow_body_blind_writes = true;
    insecure_allow_read_exfiltration = true;

    response = {
      redact_container_env = true;
      redact_mount_paths = false;
      redact_network_topology = false;
      redact_sensitive_data = true;
      deny_verbosity = "minimal";
    };

    # Starts from the bundled github-actions-runner preset (a client that
    # builds and runs containers) plus classic image build. Tighten it from
    # the access log: denials show up with decision=deny.
    rules =
      let
        allow = method: path: { match = { inherit method path; }; action = "allow"; };
      in
      [
        (allow "GET" "/_ping")
        (allow "HEAD" "/_ping")
        (allow "GET" "/version")
        (allow "GET" "/info")
        (allow "GET" "/events")
        (allow "GET" "/containers/json")
        (allow "GET" "/containers/*/json")
        (allow "GET" "/containers/*/logs")
        (allow "GET" "/containers/*/stats")
        (allow "POST" "/containers/create")
        (allow "POST" "/containers/*/start")
        (allow "POST" "/containers/*/stop")
        (allow "POST" "/containers/*/restart")
        (allow "POST" "/containers/*/kill")
        (allow "POST" "/containers/*/wait")
        (allow "DELETE" "/containers/*")
        (allow "POST" "/containers/*/attach")
        (allow "POST" "/containers/*/exec")
        (allow "POST" "/exec/*/start")
        (allow "GET" "/exec/*/json")
        (allow "GET" "/images/json")
        (allow "GET" "/images/**/json")
        (allow "POST" "/images/create")
        (allow "POST" "/images/*/tag")
        (allow "DELETE" "/images/*")
        (allow "POST" "/build")
        (allow "GET" "/networks")
        (allow "GET" "/networks/*")
        (allow "POST" "/networks/create")
        (allow "POST" "/networks/*/connect")
        (allow "POST" "/networks/*/disconnect")
        (allow "DELETE" "/networks/*")
        (allow "GET" "/volumes")
        (allow "GET" "/volumes/*")
        (allow "POST" "/volumes/create")
        (allow "DELETE" "/volumes/*")
        {
          match = { method = "*"; path = "/**"; };
          action = "deny";
          reason = "not allowed by the agent sandbox policy";
        }
      ];
  };
in
{
  config = {
    # launchd won't create the socket's directory, and it must not be readable
    # by other users.
    home.activation.sockguardDirs = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      run mkdir -p ${runDir}
      run chmod 700 ${stateDir} ${runDir}
    '';

    launchd.agents.sockguard = {
      enable = true;
      config = {
        ProgramArguments = [
          "${pkgs.sockguard}/bin/sockguard"
          "serve"
          "-c"
          "${policy}"
        ];
        RunAtLoad = true;
        # Exits at startup if OrbStack isn't up yet; launchd retries.
        KeepAlive = true;
        ThrottleInterval = 10;
        ProcessType = "Background";
        StandardOutPath = "${stateDir}/sockguard.log";
        StandardErrorPath = "${stateDir}/sockguard.log";
      };
    };
  };
}
