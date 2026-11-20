#!/usr/bin/env bash
set -euo pipefail

# ===========================================================================
# run-sandboxed.sh -- Launch a command inside a sandbox-exec policy.
#
# Builds the effective policy at launch time and runs the command under
# sandbox-exec. Policy order (later rules win):
#   1. agent.sb                    durable base profile
#   2. agents/<name>.sb            per-agent state/tokens (--agent)
#   3. dynamic grants              workdir, workspace, --add-dirs, worktrees
#   4. hard denies                 control plane, .git/hooks
# This script, agent.sb, and agents/ are installed from the Nix store (see
# nix/home-manager/modules/darwin.nix) and are found next to this script.
# Secret-shaped environment variables are dropped before exec.
#
# Usage:
#   run-sandboxed.sh [options] [--] <command> [args...]
#
# Options:
#   --agent=<a1,a2,...>      Agent fragment(s) from agents/ to include
#                            (claude, codex, opencode, pi).
#                            Without it only the base profile applies, so no
#                            agent's tokens or state are reachable. Include every
#                            agent the session will shell out to.
#   --pass-env=<N1,N2,...>   Extra environment variables to keep even if their
#                            name looks secret-shaped (globs allowed, e.g. FOO_*).
#                            Also read from $SANDBOX_PASS_ENV.
#   --docker                 Allow Docker, through the sockguard proxy (never
#                            OrbStack's own socket). Sets DOCKER_HOST.
#   --unlock-control-plane   Allow writes to the dotfiles Nix/sandbox files.
#                            Implied when the workdir is inside the dotfiles repo.
#   --workdir=<path>         Explicit workdir (default: pwd -P)
#   --add-dirs=<p1:p2:...>   Colon-separated directories to grant read/write
#   --add-dirs-ro=<p1:p2:..> Colon-separated directories to grant read-only
#   --no-workspace-scope     Disable the dynamic workspace-wide RW grant.
#                            By default, any workdir under ~/workspace/ gets RW
#                            access to the ENTIRE ~/workspace tree so that
#                            cross-repo / cross-worktree orchestration and
#                            `workmux add` against other repos work. With this
#                            flag, only the workdir itself gets RW.
#   --dry-run                Print the generated policy to stdout and exit
#
# Modeled on Agent Safehouse (github.com/eugene1g/agent-safehouse)
# ===========================================================================

# Resolve our own directory (physical path) so the profile, fragments, and
# control-plane marker are always the ones installed alongside this script.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
DURABLE_PROFILE="${SCRIPT_DIR}/agent.sb"
AGENT_DIR="${SCRIPT_DIR}/agents"
FEATURE_DIR="${SCRIPT_DIR}/features"

# Where --docker points the Docker CLI. Must match nix/home-manager/modules/sockguard.nix.
DOCKER_PROXY_SOCKET="${HOME}/.local/state/sockguard/run/docker.sock"

# The dotfiles checkout whose Nix and sandbox files agents must not edit.
# home-manager writes its path to ./control-plane; when running straight from
# the repo (testing, --dry-run) fall back to the repo this script lives in.
CONTROL_PLANE=""
if [[ -f "${SCRIPT_DIR}/control-plane" ]]; then
	CONTROL_PLANE="$(<"${SCRIPT_DIR}/control-plane")"
elif [[ -f "${SCRIPT_DIR}/../flake.nix" ]]; then
	CONTROL_PLANE="$(cd "${SCRIPT_DIR}/.." && pwd -P)"
fi

# Environment variables with secret-shaped names are removed before exec
# unless they match one of these (comma-separated globs).
PASS_ENV_DEFAULT="GRAFANA_URL,GRAFANA_SERVICE_ACCOUNT_TOKEN,CONTEXT7_API_KEY,BRAVE_SEARCH_API_KEY,SIGIL_API_TOKEN,SUPERSET_*,CLAUDE_CODE_*"

# ---------------------------------------------------------------------------
# Argument parsing
# ---------------------------------------------------------------------------

opt_workdir=""
opt_add_dirs=""
opt_add_dirs_ro=""
opt_agents=""
opt_pass_env="${SANDBOX_PASS_ENV:-}"
opt_unlock_control_plane=0
opt_docker=0
opt_dry_run=0
opt_no_workspace_scope=0
command_args=()

while [[ $# -gt 0 ]]; do
	case "$1" in
	--agent=*)
		opt_agents="${1#--agent=}"
		shift
		;;
	--pass-env=*)
		opt_pass_env="${opt_pass_env:+${opt_pass_env},}${1#--pass-env=}"
		shift
		;;
	--docker)
		opt_docker=1
		shift
		;;
	--unlock-control-plane)
		opt_unlock_control_plane=1
		shift
		;;
	--workdir=*)
		opt_workdir="${1#--workdir=}"
		shift
		;;
	--add-dirs=*)
		opt_add_dirs="${1#--add-dirs=}"
		shift
		;;
	--add-dirs-ro=*)
		opt_add_dirs_ro="${1#--add-dirs-ro=}"
		shift
		;;
	--dry-run)
		opt_dry_run=1
		shift
		;;
	--no-workspace-scope)
		opt_no_workspace_scope=1
		shift
		;;
	--)
		shift
		command_args+=("$@")
		break
		;;
	*)
		command_args+=("$1")
		shift
		;;
	esac
done

if [[ ${#command_args[@]} -eq 0 && $opt_dry_run -eq 0 ]]; then
	echo "Usage: run-sandboxed.sh [--workdir=<path>] [--add-dirs=<paths>] [--] <command> [args...]" >&2
	exit 1
fi

# ---------------------------------------------------------------------------
# Resolve effective workdir
# ---------------------------------------------------------------------------

if [[ -n "$opt_workdir" ]]; then
	effective_workdir="$(cd "$opt_workdir" && pwd -P)"
else
	effective_workdir="$(pwd -P)"
fi

# ---------------------------------------------------------------------------
# Helper: emit ancestor literal read rules for a path.
#
# For /Users/foo/projects/bar, emits:
#   (allow file-read*
#       (literal "/")
#       (literal "/Users")
#       (literal "/Users/foo")
#       (literal "/Users/foo/projects")
#   )
#
# Uses literal (not subpath) to grant readdir() on each ancestor without
# granting recursive read into their children.
# ---------------------------------------------------------------------------

emit_ancestor_literals() {
	local target_path="$1"
	local permission="${2:-file-read*}"
	local current=""
	local ancestors=()

	# Split path into components and build ancestor list.
	while IFS= read -r -d '/' component; do
		if [[ -n "$component" ]]; then
			current="${current}/${component}"
			ancestors+=("$current")
		fi
	done <<<"${target_path}/"

	if [[ ${#ancestors[@]} -eq 0 ]]; then
		return
	fi

	echo "  (allow ${permission}"
	echo "      (literal \"/\")"
	for ancestor in "${ancestors[@]}"; do
		# Don't emit the target path itself as an ancestor; the caller
		# grants the target path with subpath/literal separately.
		if [[ "$ancestor" != "$target_path" ]]; then
			echo "      (literal \"${ancestor}\")"
		fi
	done
	echo "  )"
}

# ---------------------------------------------------------------------------
# Helper: emit read/write grant for a directory (subpath) or file (literal).
# ---------------------------------------------------------------------------

emit_rw_grant() {
	local target_path="$1"
	if [[ -d "$target_path" ]]; then
		echo "  (allow file-read* file-write* (subpath \"${target_path}\"))"
	else
		echo "  (allow file-read* file-write* (literal \"${target_path}\"))"
	fi
}

# ---------------------------------------------------------------------------
# Helper: emit read-only grant for a directory (subpath) or file (literal).
# ---------------------------------------------------------------------------

emit_ro_grant() {
	local target_path="$1"
	if [[ -d "$target_path" ]]; then
		echo "  (allow file-read* (subpath \"${target_path}\"))"
	else
		echo "  (allow file-read* (literal \"${target_path}\"))"
	fi
}

# ---------------------------------------------------------------------------
# Git worktree detection
# ---------------------------------------------------------------------------

worktree_common_dir=""
linked_worktree_paths=()

detect_worktrees() {
	# Check if the workdir is a git worktree root.
	if ! git -C "$effective_workdir" rev-parse --is-inside-work-tree &>/dev/null; then
		return
	fi

	local git_dir
	git_dir="$(git -C "$effective_workdir" rev-parse --git-dir 2>/dev/null)" || return 0
	# Resolve to absolute path.
	if [[ "$git_dir" != /* ]]; then
		git_dir="${effective_workdir}/${git_dir}"
	fi
	git_dir="$(cd "$git_dir" && pwd -P)"

	# Check if this is a linked worktree (has a commondir file).
	if [[ -f "${git_dir}/commondir" ]]; then
		local common_rel
		common_rel="$(cat "${git_dir}/commondir")"
		if [[ "$common_rel" != /* ]]; then
			common_rel="${git_dir}/${common_rel}"
		fi
		worktree_common_dir="$(cd "$common_rel" && pwd -P)"
	elif [[ -d "${git_dir}/worktrees" ]]; then
		# This is the main worktree; its .git IS the common dir.
		worktree_common_dir="$git_dir"
	fi

	# Enumerate linked worktree paths (excluding the current workdir).
	if [[ -n "$worktree_common_dir" && -d "${worktree_common_dir}/worktrees" ]]; then
		local wt_name wt_gitdir wt_path
		for wt_name in "${worktree_common_dir}/worktrees"/*/; do
			[[ -d "$wt_name" ]] || continue
			wt_gitdir="${wt_name}gitdir"
			if [[ -f "$wt_gitdir" ]]; then
				wt_path="$(cat "$wt_gitdir")"
				# gitdir file contains path to the .git file in the worktree root;
				# strip the trailing /.git to get the worktree root.
				wt_path="${wt_path%/.git}"
				if [[ "$wt_path" != /* ]]; then
					wt_path="${worktree_common_dir}/worktrees/$(basename "${wt_name%/}")/${wt_path}"
				fi
				wt_path="$(cd "$wt_path" 2>/dev/null && pwd -P)" || continue
				# Skip if this is the current workdir.
				if [[ "$wt_path" != "$effective_workdir" ]]; then
					linked_worktree_paths+=("$wt_path")
				fi
			fi
		done
	fi
}

detect_worktrees

# ---------------------------------------------------------------------------
# Workspace-scope detection
#
# Layout convention: ~/workspace/<project>/<worktree-or-subdir>[/...]
# If the workdir lives anywhere under ~/workspace/, we grant RW on the ENTIRE
# ~/workspace subtree. This is deliberately broad: it lets an agent rooted in
# one project (e.g. ~/workspace/loki-operational-ui/<wt>) orchestrate changes
# in a DIFFERENT project (e.g. ~/workspace/loki/<wt>), run `workmux add`
# against sibling repos, and write to other repos' worktree paths. Without
# this, cross-repo/cross-worktree orchestration fails with EPERM because each
# session was previously scoped to only its own ~/workspace/<project> subtree.
#
# Scope boundary: this grants RW to ~/workspace only. The rest of $HOME
# (~/.config, ~/.ssh, ~/.local, etc.) remains governed by the narrow,
# tool-specific grants in the durable profile above -- they are NOT widened.
#
# Skipped when:
#   - --no-workspace-scope is set
#   - workdir is not under ~/workspace
#   - workdir IS ~/workspace itself (no parent scope to derive -- the workdir
#     RW grant already covers it).
# ---------------------------------------------------------------------------

# Retained name "project_root" for downstream compatibility; it now holds the
# shared ~/workspace root rather than a single-project subtree.
project_root=""

detect_workspace_root() {
	[[ $opt_no_workspace_scope -eq 1 ]] && return

	local ws_prefix="${HOME}/workspace"
	# Must be strictly under ~/workspace/ (excludes ~/workspace itself, which
	# is already covered by the per-workdir RW grant).
	[[ "$effective_workdir" == "$ws_prefix"/* ]] || return 0

	project_root="$ws_prefix"
	# Sanity: workspace root must exist and be a directory.
	[[ -d "$project_root" ]] || project_root=""
}

detect_workspace_root

# Drop linked worktrees from the dynamic RO emission if they're already
# covered by project_root (~/workspace). Every worktree under ~/workspace is
# now subsumed by the workspace RW grant, so this list typically ends empty.
if [[ -n "$project_root" ]]; then
	filtered_wts=()
	for wt_path in "${linked_worktree_paths[@]:-}"; do
		[[ -z "$wt_path" ]] && continue
		if [[ "$wt_path" != "$project_root"* ]]; then
			filtered_wts+=("$wt_path")
		fi
	done
	linked_worktree_paths=("${filtered_wts[@]:-}")
fi

# ---------------------------------------------------------------------------
# Build dynamic policy section
# ---------------------------------------------------------------------------

build_dynamic_policy() {
	echo ""
	echo ";; ==========================================================================="
	echo ";; Dynamic rules generated at launch: $(date -Iseconds)"
	echo ";; Workdir: ${effective_workdir}"
	if [[ -n "$project_root" ]]; then
		echo ";; Workspace root (RW): ${project_root}"
	elif [[ $opt_no_workspace_scope -eq 1 ]]; then
		echo ";; Workspace scope: disabled (--no-workspace-scope)"
	fi
	if [[ -n "$opt_add_dirs" ]]; then
		echo ";; --add-dirs: ${opt_add_dirs}"
	fi
	if [[ -n "$opt_add_dirs_ro" ]]; then
		echo ";; --add-dirs-ro: ${opt_add_dirs_ro}"
	fi
	echo ";; ==========================================================================="

	# -- Workdir ancestor literals --
	echo ""
	echo ";; Workdir ancestor directory literals (readdir on each ancestor)."
	emit_ancestor_literals "$effective_workdir"

	# -- Workdir read/write grant --
	echo ""
	echo ";; Workdir read/write access."
	emit_rw_grant "$effective_workdir"

	# -- Workspace root (read/write) --
	# Grants RW on the entire ~/workspace/ subtree, covering every project,
	# all sibling worktrees (same- or cross-project), and the git common dir.
	# This is what enables cross-repo orchestration: spawning agents and
	# running `workmux add` against a DIFFERENT repo than the one the current
	# session is rooted in. Subsumes the per-workdir grant above.
	if [[ -n "$project_root" ]]; then
		echo ""
		echo ";; Workspace root read/write access (cross-repo + cross-worktree orchestration, workmux add)."
		emit_ancestor_literals "$project_root"
		emit_rw_grant "$project_root"
	fi

	# -- Worktree common dir (read/write) --
	# Only emit if NOT already covered by project_root (e.g. unusual layouts
	# where the common dir lives outside ~/workspace/<project>/).
	if [[ -n "$worktree_common_dir" \
		&& "$worktree_common_dir" != "${effective_workdir}"* \
		&& ( -z "$project_root" || "$worktree_common_dir" != "${project_root}"* ) ]]; then
		echo ""
		echo ";; Git worktree common dir (shared metadata lives outside workdir/project)."
		emit_ancestor_literals "$worktree_common_dir"
		emit_rw_grant "$worktree_common_dir"
	fi

	# -- Sibling worktrees (read-only) --
	# Emitted only for worktrees outside the project root (rare in this
	# layout; same-project siblings are covered by the project_root RW grant
	# above and were filtered out of linked_worktree_paths).
	if [[ ${#linked_worktree_paths[@]} -gt 0 ]]; then
		echo ""
		echo ";; Out-of-project git worktrees (read-only snapshot at launch time)."
		for wt_path in "${linked_worktree_paths[@]}"; do
			[[ -z "$wt_path" ]] && continue
			emit_ancestor_literals "$wt_path"
			emit_ro_grant "$wt_path"
		done
	fi

	# -- --add-dirs (read/write) --
	if [[ -n "$opt_add_dirs" ]]; then
		echo ""
		echo ";; Additional read/write directories (--add-dirs)."
		IFS=':' read -ra add_rw_dirs <<<"$opt_add_dirs"
		for dir in "${add_rw_dirs[@]}"; do
			[[ -z "$dir" ]] && continue
			local resolved
			resolved="$(cd "$dir" 2>/dev/null && pwd -P)" || {
				echo "Warning: --add-dirs path does not exist: $dir" >&2
				continue
			}
			emit_ancestor_literals "$resolved"
			emit_rw_grant "$resolved"
		done
	fi

	# -- --add-dirs-ro (read-only) --
	if [[ -n "$opt_add_dirs_ro" ]]; then
		echo ""
		echo ";; Additional read-only directories (--add-dirs-ro)."
		IFS=':' read -ra add_ro_dirs <<<"$opt_add_dirs_ro"
		for dir in "${add_ro_dirs[@]}"; do
			[[ -z "$dir" ]] && continue
			local resolved
			resolved="$(cd "$dir" 2>/dev/null && pwd -P)" || {
				echo "Warning: --add-dirs-ro path does not exist: $dir" >&2
				continue
			}
			emit_ancestor_literals "$resolved"
			emit_ro_grant "$resolved"
		done
	fi
}

# ---------------------------------------------------------------------------
# Assemble final policy
# ---------------------------------------------------------------------------

if [[ ! -f "$DURABLE_PROFILE" ]]; then
	echo "Error: durable profile not found at ${DURABLE_PROFILE}" >&2
	exit 1
fi

# ---------------------------------------------------------------------------
# Agent fragments
#
# Validated here, in the main shell: an `exit` inside the $(...) used to build
# the policy would only end the subshell and silently drop the fragment.
# ---------------------------------------------------------------------------

agent_names=()
if [[ -n "$opt_agents" ]]; then
	IFS=',' read -ra agent_names <<<"$opt_agents"
	for agent_name in "${agent_names[@]}"; do
		if [[ ! "$agent_name" =~ ^[a-z0-9-]+$ ]]; then
			echo "Error: invalid --agent name: '${agent_name}'" >&2
			exit 1
		fi
		if [[ ! -f "${AGENT_DIR}/${agent_name}.sb" ]]; then
			echo "Error: no agent profile '${agent_name}' (expected ${AGENT_DIR}/${agent_name}.sb)" >&2
			exit 1
		fi
	done
fi

build_agent_policy() {
	local agent_name
	for agent_name in "${agent_names[@]:-}"; do
		[[ -z "$agent_name" ]] && continue
		echo ""
		echo ";; ==========================================================================="
		echo ";; Agent fragment: ${agent_name}"
		echo ";; ==========================================================================="
		cat "${AGENT_DIR}/${agent_name}.sb"
	done
}

# Feature fragments (currently just --docker). Same validation rule as agents.
feature_names=()
if [[ $opt_docker -eq 1 ]]; then
	if [[ ! -f "${FEATURE_DIR}/docker.sb" ]]; then
		echo "Error: no feature profile (expected ${FEATURE_DIR}/docker.sb)" >&2
		exit 1
	fi
	feature_names+=("docker")
fi

build_feature_policy() {
	local feature_name
	for feature_name in "${feature_names[@]:-}"; do
		[[ -z "$feature_name" ]] && continue
		echo ""
		echo ";; ==========================================================================="
		echo ";; Feature fragment: ${feature_name}"
		echo ";; ==========================================================================="
		cat "${FEATURE_DIR}/${feature_name}.sb"
	done
}

# ---------------------------------------------------------------------------
# Control plane
#
# The dotfiles Nix config decides what the sandbox is (aliases, profile
# install) and gets applied with darwin-rebuild, so write access to it is
# write access to the next sandbox. It is locked unless the session is rooted
# in the dotfiles repo itself or --unlock-control-plane is passed.
# ---------------------------------------------------------------------------

control_plane_locked=0
if [[ -n "$CONTROL_PLANE" && $opt_unlock_control_plane -eq 0 ]]; then
	if [[ "$effective_workdir" != "$CONTROL_PLANE" && "$effective_workdir" != "$CONTROL_PLANE"/* ]]; then
		control_plane_locked=1
	fi
fi

# ---------------------------------------------------------------------------
# Hard denies
#
# Emitted last so they override every grant above, including the dynamic
# workspace-wide read/write grant.
# ---------------------------------------------------------------------------

build_hard_denies() {
	echo ""
	echo ";; ==========================================================================="
	echo ";; Hard denies (emitted last; they override the grants above)"
	echo ";; ==========================================================================="

	echo ""
	echo ";; Git hooks run with your privileges the next time git runs outside the"
	echo ";; sandbox. Install hooks (lefthook, husky, pre-commit) outside it."
	echo ";; This does not cover config keys that also execute code (core.hooksPath,"
	echo ";; core.fsmonitor, core.sshCommand, aliases); .git/config stays writable."
	echo '(deny file-write* (regex #"/\.git/(modules/.+/)?hooks(/|$)"))'

	if [[ $control_plane_locked -eq 1 ]]; then
		echo ""
		echo ";; Control plane (locked): ${CONTROL_PLANE}"
		echo "(deny file-write*"
		local rel
		for rel in sandbox-exec nix flake.nix flake.lock install install-unit update-unit create-unit units workmux; do
			echo "    (subpath \"${CONTROL_PLANE}/${rel}\")"
		done
		echo ")"
	fi
}

# ---------------------------------------------------------------------------
# Environment scrubbing
#
# Names that look like secrets are dropped unless they match the pass list.
# This is a name heuristic, not an allowlist: a secret with an unremarkable
# name still gets through.
# ---------------------------------------------------------------------------

scrub_args=()
scrubbed_names=()
build_scrub_args() {
	local pass_list="${PASS_ENV_DEFAULT}${opt_pass_env:+,${opt_pass_env}}"
	local -a patterns
	IFS=',' read -ra patterns <<<"$pass_list"

	# `declare -px` rather than `env` or `compgen -e`: values can contain
	# newlines, and Nix-provided bash builds may not ship compgen.
	local name pattern keep
	for name in $(declare -px | sed -n 's/^declare -x \([A-Za-z_][A-Za-z0-9_]*\).*/\1/p'); do
		case "$name" in
		*TOKEN* | *SECRET* | *PASSWORD* | *PASSWD* | *API_KEY* | *APIKEY* | *CREDENTIAL* | *PRIVATE_KEY* | *ACCESS_KEY* | *AUTH_KEY) ;;
		*) continue ;;
		esac

		keep=0
		for pattern in "${patterns[@]}"; do
			# shellcheck disable=SC2053 # the pattern is a glob on purpose
			if [[ -n "$pattern" && "$name" == $pattern ]]; then
				keep=1
				break
			fi
		done
		if [[ $keep -eq 0 ]]; then
			scrub_args+=("-u" "$name")
			scrubbed_names+=("$name")
		fi
	done
}
build_scrub_args

# Durable profile, then agent and feature fragments, then dynamic grants, then
# hard denies.
policy_content="$(cat "$DURABLE_PROFILE")$(build_agent_policy)$(build_feature_policy)$(build_dynamic_policy)$(build_hard_denies)"

# ---------------------------------------------------------------------------
# Dry-run mode
# ---------------------------------------------------------------------------

if [[ $opt_dry_run -eq 1 ]]; then
	echo "$policy_content"
	echo ";; Environment variables that would be removed: ${scrubbed_names[*]:-(none)}" >&2
	exit 0
fi

# ---------------------------------------------------------------------------
# Write temporary policy and launch sandbox-exec
# ---------------------------------------------------------------------------

tmp_policy=""
cleanup() {
	[[ -n "$tmp_policy" && -f "$tmp_policy" ]] && rm -f "$tmp_policy"
}
trap cleanup EXIT INT TERM

tmp_policy="$(mktemp "${TMPDIR:-/tmp}/agent-sandbox-policy.XXXXXX")"
echo "$policy_content" >"$tmp_policy"

# Hooks are denied above, so don't let `git init`/`git clone` try to create
# .git/hooks from the default template.
export GIT_TEMPLATE_DIR=/private/var/empty

# Node-based agents (Claude Code 2.1.308+) fail TLS verification with only
# NODE_USE_SYSTEM_CA set. Default to the nix-darwin CA bundle so every launch
# path works even when the parent shell predates the home-manager session var.
# An existing value (e.g. a corporate CA bundle) is left alone.
if [[ -z "${NODE_EXTRA_CA_CERTS:-}" && -r /etc/ssl/certs/ca-certificates.crt ]]; then
	export NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt
fi

docker_env=()
if [[ $opt_docker -eq 1 ]]; then
	# A stale DOCKER_CONTEXT or DOCKER_HOST from the parent shell would bypass
	# the proxy at the client level; the profile still denies the real socket.
	mkdir -p "${HOME}/.local/state/sandbox-docker"
	# env wants its -u options before any NAME=value word.
	docker_env=(
		"-u" "DOCKER_CONTEXT"
		"DOCKER_HOST=unix://${DOCKER_PROXY_SOCKET}"
		"DOCKER_CONFIG=${HOME}/.config/sandbox-exec/docker-config"
		"BUILDX_CONFIG=${HOME}/.local/state/sandbox-docker/buildx"
	)
fi

exec env ${scrub_args[@]+"${scrub_args[@]}"} ${docker_env[@]+"${docker_env[@]}"} sandbox-exec -f "$tmp_policy" "${command_args[@]}"
