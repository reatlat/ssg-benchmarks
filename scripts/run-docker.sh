#!/usr/bin/env bash
# scripts/run-docker.sh — wrapper that runs the benchmark inside Docker
# with a fixed compute profile so cross-host comparisons are fair.
#
# Usage:
#   ./scripts/run-docker.sh                            # default: github profile, --quick
#   ./scripts/run-docker.sh --profile=laptop           # 4 CPU / 8 GB
#   ./scripts/run-docker.sh --profile=slim             # 1 CPU / 2 GB
#   ./scripts/run-docker.sh --profile=github -- --posts=500 --runs=5
#   ./scripts/run-docker.sh --profile=laptop -- --full
#
# Anything after `--` is passed verbatim to `node scripts/run-all.mjs`.
#
# Profiles:
#   github  — 2 CPU / 4 GB  (matches GH Actions ubuntu-latest defaults)
#   laptop  — 4 CPU / 8 GB  (mainstream laptop / cheap VPS)
#   slim    — 1 CPU / 2 GB  (worst-case, Raspberry Pi-class)

set -euo pipefail

PROFILE=github
ARGS=()
ORCH_ARGS=()
seen_dashes=0

for arg in "$@"; do
  if [[ "$seen_dashes" == 1 ]]; then
    ORCH_ARGS+=("$arg")
    continue
  fi
  case "$arg" in
    --)             seen_dashes=1 ;;
    --profile=*)    PROFILE="${arg#--profile=}" ;;
    -h|--help)
      sed -n '3,18p' "$0" | sed 's/^# //'
      exit 0
      ;;
    *)              ARGS+=("$arg") ;;
  esac
done

case "$PROFILE" in
  github) CPUS=2; MEM=4g ;;
  laptop) CPUS=4; MEM=8g ;;
  slim)   CPUS=1; MEM=2g ;;
  *)      echo "error: unknown profile '$PROFILE' (try github, laptop, slim)" >&2; exit 2 ;;
esac

REPO_ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
HOST_NAME="$(hostname -s 2>/dev/null || hostname)"
IMAGE=ssg-bench:latest

# Build image if missing
if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "==> Building $IMAGE (one-time, ~5-10 min)..."
  docker build -t "$IMAGE" "$REPO_ROOT"
fi

mkdir -p "$REPO_ROOT/results"

echo "==> Running benchmark inside Docker"
echo "    profile:  $PROFILE  (--cpus=$CPUS --memory=$MEM)"
echo "    host:     $HOST_NAME"
echo "    args:     ${ORCH_ARGS[*]:-(default: --quick)}"
echo

# --memory-swap=$MEM (== --memory) prevents Docker from using swap, which
# would let the container exceed its declared budget.
docker run \
  --rm \
  --cpus="$CPUS" \
  --memory="$MEM" \
  --memory-swap="$MEM" \
  -v "$REPO_ROOT/results:/app/results" \
  -e BENCH_PROFILE="$PROFILE" \
  -e BENCH_HOST="$HOST_NAME" \
  -e BENCH_CPUS="$CPUS" \
  -e BENCH_MEMORY="$MEM" \
  "$IMAGE" \
  node scripts/run-all.mjs "${ORCH_ARGS[@]:---quick}"

echo
echo "==> Done. Result JSONs in $REPO_ROOT/results/"
