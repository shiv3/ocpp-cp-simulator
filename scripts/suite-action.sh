#!/usr/bin/env bash
# The body of the composite action in ../action.yml (#1171): runs `suite run`
# in the published image against a CSMS.
#
# Every input arrives here as an environment variable (SUITE_IN_*), never as
# text in this script: an input can come from a pull request, so it is only
# ever a quoted expansion or an array element, and the values that end up on
# the `docker run` line are validated first. Secrets are not inputs: they are
# read from the environment of the calling step by NAME and handed to the
# container with `-e NAME`, so no secret value is on a command line.
#
# Exit status: the suite's (0 ok, 1 a template failed, 2 the run was not
# completed), or 2 for an input this script refuses.
set -euo pipefail

# A workflow command escapes % and line breaks in its data (so a value cannot
# end the command and start another).
annotate() {
  local text="$1"
  text="${text//'%'/'%25'}"
  text="${text//$'\r'/'%0D'}"
  text="${text//$'\n'/'%0A'}"
  printf '::error::%s\n' "$text"
}
die() {
  annotate "$1"
  # The step's outputs say the run was not completed, like the suite's own exit 2.
  if [ -n "${GITHUB_OUTPUT-}" ]; then printf 'exit-code=2\n' >>"$GITHUB_OUTPUT"; fi
  exit 2
}

val() { printf '%s' "${!1-}"; }

# --- the image -------------------------------------------------------------
# docker-publish.yml tags a `vX.Y.Z` release as `X.Y.Z`, `X.Y` and (from major 1
# on) `X`; branches get the branch slug, and `latest` follows main. The action
# runs the image of its own release: `uses: owner/repo@v1.2.3` runs
# ghcr.io/owner/repo:1.2.3. A branch or a commit has no matching release image,
# so it is refused instead of running whatever `latest` is today.
image=""
resolve_image() {
  local override ref repository version
  override="$(val SUITE_IN_IMAGE)"
  if [ -n "$override" ]; then
    case "$override" in
      -* | *[!A-Za-z0-9._/:@-]*) die "input image is not a valid image reference" ;;
    esac
    image="$override"
    return
  fi
  ref="$(val ACTION_REF)"
  repository="$(val ACTION_REPOSITORY)"
  if [ -z "$repository" ]; then
    die "cannot tell which repository the action comes from: set the image input"
  fi
  if [[ "$ref" =~ ^v([0-9]+)(\.[0-9]+){0,2}(-[0-9A-Za-z.-]+)?$ ]]; then
    version="${ref#v}"
    # No image tag `0` exists: the major tag is only published from major 1.
    if [[ "$version" =~ ^0$ ]]; then
      die "the action ref ${ref} has no image: tags exist as 0.Y and 0.Y.Z, not 0. Use a full release tag or set the image input"
    fi
    case "$repository" in
      *[!A-Za-z0-9._/-]*) die "unexpected repository name for the image" ;;
    esac
    image="ghcr.io/$(printf '%s' "$repository" | tr '[:upper:]' '[:lower:]'):$version"
    return
  fi
  if [ -z "$ref" ]; then
    die "the action was used from a local path, so there is no release to take the image from: set the image input"
  fi
  die "the action ref \"$(printf '%.60s' "$ref")\" is not a release tag (vX.Y.Z), so there is no matching image: use a release tag, or set the image input to the image you built"
}

# --- inputs ----------------------------------------------------------------
bool() { # variable, result variable: true|false
  case "$(val "$1")" in
    true) printf -v "$2" %s true ;;
    false | "") printf -v "$2" %s false ;;
    *) die "input ${1#SUITE_IN_} must be true or false" ;;
  esac
}

# A path relative to the workspace, which must stay inside it.
rel_path() { # label value
  local label="$1" value="$2"
  case "$value" in
    "" | /* | -* | *..* | *[!A-Za-z0-9_./-]*)
      die "input $label must be a relative path of letters, digits and _ . / - inside the workspace" ;;
  esac
}

# A value that becomes the value of a flag: not empty, not a flag itself.
flag_value() { # label value
  local label="$1" value="$2"
  [ -n "$value" ] || die "input $label is required"
  case "$value" in -*) die "input $label must not start with -" ;; esac
}

workspace="${GITHUB_WORKSPACE:?GITHUB_WORKSPACE is not set}"
workspace_real="$(realpath "$workspace")"
case "$workspace_real" in
  *[,:]*) die "the workspace path contains , or :, which docker -v cannot carry" ;;
esac

ws_url="$(val SUITE_IN_WS_URL)"
cp_id="$(val SUITE_IN_CP_ID)"
flag_value ws-url "$ws_url"
flag_value cp-id "$cp_id"
# Credentials do not belong on a command line (docker inspect, ps).
if [[ "$ws_url" =~ ^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]*@ ]]; then
  die "ws-url holds credentials; put the password in OCPP_CP_BASIC_AUTH_PASSWORD (or the key in OCPP_CP_AUTHORIZATION_KEY) in the env of the step"
fi

ocpp="$(val SUITE_IN_OCPP)"
case "$ocpp" in "" | 1.6 | 2.0.1 | 2.1) ;; *) die "input ocpp must be 1.6, 2.0.1 or 2.1" ;; esac

lenient=false
fail_on_skip=false
fail_on_stale=false
bool SUITE_IN_LENIENT lenient
bool SUITE_IN_FAIL_ON_SKIP fail_on_skip
bool SUITE_IN_FAIL_ON_STALE_DEVIATION fail_on_stale

security_profile="$(val SUITE_IN_SECURITY_PROFILE)"
case "$security_profile" in "" | 0 | 1 | 2 | 3) ;; *) die "input security-profile must be 0, 1, 2 or 3" ;; esac

timeout_s="$(val SUITE_IN_TEMPLATE_TIMEOUT)"
if [ -n "$timeout_s" ] && ! [[ "$timeout_s" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
  die "input template-timeout must be a number of seconds"
fi

basic_user="$(val SUITE_IN_BASIC_AUTH_USER)"
[ -z "$basic_user" ] || flag_value basic-auth-user "$basic_user"

network="$(val SUITE_IN_DOCKER_NETWORK)"
network="${network:-host}"
case "$network" in
  [A-Za-z0-9]*) ;;
  *) die "input docker-network is not a docker network name" ;;
esac
case "$network" in *[!A-Za-z0-9_.-]*) die "input docker-network is not a docker network name" ;; esac

results_rel="$(val SUITE_IN_RESULTS_DIR)"
results_rel="${results_rel:-ocpp-cp-sim-results}"
rel_path results-dir "$results_rel"
junit_name="$(val SUITE_IN_JUNIT)"
html_name="$(val SUITE_IN_HTML)"
for pair in "junit:$junit_name" "html:$html_name"; do
  value="${pair#*:}"
  case "$value" in
    "") ;;
    *[!A-Za-z0-9_.-]* | -* | .*) die "input ${pair%%:*} must be a plain file name (it is written inside results-dir)" ;;
  esac
done

# Three files are written there; they must be three different ones.
if [ -n "$junit_name" ] && [ "$junit_name" = "$html_name" ]; then
  die "inputs junit and html name the same file"
fi
for name in "$junit_name" "$html_name"; do
  if [ -n "$name" ] && [ "$name" = summary.md ]; then
    die "summary.md is written by the action itself: junit and html must name other files"
  fi
done

# Check where the directory would end up BEFORE creating anything: the deepest
# part that already exists may be a symlink out of the workspace.
probe="$workspace/$results_rel"
while [ ! -e "$probe" ] && [ ! -L "$probe" ]; do probe="$(dirname -- "$probe")"; done
probe_real="$(realpath "$probe")"
case "$probe_real/" in
  "$workspace_real"/*) ;;
  *) die "results-dir resolves outside the workspace" ;;
esac
mkdir -p -- "$workspace/$results_rel"
results_real="$(realpath "$workspace/$results_rel")"
case "$results_real" in
  "$workspace_real"/*) ;;
  *) die "results-dir resolves outside the workspace" ;;
esac
case "$results_real" in *[,:]*) die "the results path contains , or :" ;; esac

# Files of the workspace the container reads: mounted one by one, read-only.
mounts=()
file_in_workspace() { # label relpath target -> sets $mounted_target
  local label="$1" rel="$2" target="$3" real
  rel_path "$label" "$rel"
  [ -f "$workspace/$rel" ] || die "input $label: the file does not exist in the workspace"
  real="$(realpath "$workspace/$rel")"
  case "$real" in "$workspace_real"/*) ;; *) die "input $label resolves outside the workspace" ;; esac
  case "$real" in *[,:]*) die "the path of input $label contains , or :" ;; esac
  mounts+=(-v "$real:$target:ro")
}

args=(suite run --ws-url "$ws_url" --cp-id "$cp_id")
[ -z "$ocpp" ] || args+=("--ocpp=$ocpp")
[ -z "$security_profile" ] || args+=(--security-profile "$security_profile")
[ -z "$basic_user" ] || args+=(--basic-auth-user "$basic_user")
[ -z "$timeout_s" ] || args+=("--template-timeout=$timeout_s")
[ "$lenient" = false ] || args+=(--lenient)
[ "$fail_on_skip" = false ] || args+=(--fail-on-skip)
[ "$fail_on_stale" = false ] || args+=(--fail-on-stale-deviation)

profile="$(val SUITE_IN_PROFILE)"
if [ -n "$profile" ]; then
  file_in_workspace profile "$profile" /run/ocpp/profile
  args+=("--profile=/run/ocpp/profile")
fi
deviations="$(val SUITE_IN_DEVIATIONS)"
if [ -n "$deviations" ]; then
  file_in_workspace deviations "$deviations" /run/ocpp/deviations
  args+=("--deviations=/run/ocpp/deviations")
fi
for pair in "tls-ca:SUITE_IN_TLS_CA:--tls-ca" "tls-cert:SUITE_IN_TLS_CERT:--tls-cert" "tls-key:SUITE_IN_TLS_KEY:--tls-key"; do
  label="${pair%%:*}"
  rest="${pair#*:}"
  var="${rest%%:*}"
  flag="${rest#*:}"
  value="$(val "$var")"
  if [ -n "$value" ]; then
    file_in_workspace "$label" "$value" "/run/ocpp/$label"
    args+=("$flag" "/run/ocpp/$label")
  fi
done

# select, exclude and tag: one or more values, separated by commas or line breaks.
add_list() { # flag value
  local flag="$1" raw="$2" item
  while IFS= read -r item; do
    item="${item#"${item%%[![:space:]]*}"}"
    item="${item%"${item##*[![:space:]]}"}"
    [ -n "$item" ] || continue
    case "$item" in -*) die "a $flag value must not start with -" ;; esac
    args+=("$flag=$item")
  done <<<"${raw//,/$'\n'}"
}
add_list --select "$(val SUITE_IN_SELECT)"
add_list --exclude "$(val SUITE_IN_EXCLUDE)"
add_list --tag "$(val SUITE_IN_TAG)"

[ -z "$junit_name" ] || args+=("--junit=/results/$junit_name")
[ -z "$html_name" ] || args+=("--html=/results/$html_name")
args+=("--summary=/results/summary.md")

# --- secrets and hook variables, by name -------------------------------------
env_names=(OCPP_CP_BASIC_AUTH_PASSWORD OCPP_CP_AUTHORIZATION_KEY)
hook_env="$(val SUITE_IN_HOOK_ENV)"
while IFS= read -r name; do
  name="${name#"${name%%[![:space:]]*}"}"
  name="${name%"${name##*[![:space:]]}"}"
  [ -n "$name" ] || continue
  [[ "$name" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "hook-env: a name is not a valid variable name"
  case "$name" in
    PATH | HOME | USER | SHELL | LD_* | BUN_* | NODE_* | OCPP_ENTRYPOINT_* | STATE_DB | HTTP_PORT | HEALTH_PATH)
      die "hook-env: $name cannot be passed to the container" ;;
  esac
  env_names+=("$name")
done <<<"${hook_env//,/$'\n'}"

env_flags=()
for name in "${env_names[@]}"; do
  if [ -n "${!name-}" ]; then env_flags+=(-e "$name"); fi
done

resolve_image

# A run that dies early must not leave the reports of an earlier run to be read as
# its own: remove the three files of this invocation (only those, not the directory).
for name in "$junit_name" "$html_name" summary.md; do
  [ -z "$name" ] || rm -f -- "$results_real/$name"
done

echo "ocpp-cp-sim suite: image ${image}, network ${network}"
set +e
docker run --rm \
  --network "$network" \
  --user "$(id -u):$(id -g)" \
  --cap-drop ALL --security-opt no-new-privileges \
  -e HOME=/tmp \
  -v "$workspace_real:/workspace:ro" \
  -v "$results_real:/results" \
  ${mounts[@]+"${mounts[@]}"} \
  ${env_flags[@]+"${env_flags[@]}"} \
  "$image" "${args[@]}"
status=$?
set -e

# --- what the next steps read ---------------------------------------------------
if [ -n "${GITHUB_OUTPUT-}" ]; then
  {
    printf 'exit-code=%s\n' "$status"
    printf 'results-dir=%s\n' "$results_real"
  } >>"$GITHUB_OUTPUT"
fi
if [ -n "${GITHUB_STEP_SUMMARY-}" ] && [ -f "$results_real/summary.md" ]; then
  # The suite escaped the text; the size is bounded below the 1 MiB limit.
  head -c 100000 "$results_real/summary.md" >>"$GITHUB_STEP_SUMMARY" || true
  printf '\n' >>"$GITHUB_STEP_SUMMARY"
fi
if [ "$status" -ge 125 ] && [ "$status" -le 127 ]; then
  annotate "docker could not run the image (exit $status): is docker available on this runner, and does the image exist?"
fi
exit "$status"
