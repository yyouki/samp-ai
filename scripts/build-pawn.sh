#!/usr/bin/env bash
set -Eeuo pipefail

# Pinned toolchain versions: update these only with a tested dependency change.
readonly PAWN_COMPILER_VERSION="3.10.11"
readonly PAWN_COMPILER_URL="https://github.com/openmultiplayer/compiler/releases/download/v3.10.11/pawnc-3.10.11-linux.tar.gz"
readonly PAWN_COMPILER_SHA256="13977433acb1dfb23e3ec6354f622115d5073e97aced9395058a9db59d2564c2"
readonly OMP_STDLIB_SHA="17c1b0191195cb0b59a820135fbca622c84129dd"
readonly JSON_PARSER_SHA="deb7a60a40cc95f734611deb6b9c1b2a9d457949"
readonly HTTPS_SAMP_VERSION="v1.0.0"
readonly HTTPS_SAMP_URL="https://github.com/NullSablex/https_samp/releases/download/v1.0.0/https_samp.inc"
readonly HTTPS_SAMP_SHA256="2e0e982502b22b624598cf5735e131cb060ed8ab961f4c5f69e50265dc91188e"

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
if [[ -z "${PAWN_BUILD_ROOT:-}" ]]; then
  PAWN_BUILD_ROOT="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/samp-ai-pawn-build"
fi
if [[ -z "${1:-}" ]]; then
  OUTPUT_DIR="$ROOT_DIR/artifacts/pawn"
else
  OUTPUT_DIR="$1"
fi
BUILD_ROOT="$PAWN_BUILD_ROOT"
TOOLCHAIN_DIR="$BUILD_ROOT/compiler"
INCLUDE_ROOT="$BUILD_ROOT/include"
DOWNLOAD_DIR="$BUILD_ROOT/downloads"

mkdir -p "$TOOLCHAIN_DIR" "$INCLUDE_ROOT" "$DOWNLOAD_DIR" "$OUTPUT_DIR"

download() {
  local url="$1"
  local output="$2"
  curl --fail --location --retry 3 --retry-delay 2 --silent --show-error "$url" --output "$output"
}

extract_github_repo() {
  local repo="$1"
  local revision="$2"
  local destination="$3"
  local archive="$DOWNLOAD_DIR/$(echo "$repo" | tr '/' '-')-$revision.tar.gz"
  download "https://codeload.github.com/$repo/tar.gz/$revision" "$archive"
  mkdir -p "$destination"
  tar -xzf "$archive" --strip-components=1 -C "$destination"
}

echo "Downloading pinned Pawn compiler $PAWN_COMPILER_VERSION..."
COMPILER_ARCHIVE="$DOWNLOAD_DIR/pawnc-$PAWN_COMPILER_VERSION-linux.tar.gz"
download "$PAWN_COMPILER_URL" "$COMPILER_ARCHIVE"
echo "$PAWN_COMPILER_SHA256  $COMPILER_ARCHIVE" | sha256sum --check --status

tar -xzf "$COMPILER_ARCHIVE" -C "$TOOLCHAIN_DIR"
PAWNCC="$(find "$TOOLCHAIN_DIR" -type f -name pawncc -print -quit)"
if [[ -z "$PAWNCC" ]]; then
  echo "::error::pawncc was not found inside the official compiler archive."
  find "$TOOLCHAIN_DIR" -maxdepth 4 -type f -print
  exit 1
fi
chmod +x "$PAWNCC"
PAWNCC_DIR="$(dirname "$PAWNCC")"
PAWN_LIB_FILE="$(find "$TOOLCHAIN_DIR" -type f -name libpawnc.so -print -quit)"
if [[ -z "$PAWN_LIB_FILE" ]]; then
  echo "::error::libpawnc.so was not found inside the official compiler archive."
  find "$TOOLCHAIN_DIR" -maxdepth 5 -type f -print
  exit 1
fi
PAWN_LIB_DIR="$(dirname "$PAWN_LIB_FILE")"
export LD_LIBRARY_PATH="$PAWN_LIB_DIR:$PAWNCC_DIR:${LD_LIBRARY_PATH:-}"
if ldd "$PAWNCC" | grep -q "not found"; then
  echo "::error::The Pawn compiler still has unresolved shared-library dependencies."
  ldd "$PAWNCC"
  exit 1
fi
echo "Using compiler: $PAWNCC"
echo "Using compiler libraries: $PAWN_LIB_DIR"

echo "Downloading pinned HTTPS and JSON Pawn includes..."
download "$HTTPS_SAMP_URL" "$INCLUDE_ROOT/https_samp.inc"
echo "$HTTPS_SAMP_SHA256  $INCLUDE_ROOT/https_samp.inc" | sha256sum --check --status
download "https://raw.githubusercontent.com/NimaBastani/pawn-json-parser/$JSON_PARSER_SHA/json_parser.inc" "$INCLUDE_ROOT/json_parser.inc"
# The parser references this pool limit in its static node table. Define it
# inside the include itself so it is available regardless of include order.
PARSER_PATCHED="$DOWNLOAD_DIR/json_parser.patched.inc"
awk '
  /#if !defined JSON_MAX_NODES/ { skip = 1; next }
  skip && /#endif/ { skip = 0; next }
  !skip {
    gsub(/JSON_MAX_NODES/, "4096")
    print
  }
' "$INCLUDE_ROOT/json_parser.inc" > "$PARSER_PATCHED"
mv "$PARSER_PATCHED" "$INCLUDE_ROOT/json_parser.inc"
if grep -q "JSON_MAX_NODES" "$INCLUDE_ROOT/json_parser.inc"; then
  echo "::error::Failed to patch JSON_MAX_NODES in the pinned JSON parser."
  exit 1
fi
echo "Patched JSON parser node pool to 4096 entries."

echo "Preparing open.mp standard includes and SA-MP compatibility mode..."
OMP_INCLUDE="$BUILD_ROOT/includes-openmp"
extract_github_repo "openmultiplayer/omp-stdlib" "$OMP_STDLIB_SHA" "$OMP_INCLUDE"
mkdir -p "$INCLUDE_ROOT/openmp"
cp "$OMP_INCLUDE"/*.inc "$INCLUDE_ROOT/openmp/"
cp "$INCLUDE_ROOT/https_samp.inc" "$INCLUDE_ROOT/openmp/"
cp "$INCLUDE_ROOT/json_parser.inc" "$INCLUDE_ROOT/openmp/"

SOURCE="$ROOT_DIR/adapters/pawn/samp_ai_adapter.pwn"
if [[ ! -f "$SOURCE" ]]; then
  echo "::error::Pawn adapter source not found: $SOURCE"
  exit 1
fi

compile_target() {
  local target="$1"
  local includes="$2"
  local target_mode="$3"
  local target_dir="$OUTPUT_DIR/$target"
  local output="$target_dir/samp_ai_adapter.amx"
  local generated_source="$BUILD_ROOT/$target-samp_ai_adapter.pwn"

  mkdir -p "$target_dir"
  : > "$generated_source"
  # Both targets use the open.mp standard include package's SA-MP-compatible
  # native surface. The runtime target changes only the output artifact name.
  printf '#define OPEN_MP_NO_WRAPPER_WARNING\n#define SAMP_AI_OPEN_MP\n#define SAMP_COMPAT\n#define MIXED_SPELLINGS\n' > "$generated_source"
  cat "$SOURCE" >> "$generated_source"

  echo "Generated target preamble for $target:"
  sed -n '1,4p' "$generated_source"
  echo "Generated editor callback for $target:"
  grep -n -A8 -B2 "OnPlayerEditObject" "$generated_source" | head -n 24 || true
  echo "Included callback prototypes for $target:"
  grep -R -n "forward OnPlayerEditObject" "$includes" "$INCLUDE_ROOT" 2>/dev/null | head -n 8 || true
  echo "EDIT_RESPONSE macro definitions for $target:"
  grep -R -n "#define EDIT_RESPONSE" "$includes" "$INCLUDE_ROOT" 2>/dev/null | head -n 8 || true

  echo "Compiling Pawn adapter for $target..."
  "$PAWNCC" \
    "-i$includes" \
    "-i$INCLUDE_ROOT" \
    -d0 \
    -O2 \
    -Z \
    "-o$output" \
    "$generated_source"

  if [[ ! -s "$output" ]]; then
    echo "::error::Compiler did not produce $output"
    exit 1
  fi
  echo "Built $output ($(stat -c '%s' "$output") bytes)"
}

# SA-MP uses the open.mp standard include package in legacy compatibility mode.
# The temporary preamble selects the matching callback prototype before includes load.
compile_target "samp" "$INCLUDE_ROOT/openmp" "samp"
compile_target "openmp" "$INCLUDE_ROOT/openmp" "openmp"

PROBE_SOURCE="$ROOT_DIR/adapters/pawn/textdraw_native_probe.pwn"
if [[ ! -f "$PROBE_SOURCE" ]]; then
  echo "::error::TextDraw native probe source not found: $PROBE_SOURCE"
  exit 1
fi

compile_probe_target() {
  local target="$1"
  local includes="$2"
  local target_dir="$OUTPUT_DIR/$target"
  local output="$target_dir/textdraw_native_probe.amx"
  local generated_source="$BUILD_ROOT/$target-textdraw_native_probe.pwn"

  mkdir -p "$target_dir"
  printf '#define OPEN_MP_NO_WRAPPER_WARNING\n#define SAMP_AI_OPEN_MP\n#define SAMP_COMPAT\n#define MIXED_SPELLINGS\n' > "$generated_source"
  if [[ "$target" == "samp" ]]; then
    printf '#define SAMP_AI_PROBE_TARGET_SAMP_COMPAT\n' >> "$generated_source"
  else
    printf '#define SAMP_AI_PROBE_TARGET_OPEN_MP\n' >> "$generated_source"
  fi
  cat "$PROBE_SOURCE" >> "$generated_source"

  echo "Compiling standalone TextDraw native probe for $target..."
  "$PAWNCC" \
    "-i$includes" \
    "-i$INCLUDE_ROOT" \
    -d0 \
    -O2 \
    -Z \
    "-o$output" \
    "$generated_source"

  if [[ ! -s "$output" ]]; then
    echo "::error::Compiler did not produce $output"
    exit 1
  fi
  # Preserve the exact generated source passed to pawncc for later verification.
  cp "$generated_source" "$target_dir/textdraw_native_probe.generated.pwn"
  echo "Built $output ($(stat -c '%s' "$output") bytes)"
}

compile_probe_target "samp" "$INCLUDE_ROOT/openmp"
compile_probe_target "openmp" "$INCLUDE_ROOT/openmp"

# Hash both the checked-in source and the exact preprocessed Pawn inputs/AMX outputs.
# The report generator selects the target-specific entries from build-info.txt.
PROBE_SOURCE_SHA256="$(sha256sum "$PROBE_SOURCE" | awk '{print $1}')"
SAMP_PROBE_COMPILER_INPUT_SHA256="$(sha256sum "$BUILD_ROOT/samp-textdraw_native_probe.pwn" | awk '{print $1}')"
SAMP_PROBE_ARTIFACT_SHA256="$(sha256sum "$OUTPUT_DIR/samp/textdraw_native_probe.amx" | awk '{print $1}')"
OPENMP_PROBE_COMPILER_INPUT_SHA256="$(sha256sum "$BUILD_ROOT/openmp-textdraw_native_probe.pwn" | awk '{print $1}')"
OPENMP_PROBE_ARTIFACT_SHA256="$(sha256sum "$OUTPUT_DIR/openmp/textdraw_native_probe.amx" | awk '{print $1}')"
BUILD_SOURCE_COMMIT="${GITHUB_SHA:-$(git -C "$ROOT_DIR" rev-parse HEAD 2>/dev/null || printf 'local')}"

cat > "$OUTPUT_DIR/build-info.txt" <<EOF
SAMP.AI Pawn build provenance
Source commit: $BUILD_SOURCE_COMMIT
Pawn compiler: openmultiplayer/compiler v$PAWN_COMPILER_VERSION
SA-MP target: openmultiplayer/omp-stdlib@$OMP_STDLIB_SHA (SA-MP-compatible native surface)
open.mp target: openmultiplayer/omp-stdlib@$OMP_STDLIB_SHA
TextDraw probe source SHA-256: $PROBE_SOURCE_SHA256
SA-MP TextDraw probe compiler input: samp/textdraw_native_probe.generated.pwn
SA-MP TextDraw probe compiler input SHA-256: $SAMP_PROBE_COMPILER_INPUT_SHA256
SA-MP TextDraw probe artifact: samp/textdraw_native_probe.amx
SA-MP TextDraw probe artifact SHA-256: $SAMP_PROBE_ARTIFACT_SHA256
open.mp TextDraw probe compiler input: openmp/textdraw_native_probe.generated.pwn
open.mp TextDraw probe compiler input SHA-256: $OPENMP_PROBE_COMPILER_INPUT_SHA256
open.mp TextDraw probe artifact: openmp/textdraw_native_probe.amx
open.mp TextDraw probe artifact SHA-256: $OPENMP_PROBE_ARTIFACT_SHA256
TextDraw probe artifacts: $OUTPUT_DIR/{samp,openmp}/textdraw_native_probe.amx (opt-in test filterscript)
HTTPS include: https_samp $HTTPS_SAMP_VERSION
JSON include: pawn-json-parser@$JSON_PARSER_SHA
EOF

echo "Pawn compilation finished successfully."
