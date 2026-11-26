#!/usr/bin/env bash
set -euo pipefail

ACTUAL_CONTAINER="finance-test-actual"
IMPORTER_CONTAINER="finance-test-importer"
NETWORK="finance-test-net"
VOLUMES=(finance_test_import_state finance_test_data)

if [ "$(docker inspect -f '{{.State.Paused}}' finance-actual 2>/dev/null || true)" = "true" ]; then
  docker unpause finance-actual >/dev/null 2>&1 || true
  echo "Unpaused production Actual."
fi

docker rm -f "$IMPORTER_CONTAINER" "$ACTUAL_CONTAINER" >/dev/null 2>&1 || true
docker network rm "$NETWORK" >/dev/null 2>&1 || true

for volume in "${VOLUMES[@]}"; do
  docker volume rm -f "$volume" >/dev/null 2>&1 || true
done

echo "Removed throwaway finance test containers, network and volumes."
echo "Production finance volumes were not touched."
