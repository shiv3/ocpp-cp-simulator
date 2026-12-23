---
title: GitHub Action
type: entity
summary: "`uses: shiv3/ocpp-cp-simulator@<release tag>` (#1171): runs `suite run` in the published image against a CSMS, writes JUnit, HTML and a step summary; inputs, secrets from the environment, hooks, networking, the image tag rule, the moving major tag."
sources:
  - action.yml
  - scripts/suite-action.sh
  - .github/workflows/action-test.yml
  - .github/workflows/docker-publish.yml
  - docs/examples/csms-suite-workflow.yml
  - "issue #1171"
related:
  - cli.md
  - docker-image.md
  - suite-driver.md
  - csms-peers.md
updated: 2026-12-21
---

# GitHub Action

A composite action at the root of this repository runs the
[suite](suite-driver.md) (`suite run`, [CLI](cli.md#suite-run)) against a CSMS
from a workflow. It starts the published [Docker image](docker-image.md), so the
runner needs docker and nothing else: no Bun, no install step.

```yaml
- uses: shiv3/ocpp-cp-simulator@vX.Y.Z # the first release that contains the action, or later; see "Which image runs"
  with:
    ws-url: wss://csms.example.com/ocpp
    cp-id: CI-CP-1
    ocpp: "1.6"
    profile: ci/suite-profile.yaml
    fail-on-skip: "true"
```

A complete workflow (1.6 and 2.0.1, a CSMS as a service container, the report
uploaded) is [`docs/examples/csms-suite-workflow.yml`](../examples/csms-suite-workflow.yml).
The workflow that tests the action itself is
[`action-test.yml`](../../.github/workflows/action-test.yml).

## Inputs

| Input                           | Default                    | Meaning                                                                                                                                                                                       |
| ------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ws-url`                        | (required)                 | CSMS URL. No credentials in it: the action refuses `wss://user:pw@…`, see Secrets.                                                                                                            |
| `cp-id`                         | (required)                 | Charge point id.                                                                                                                                                                              |
| `ocpp`                          | suite default (1.6)        | `1.6`, `2.0.1` or `2.1`.                                                                                                                                                                      |
| `profile`                       |                            | [Run profile](cli.md#suite-run) (YAML / JSON), a path in the workspace.                                                                                                                       |
| `select`, `tag`                 |                            | Template filters; several values separated by commas or line breaks. `select` also takes `=<id>` (exact) and `*` / `?` globs over the whole id.                                               |
| `exclude`                       |                            | Templates to leave out, same matching as `select`, applied to the default set too; a value that matches nothing fails the step. Commas or line breaks.                                        |
| `lenient`                       | `false`                    | A CSMS answer that breaks the protocol is a WARN, not a FAIL.                                                                                                                                 |
| `fail-on-skip`                  | `false`                    | A skipped template fails the step (exit 1). **Recommended**: without it a run that skipped half the templates is green.                                                                       |
| `deviations`                    |                            | [Known-deviations ledger](cli.md#suite-run) (YAML / JSON), a path in the workspace: a template that ends as listed is `KNOWN` and does not fail the step.                                     |
| `fail-on-stale-deviation`       | `false`                    | A listed template that now passes fails the step (needs `deviations`). Inside the action, name the ledger with `deviations`, not with a profile key: only the profile file itself is mounted. |
| `security-profile`              |                            | `0`-`3`.                                                                                                                                                                                      |
| `basic-auth-user`               |                            | Basic Auth user; the password is an environment variable.                                                                                                                                     |
| `tls-ca`, `tls-cert`, `tls-key` |                            | PEM files in the workspace, each mounted read-only. The key must be mode 0600 (`chmod 600`), as for the CLI.                                                                                  |
| `template-timeout`              | suite default (120)        | Seconds per template.                                                                                                                                                                         |
| `hook-env`                      |                            | Names of environment variables the profile's hooks use (see Hooks).                                                                                                                           |
| `results-dir`                   | `ocpp-cp-sim-results`      | Directory in the workspace for the reports.                                                                                                                                                   |
| `junit`, `html`                 | `junit.xml`, `report.html` | File names inside `results-dir`; empty turns that report off.                                                                                                                                 |
| `docker-network`                | `host`                     | Docker network of the container (see Networking).                                                                                                                                             |
| `image`                         |                            | Image to run instead of the one of the action's release (see below).                                                                                                                          |

Outputs: `exit-code` (the suite's) and `results-dir` (absolute path).

**Inputs are data.** Every input reaches the script only through an environment
variable and is used as one quoted argument; the ones that decide a path, a name or
a docker option are checked first (a path stays inside the workspace, a name is
letters, digits and `._-`, nothing that starts with `-`). An input can come from a
pull request, so nothing is ever interpolated into script text. A refused input is
exit 2 with a message that does not repeat the value.

## Exit status

The step ends with the suite's exit status: **0** no template failed (and nothing
was skipped with `fail-on-skip`), **1** a template failed or was skipped under
`fail-on-skip`, **2** the run was not completed (a bad argument, a setup error, no
template selected). The reports are written whenever the suite ran, also when it
fails, and the outputs are set. There are two exceptions: an input the action refuses
(exit 2 with an error annotation) writes no report and sets only `exit-code`, and when
docker cannot start (exit 125 to 127, for example no docker or no such image) there is
no report. The previous `junit`, `html` and `summary.md` of the same `results-dir` are
deleted before the container starts, so an earlier run's files are never read as this
one's.

## Reports, step summary and the artifact

The suite writes `junit.xml`, `report.html` and `summary.md` into `results-dir`, as
the user of the runner, so the next steps can read them (`ls -l` shows your uid).
`summary.md` (counts, then FAIL, WARN and SKIP with their reasons) is appended to
the job's step summary; text from the CSMS is escaped the way terminal text is, and
for Markdown on top of that.

**Uploading is left to the workflow.** The action does not call
`actions/upload-artifact`: an artifact name must be unique within a run, so an
action that uploaded would break a job that uses it twice (1.6 and 2.0.1), and the
name, the retention and the `if: always()` are the workflow's to choose. Add:

```yaml
- uses: actions/upload-artifact@<pinned sha> # pin it as this repository does
  if: always()
  with:
    name: ocpp-suite-1.6
    path: ocpp-cp-sim-results/
```

To see the JUnit file as a check, use a test-report action on `junit.xml`; this
repository does it with `mikepenz/action-junit-report` (`action-test.yml`), in a job
that is skipped for pull requests from forks. It writes the job summary and annotations
only: a check run of its own would be red whenever a template is expected to FAIL.

## Secrets

Secrets are never inputs, which a workflow log or a pull request could expose.
They are environment variables of the step, and the action hands them to the
container **by name** (`docker run -e NAME`), so no value is on a command line:

| Variable                      | Used for                                          |
| ----------------------------- | ------------------------------------------------- |
| `OCPP_CP_BASIC_AUTH_PASSWORD` | Basic Auth password (with `basic-auth-user`)      |
| `OCPP_CP_AUTHORIZATION_KEY`   | OCPP 1.6 security profile 1 / 2 authorization key |
| the names in `hook-env`       | whatever the profile's hooks need                 |

```yaml
- uses: shiv3/ocpp-cp-simulator@vX.Y.Z # the first release that contains the action, or later
  env:
    OCPP_CP_BASIC_AUTH_PASSWORD: ${{ secrets.CSMS_PASSWORD }}
  with:
    ws-url: wss://csms.example.com/ocpp
    cp-id: CI-CP-1
    basic-auth-user: CI-CP-1
```

The two `OCPP_CP_*` variables are read by `suite run` only (a flag on its command
line still wins) and their values go to the redaction of every output. A client
key is a file: `tls-key` mounts it read-only. A secret that a hook uses is
redacted when its variable name looks like a credential (`TOKEN`, `KEY`, `SECRET`,
`PASS`, ...), see [the CLI](cli.md#suite-run).

## Hooks

A hook starts in the image's `/app`; the checkout is mounted read-only at `/workspace`,
so a script kept in the repository is `/workspace/<path>`.

The profile's hooks run **inside the container**, as `sh -c`. The image is
`oven/bun` on Alpine and adds only `su-exec`, so a hook can rely on `sh`, the
busybox tools and `wget` (the image's own health check uses it) and on `bun`;
**`curl` and `jq` are not installed**. The self-test prints what the image has
(`action-test.yml`, "What the image has for a hook"). The image is not grown for
this. A hook that needs more than `wget` can post JSON with `bun -e`:

```yaml
hooks:
  default: >-
    wget -q -O /dev/null --header 'Content-Type: application/json'
    --post-data "{\"cpId\":\"$OCPP_CP_ID\",\"action\":\"$OCPP_CALL_ACTION\",\"payload\":$OCPP_CALL_PAYLOAD}"
    "$CSMS_COMMAND_URL"
```

`wget` here has no TLS support unless the image gets it: reach an HTTPS API with
`bun -e 'await fetch(process.env.URL, {method: "POST", ...})'` (the variable
comes in through `hook-env`). The `default` hook runs for every hook name that has
no command of its own (see [the profile](cli.md#suite-run)).

A variable a hook needs (a URL, a token) is listed in `hook-env` and set in the
step's `env:`; only listed names reach the container, and `PATH`, `HOME`, `LD_*`,
`BUN_*`, `NODE_*` and the image's own settings are refused.

## Networking

The container runs with `--network host` by default, so **`localhost` in the
profile and in `ws-url` is the runner's**: a CSMS started on the runner, or a
service container with a published port (`ports: ["9000:9000"]`), is reached at
`127.0.0.1:9000`. This works on Linux runners only, which is where docker is.

For a CSMS that is only reachable by its service-container name (the job runs in a
container, or the service has no published port), set `docker-network` to the
network the services are on (`${{ job.container.network }}`) and use the service's
name in `ws-url` and in the hooks.

## Which image runs

The action runs the image of its own release: `uses: shiv3/ocpp-cp-simulator@vX.Y.Z`
runs `ghcr.io/shiv3/ocpp-cp-simulator:X.Y.Z`. [`docker-publish.yml`](../../.github/workflows/docker-publish.yml)
tags a `vX.Y.Z` release as `X.Y.Z` and `X.Y`, and `X` from major 1 on (a `0` tag
does not exist). Only a release that contains `action.yml` can be used; every release
before the first one that does has no action to run. These refs work from there on:

| `uses: …@ref`                            | Image                 |
| ---------------------------------------- | --------------------- |
| `vX.Y.Z`, `vX.Y.Z-rc.1`                  | `X.Y.Z`, `X.Y.Z-rc.1` |
| `vX.Y`                                   | `X.Y`                 |
| `vX` from major 1 (if such a tag exists) | `X`                   |
| `v0`                                     | refused: no image `0` |
| a branch (`main`), a commit SHA          | refused               |

A branch or a commit has no release image, and `latest` is whatever `main` built
last, so the action **fails with a message** instead of using it: set `image` to
what you built (`image: ocpp-cp-sim:ci` after a `docker build`, as the self-test
does) or to a published tag. Pin the action to a release tag, or to a commit SHA
together with `image:` naming the matching version.

## No moving major tag

There is no moving major tag (`v1`) while releases are 0.x. Pin a full release tag.

## Testing the action

`action-test.yml` builds the image from the checkout, starts the e2e CSMS
(`gocpp-csms` in its `serve` mode, pinned in `e2e/suite/gocpp-csms.version`, built by `e2e/support/buildCsms.ts` as `e2e.yml` builds it) and
runs the action from `./` for 1.6 and 2.0.1, with a case that must fail (exit 1; it runs against a second CSMS that accepts every token, so the Authorize refusal its template waits for never comes), a
skipped template with and without `fail-on-skip`, a bad argument caught by the
action and one caught by the suite (exit 2) a hostile input and a Basic
Auth password from the environment, checking each exit status and the reports. A second
job runs the full `cert16-*` and `cert201-*` sets and checks them against the
known-deviations ledger `e2e/csms-peers/gocpp/deviations.yaml`
(`scripts/check-suite-deviations.ts`, the full-set check behind the shipped `deviations` input; see [CSMS peers](csms-peers.md#the-known-deviations-ledger)):
a template that does not pass and is not listed, or that ends differently from its
entry, fails the job. It has read-only permissions and
no secrets, so it runs for pull requests from forks.
