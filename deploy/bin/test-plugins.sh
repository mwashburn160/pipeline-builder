#!/usr/bin/env bash
set -euo pipefail

# Validate all catalog plugins (deploy/plugins) and the managed toolchain
# release (deploy/toolchain — pipeline-bootstrap + cdk-synth). The spec schema, catalog metadata and Dockerfile
# rules (non-root final USER, no pipe-to-shell installers, every download through
# fetch-verified, …) are the ONE TypeScript implementation the upload API and
# publishers use — `pipeline-manager plugin validate --lint` — run per plugin.
# This script adds only what is specific to the repo tree (name = directory,
# category = parent directory, the files a catalog plugin must carry) and the
# optional Docker build + smoke run.
#
# Needs a built CLI: `npx nx run @pipeline-builder/pipeline-manager:post-compile` (or set
# PIPELINE_MANAGER to another invocation of it).
#
# Usage:
#   ./test-plugins.sh                       # test all plugins
#   ./test-plugins.sh language/java         # test a specific plugin
#   ./test-plugins.sh toolchain/cdk-synth   # test one half of the toolchain release
#   ./test-plugins.sh --spec-only           # only validate specs (no Docker checks)
#   ./test-plugins.sh --build               # build Docker images (slow)
#   PLUGINS_DIR=/tmp/p ./test-plugins.sh security/my-scan  # a tree outside the repo

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=common.sh
. "$SCRIPT_DIR/common.sh"

# PLUGINS_DIR overrides the catalog root (a `<category>/<plugin>` tree), e.g. to
# check a scaffold from `pipeline-manager plugin new` outside the repo.
# An overridden PLUGINS_DIR tests that tree alone: the toolchain root is part of
# this repo's tree, not of an outside catalog.
TEST_TOOLCHAIN=true
[ -n "${PLUGINS_DIR:-}" ] && TEST_TOOLCHAIN=false
PLUGINS_DIR="${PLUGINS_DIR:-$DEPLOY_DIR/plugins}"
SPEC_ONLY=false
BUILD_IMAGES=false
SPECIFIC_PLUGIN=""
# PASSED/FAILED/SKIPPED/ERRORS are read & mutated by common.sh's
# log_*/print_results/print_errors_and_exit (sourced-globals contract).
# shellcheck disable=SC2034
PASSED=0
# shellcheck disable=SC2034
FAILED=0
# shellcheck disable=SC2034
SKIPPED=0
# shellcheck disable=SC2034
ERRORS=()

# ---- Argument parsing ----

while [ $# -gt 0 ]; do
  case "$1" in
    --spec-only) SPEC_ONLY=true; shift ;;
    --build)     BUILD_IMAGES=true; shift ;;
    --help|-h)
      echo "Usage: $0 [options] [category/plugin]"
      echo ""
      echo "Options:"
      echo "  --spec-only  Only validate specs (no Docker checks)"
      echo "  --build      Build Docker images (slow, requires Docker)"
      echo "  category/plugin  Test a specific plugin (e.g., language/java)"
      exit 0
      ;;
    # Exactly one positional, and no bare `*)` catch-all: an unmatched `-flag`
    # would otherwise become the plugin name ("Plugin not found: --spec-onyl")
    # and a second path would silently replace the first, so the run tested one
    # plugin and reported success for the set.
    -*) echo "Unknown option: $1" >&2; exit 1 ;;
    *) [ -z "$SPECIFIC_PLUGIN" ] || { echo "Unexpected argument: $1 (plugin already set to '$SPECIFIC_PLUGIN')" >&2; exit 1; }
       SPECIFIC_PLUGIN="$1"; shift ;;
  esac
done

# ---- CLI --------------------------------------------------------------------

# shellcheck disable=SC2206  # a command line, split on purpose
PIPELINE_MANAGER=(${PIPELINE_MANAGER:-node "$DEPLOY_DIR/../packages/pipeline-manager/dist/cli.js"})

# _lint_plugin <plugin_dir> <fqn> — the CLI's findings as PASS/WARN/FAIL lines.
# Everything it reports is an error except warnings (medium heuristics, the
# multi-line-command `set -e` hint). --spec-only drops the Dockerfile findings.
_lint_plugin() {
  local plugin_dir="$1" fqn="$2" report line
  report="$("${PIPELINE_MANAGER[@]}" --quiet plugin validate --dir "$plugin_dir" --lint --json 2>/dev/null || true)"
  if [ -z "$report" ]; then
    log_fail "pipeline-manager plugin validate produced no report" "$fqn"
    return
  fi
  while IFS= read -r line; do
    case "$line" in
      FAIL$'\t'*) log_fail "${line#FAIL$'\t'}" "$fqn" ;;
      WARN$'\t'*) log_warn "${line#WARN$'\t'}" ;;
      PASS$'\t'*) log_pass "${line#PASS$'\t'}" ;;
    esac
  done < <(SPEC_ONLY="$SPEC_ONLY" node -e '
    let raw = ""; process.stdin.on("data", (d) => (raw += d)).on("end", () => {
      let r;
      try { r = JSON.parse(raw); } catch { console.log("FAIL\tpipeline-manager plugin validate: unparseable report"); return; }
      const specOnly = process.env.SPEC_ONLY === "true";
      const keep = (m) => !(specOnly && m.startsWith("Dockerfile:"));
      const fails = [
        ...r.problems,
        ...r.catalog.filter((f) => f.error).map((f) => `catalog: ${f.field} would be blank — ${f.error}`),
        ...r.lint.filter((l) => l.level === "error").map((l) => l.message),
        ...r.heuristics.filter((h) => h.severity === "high").map((h) => `heuristics: ${h.message} (${h.path}:${h.line})`),
      ].filter(keep);
      const warns = [
        ...r.lint.filter((l) => l.level === "warning").map((l) => l.message),
        ...r.heuristics.filter((h) => h.severity === "medium").map((h) => `heuristics: ${h.message} (${h.path}:${h.line})`),
      ].filter(keep);
      for (const m of fails) console.log(`FAIL\t${m}`);
      for (const m of warns) console.log(`WARN\t${m}`);
      if (!fails.length) console.log(`PASS\tplugin validate --lint${specOnly ? " (spec only)" : ""}`);
    });' <<<"$report")
}

# Each plugin README documents its build args in a table row shaped
#   | `TOOL_VERSION` | `1.2.3` | ... |
# Those numbers are hand-written, so they drift silently every time a pin moves:
# a sweep found 9 stale rows across the catalog, two of which had been wrong for
# several bumps (terraform said 1.16.4 against a 1.17.1 pin; checkstyle said
# 14.1.0 against 14.3.0). Nothing failed, because the README is not an input to
# anything. Compare each documented default against the Dockerfile ARG it names
# and fail on a mismatch; a README row that does not correspond to any ARG, and
# an ARG with no row, are both fine (not every arg is worth documenting).
_check_readme_build_args() {
  local plugin_dir="$1" fqn="$2"
  local dockerfile="${plugin_dir}/Dockerfile" readme="${plugin_dir}/README.md"
  [ -f "$dockerfile" ] && [ -f "$readme" ] || return 0

  local drift=0 arg pin documented
  # Only ARGs whose value starts with a digit: a version, not a URL or a flag.
  while IFS='=' read -r arg pin; do
    [ -n "$arg" ] || continue
    documented=$(sed -n "s/^.*\\\`${arg}\\\`[[:space:]]*|[[:space:]]*\\\`\([^\\\`]*\)\\\`.*$/\1/p" "$readme" | head -1)
    [ -n "$documented" ] || continue
    if [ "$documented" != "$pin" ]; then
      log_fail "README says ${arg}=${documented} but Dockerfile pins ${pin}" "$fqn"
      drift=1
    fi
  done <<EOF
$(sed -n 's/^ARG \([A-Z0-9_]*_VERSION\)=\([0-9][^[:space:]]*\).*$/\1=\2/p' "$dockerfile")
EOF

  [ "$drift" -eq 0 ] && log_pass "README build-arg defaults match the Dockerfile"
  return 0
}

# ---- Repo-tree checks + optional build --------------------------------------

test_plugin() {
  local plugin_dir="${1%/}"
  local plugin_name category
  plugin_name="$(basename "$plugin_dir")"
  category="$(basename "$(dirname "$plugin_dir")")"
  local fqn="${category}/${plugin_name}"
  local specfile="${plugin_dir}/plugin-spec.yaml"
  local dockerfile="${plugin_dir}/Dockerfile"

  echo ""
  log_info "Testing ${fqn}"

  if [ ! -f "$specfile" ]; then
    log_fail "Missing plugin-spec.yaml" "$fqn"
    return
  fi

  # An absent field yields "" (get_spec_field's contract) and is reported as
  # THIS plugin's failure below — never as an abort of the whole run.
  local plugin_type
  plugin_type=$(get_spec_field pluginType "$specfile")
  # A BuildImage (pipeline-bootstrap) is not a step: no commands, no smoke test,
  # and it runs as root by design (global npm installs). It is gated by
  # build-plugin-images.sh's base stage and the deploy contracts instead.
  # Counted as SKIPPED: a run selecting only the BuildImage (a PR touching just
  # the CLI it bundles) is a deliberate skip, not "no plugins tested".
  if [ "$plugin_type" = "BuildImage" ]; then
    log_info "Skipping ${fqn} (pluginType: BuildImage — not a step plugin)"
    SKIPPED=$((SKIPPED + 1))
    return
  fi
  if [ "$plugin_type" != "ManualApprovalStep" ] && [ ! -f "$dockerfile" ]; then
    log_fail "Missing Dockerfile" "$fqn"
    return
  fi

  local spec_name spec_category
  spec_name=$(get_spec_field name "$specfile")
  if [ "$spec_name" != "$plugin_name" ]; then
    log_fail "Name mismatch: spec='${spec_name}' dir='${plugin_name}'" "$fqn"
  else
    log_pass "Name matches directory"
  fi
  spec_category=$(get_spec_field category "$specfile")
  # The toolchain root is not a category: its directories are the two managed
  # names, and their spec category is ordinary catalog metadata.
  if [ "$(dirname "$plugin_dir")" = "${TOOLCHAIN_DIR%/}" ]; then
    case " $MANAGED_TOOLCHAIN_PLUGINS " in
      *" $plugin_name "*) log_pass "Managed toolchain name" ;;
      *) log_fail "Not a managed toolchain name: '${plugin_name}' (deploy/toolchain holds only: ${MANAGED_TOOLCHAIN_PLUGINS})" "$fqn" ;;
    esac
  elif [ "$spec_category" != "$category" ]; then
    log_fail "Category mismatch: spec='${spec_category}' directory='${category}'" "$fqn"
  else
    log_pass "Category matches directory"
  fi
  _check_readme_build_args "$plugin_dir" "$fqn"
  _lint_plugin "$plugin_dir" "$fqn"

  # --build: docker build, launch, runtime uid != 0, and the spec's smokeTest.
  if [ "$BUILD_IMAGES" = true ] && [ "$SPEC_ONLY" = false ] && [ "$plugin_type" != "ManualApprovalStep" ]; then
    local tag="plugin-test-${fqn//\//-}:latest"
    local build_log
    build_log="$(mktemp)"
    log_info "Building Docker image: ${tag}"
    # Quiet on success, but keep the output: a bare "Docker build failed" in CI
    # says nothing about WHICH step broke, so the tail is printed on failure.
    if docker build --progress plain -t "$tag" "$plugin_dir" > "$build_log" 2>&1; then
      rm -f "$build_log"
      log_pass "Docker build successful"

      # Smoke test: actually run the image. Without this, a Dockerfile that
      # builds but produces an unrunnable image (broken ENTRYPOINT, missing
      # CMD shell, fs that 'cd /app' can't enter) reports PASS but blows up
      # at the first real CodeBuild execution.
      #
      # Default smoke test: launch bash, print OK. If plugin-spec.yaml has
      # a `smokeTest:` field, run that command too — gives plugin authors a
      # way to assert tool-specific invariants like `which snyk && snyk --version`.
      if docker run --rm --entrypoint=/bin/bash "$tag" -c 'echo OK' > /dev/null 2>&1; then
        log_pass "Image launches"
      else
        log_fail "Image fails to launch (broken CMD/ENTRYPOINT or shell)" "$fqn"
      fi

      # The image's effective runtime uid must not be root.
      local run_uid
      run_uid=$(docker run --rm --entrypoint=/bin/sh "$tag" -c 'id -u' 2>/dev/null || true)
      if [ -n "$run_uid" ] && [ "$run_uid" != "0" ]; then
        log_pass "Image runs as uid ${run_uid}"
      else
        log_fail "Image runs as root (uid '${run_uid}')" "$fqn"
      fi

      local smoke
      smoke=$(yq eval '.smokeTest // ""' "$specfile" 2>/dev/null)
      if [ -n "$smoke" ] && [ "$smoke" != "null" ]; then
        if docker run --rm --entrypoint=/bin/bash "$tag" -c "$smoke" > /dev/null 2>&1; then
          log_pass "Smoke test passed: ${smoke}"
        else
          log_fail "Smoke test failed: ${smoke}" "$fqn"
        fi
      fi

      docker rmi "$tag" > /dev/null 2>&1 || true
    else
      log_fail "Docker build failed" "$fqn"
      echo "    --- last 40 lines of the docker build for ${fqn} ---"
      tail -n 40 "$build_log" | sed 's/^/    | /'
      rm -f "$build_log"
    fi
  fi
}

# ---- Main ----

echo -e "${BLUE}Plugin Testing Framework${NC}"
echo "========================"
echo "  Plugins: ${PLUGINS_DIR}"
echo "  Mode:    $([ "$SPEC_ONLY" = true ] && echo "spec-only" || echo "full")$([ "$BUILD_IMAGES" = true ] && echo " +docker-build" || echo "")"

# The CLI must be built — without it every plugin would fail with "no report".
# --build also needs docker, and yq for the smokeTest lookup.
preflight node
if [ "${PIPELINE_MANAGER[0]}" = node ] && [ ! -f "${PIPELINE_MANAGER[1]}" ]; then
  echo -e "${RED}pipeline-manager is not built (${PIPELINE_MANAGER[1]}): run npx nx run @pipeline-builder/pipeline-manager:post-compile${NC}" >&2
  exit 1
fi
if [ "$BUILD_IMAGES" = true ]; then
  preflight docker yq
fi

if [ -n "$SPECIFIC_PLUGIN" ]; then
  plugin_path="${PLUGINS_DIR}/${SPECIFIC_PLUGIN}"
  case "$SPECIFIC_PLUGIN" in
    "$TOOLCHAIN_CATEGORY"/*) [ "$TEST_TOOLCHAIN" = true ] && plugin_path="${TOOLCHAIN_DIR}/${SPECIFIC_PLUGIN#*/}" ;;
  esac
  if [ -d "$plugin_path" ]; then
    test_plugin "$plugin_path"
  else
    echo -e "${RED}Plugin not found: ${SPECIFIC_PLUGIN}${NC}"
    exit 1
  fi
else
  if [ "$TEST_TOOLCHAIN" = true ]; then
    for _managed in $MANAGED_TOOLCHAIN_PLUGINS; do
      test_plugin "${TOOLCHAIN_DIR}/${_managed}"
    done
  fi
  for category_dir in "${PLUGINS_DIR}"/*/; do
    [ -d "$category_dir" ] || continue
    # Skip `_`-prefixed dirs (e.g. _base — shared base image, not a plugin).
    case "$(basename "$category_dir")" in _*) continue ;; esac
    for plugin_dir in "${category_dir}"/*/; do
      [ -d "$plugin_dir" ] || continue
      test_plugin "$plugin_dir"
    done
  done
fi

# ---- Summary ----

print_results

# Testing nothing is not a pass. An empty/mis-pointed PLUGINS_DIR makes the walk
# above match no plugin, and print_errors_and_exit would then print
# "All tests passed!" and exit 0 on an empty ERRORS[] — a green catalog gate
# that validated zero plugins.
if [ "$((PASSED + FAILED + SKIPPED))" -eq 0 ]; then
  echo -e "${RED}ERROR: no plugins were tested (is ${PLUGINS_DIR} populated?) — refusing to report success.${NC}" >&2
  exit 1
fi

print_errors_and_exit "All tests passed!"
