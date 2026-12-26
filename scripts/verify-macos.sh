#!/usr/bin/env bash
# Build the unsigned arm64 .app on an Apple Silicon Mac and run the Stage 0 checks.
# electron-builder writes release/mac-arm64/<productFilename>.app. productFilename
# is executableName when set (flow.app with this repo) and productName otherwise.
#
# --locate-only skips the platform, install, and package steps and prints the
# bundle and executable it would launch. Used to dry-run the lookup.
set -euo pipefail

cd "$(dirname "$0")/.."

locate_only=0
if [[ "${1:-}" == "--locate-only" ]]; then
  locate_only=1
fi

yaml_top() {
  local key="$1"
  local file="$2"
  awk -v key="$key" '
    /^[[:space:]]/ { next }
    index($0, key ":") == 1 {
      sub("^" key ":[[:space:]]*", "")
      gsub(/^["'\'']|["'\'']$/, "")
      gsub(/[[:space:]]+$/, "")
      print
      exit
    }
  ' "$file"
}

product_name="$(yaml_top productName electron-builder.yml)"
executable_name="$(yaml_top executableName electron-builder.yml)"
if [[ -z "${product_name}" ]]; then
  product_name="Karto"
fi
if [[ -z "${executable_name}" ]]; then
  executable_name="${product_name}"
fi

apps=()

append_apps_from() {
  local dir="$1"
  local entry
  local existing
  local seen
  [[ -d "${dir}" ]] || return 0
  shopt -s nullglob
  for entry in "${dir}"/*.app "${dir}"/*.App; do
    [[ -d "${entry}" ]] || continue
    seen=0
    if [[ ${#apps[@]} -gt 0 ]]; then
      for existing in "${apps[@]}"; do
        if [[ "${existing}" == "${entry}" ]]; then
          seen=1
          break
        fi
      done
    fi
    if [[ "${seen}" -eq 0 ]]; then
      apps+=("${entry}")
    fi
  done
  shopt -u nullglob
}

pick_named() {
  local want="$1"
  local exact="$2"
  local candidate
  local base
  local left
  local right
  [[ -n "${want}" ]] || return 1
  [[ ${#apps[@]} -gt 0 ]] || return 1
  for candidate in "${apps[@]}"; do
    base="$(basename "${candidate}")"
    if [[ "${exact}" -eq 1 ]]; then
      if [[ "${base}" == "${want}.app" ]]; then
        printf '%s\n' "${candidate}"
        return 0
      fi
    else
      left="$(printf '%s' "${base}" | tr '[:upper:]' '[:lower:]')"
      right="$(printf '%s' "${want}.app" | tr '[:upper:]' '[:lower:]')"
      if [[ "${left}" == "${right}" ]]; then
        printf '%s\n' "${candidate}"
        return 0
      fi
    fi
  done
  return 1
}

choose_app() {
  local chosen=""
  chosen="$(pick_named "${product_name}" 1 || true)"
  if [[ -z "${chosen}" ]]; then
    chosen="$(pick_named "${executable_name}" 1 || true)"
  fi
  if [[ -z "${chosen}" ]]; then
    chosen="$(pick_named "${product_name}" 0 || true)"
  fi
  if [[ -z "${chosen}" ]]; then
    chosen="$(pick_named "${executable_name}" 0 || true)"
  fi
  if [[ -n "${chosen}" ]]; then
    printf '%s\n' "${chosen}"
    return 0
  fi
  if [[ ${#apps[@]} -eq 1 ]]; then
    echo "Using the only app bundle found: ${apps[0]}" >&2
    printf '%s\n' "${apps[0]}"
    return 0
  fi
  return 1
}

plist_executable() {
  local plist="$1"
  [[ -f "${plist}" ]] || return 0
  awk '
    /<key>CFBundleExecutable<\/key>/ { grab = 1; next }
    grab && /<string>/ {
      sub(/^.*<string>/, "")
      sub(/<\/string>.*$/, "")
      print
      exit
    }
  ' "${plist}"
}

resolve_binary() {
  local bundle="$1"
  local from_plist
  local name
  local candidate
  from_plist="$(plist_executable "${bundle}/Contents/Info.plist")"
  for name in "${from_plist}" "${executable_name}" "${product_name}" "flow" "Karto"; do
    [[ -n "${name}" ]] || continue
    candidate="${bundle}/Contents/MacOS/${name}"
    if [[ -f "${candidate}" && -x "${candidate}" ]]; then
      printf '%s\n' "${candidate}"
      return 0
    fi
  done
  return 1
}

explain_missing() {
  echo "Packaging finished without a usable .app under release/."
  echo "productName=${product_name} executableName=${executable_name}"
  echo "Expected release/mac-arm64/${product_name}.app or release/mac-arm64/${executable_name}.app."
  echo "Contents of release/:"
  if [[ -d release ]]; then
    find release -maxdepth 3 -print
  else
    echo "(release/ does not exist)"
  fi
}

locate_packaged_app() {
  local root
  app=""
  binary=""
  for root in release/mac-arm64 release/mac; do
    apps=()
    append_apps_from "${root}"
    if [[ ${#apps[@]} -eq 0 ]]; then
      continue
    fi
    if ! app="$(choose_app)"; then
      echo "${root} contains .app bundles, and none match productName (${product_name}) or executableName (${executable_name})."
      explain_missing
      return 1
    fi
    if ! binary="$(resolve_binary "${app}")"; then
      echo "Could not find the executable inside ${app}/Contents/MacOS."
      echo "Expected CFBundleExecutable, ${executable_name}, or ${product_name}."
      if [[ -d "${app}/Contents/MacOS" ]]; then
        find "${app}/Contents/MacOS" -maxdepth 1 -print
      else
        echo "${app}/Contents/MacOS does not exist."
      fi
      return 1
    fi
    return 0
  done
  explain_missing
  return 1
}

if [[ "${locate_only}" -eq 1 ]]; then
  locate_packaged_app
  echo "app=${app}"
  echo "binary=${binary}"
  exit 0
fi

echo "Karto macOS arm64 verification"
echo "productName=${product_name} executableName=${executable_name}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Run this on macOS. This machine is $(uname -s)."
  exit 1
fi

if [[ "$(uname -m)" != "arm64" ]]; then
  echo "Expected Apple Silicon (arm64). This machine is $(uname -m)."
  echo "Intel Macs are outside the Stage 0 target."
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22.12 or newer is required."
  exit 1
fi

node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 12)) { console.error("Node.js " + process.versions.node + " is older than 22.12."); process.exit(1) }'

if ! xcode-select -p >/dev/null 2>&1; then
  echo "Xcode Command Line Tools are not installed. better-sqlite3 may fail to rebuild for Electron."
  echo "Install them with: xcode-select --install"
  exit 1
fi

export CSC_IDENTITY_AUTO_DISCOVERY=false

echo "Installing dependencies from the lockfile"
npm ci

echo "Running unit tests"
npm test

echo "Packaging the arm64 .app (unsigned dir target)"
npm run package:mac

locate_packaged_app

echo "Running packaged smoke: ${binary} --smoke"
set +e
"${binary}" --smoke
smoke_status=$?
set -e
if [[ "${smoke_status}" -ne 0 ]]; then
  echo "Packaged smoke failed with exit ${smoke_status}."
  exit 1
fi

echo "Running the real Codex probe"
set +e
npm run probe:codex
probe_status=$?
set -e

echo
if [[ "${probe_status}" -eq 0 ]]; then
  echo "Native checks passed and Codex returned a real turn."
  exit 0
fi
if [[ "${probe_status}" -eq 2 ]]; then
  echo "Native checks passed. The Codex probe recorded a blocker above."
  echo "Sign in with the Codex CLI, then run: npm run probe:codex"
  exit 2
fi

echo "Native checks passed. Only the Codex probe failed (exit ${probe_status})."
echo "The packaged app already passed. Re-run just the probe with: npm run probe:codex"
exit "${probe_status}"
