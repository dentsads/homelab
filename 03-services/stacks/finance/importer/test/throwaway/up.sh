#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMPORTER_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

PROD_CONTAINER="${PROD_CONTAINER:-finance-actual}"
PROD_VOLUME="${PROD_VOLUME:-finance_data}"
ACTUAL_IMAGE="${ACTUAL_IMAGE:-actualbudget/actual-server:26.11.0}"
IMPORTER_IMAGE="${IMPORTER_IMAGE:-finance-bank-importer:test}"

TEST_ACTUAL_CONTAINER="finance-test-actual"
TEST_IMPORTER_CONTAINER="finance-test-importer"
TEST_NETWORK="finance-test-net"
TEST_DATA_VOLUME="finance_test_data"
TEST_STATE_VOLUME="finance_test_import_state"

TEST_ACTUAL_PASSWORD="${TEST_ACTUAL_PASSWORD:-test-password-123}"
TEST_APP_PASSWORD="${TEST_APP_PASSWORD:-test-import-password}"
TEST_ACCOUNT_NAME="${TEST_ACCOUNT_NAME:-Test Bank Import $(date +%s)}"

if ! docker volume inspect "$PROD_VOLUME" >/dev/null 2>&1; then
  echo "Production volume '$PROD_VOLUME' does not exist." >&2
  exit 1
fi

"$SCRIPT_DIR/down.sh" >/dev/null

docker network create "$TEST_NETWORK" >/dev/null
docker volume create "$TEST_DATA_VOLUME" >/dev/null
docker volume create "$TEST_STATE_VOLUME" >/dev/null

PROD_WAS_RUNNING=0
cleanup() {
  if [ "$PROD_WAS_RUNNING" = "1" ]; then
    docker unpause "$PROD_CONTAINER" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [ "$(docker inspect -f '{{.State.Running}}' "$PROD_CONTAINER" 2>/dev/null || true)" = "true" ]; then
  echo "Pausing production Actual briefly to copy a consistent data snapshot..."
  docker pause "$PROD_CONTAINER" >/dev/null
  PROD_WAS_RUNNING=1
fi

docker run --rm \
  -v "$PROD_VOLUME:/from:ro" \
  -v "$TEST_DATA_VOLUME:/to" \
  alpine:3.24.3 \
  sh -c 'cp -a /from/. /to/'

cleanup
trap - EXIT

echo "Starting throwaway Actual server on 127.0.0.1:18086..."
docker run -d \
  --name "$TEST_ACTUAL_CONTAINER" \
  --network "$TEST_NETWORK" \
  -p 127.0.0.1:18086:5006 \
  -e ACTUAL_PORT=5006 \
  -v "$TEST_DATA_VOLUME:/data" \
  "$ACTUAL_IMAGE" >/dev/null

for _ in $(seq 1 60); do
  if docker exec "$TEST_ACTUAL_CONTAINER" node /app/scripts/health-check.js >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if ! docker exec "$TEST_ACTUAL_CONTAINER" node /app/scripts/health-check.js >/dev/null 2>&1; then
  echo "Throwaway Actual server did not become healthy. Check: docker logs $TEST_ACTUAL_CONTAINER" >&2
  exit 1
fi

echo "Resetting the copied server password (production is unaffected)..."
ACCOUNT_CHUNK="$(docker exec "$TEST_ACTUAL_CONTAINER" sh -c 'ls /app/chunks/account-db-*.js | head -1')"
docker exec -w /app -e TEST_PASSWORD="$TEST_ACTUAL_PASSWORD" "$TEST_ACTUAL_CONTAINER" \
  node --input-type=module -e "
import { _ as changePassword, d as needsBootstrap, t as bootstrap } from '${ACCOUNT_CHUNK}';
const password = process.env.TEST_PASSWORD;
const result = needsBootstrap()
  ? await bootstrap({ password })
  : await changePassword(password);
if (result.error) {
  console.error(result.error);
  process.exit(1);
}
"

GROUP_PATH="$(docker run --rm -v "$TEST_DATA_VOLUME:/data" alpine:3.24.3 sh -c 'ls -t /data/user-files/group-*.sqlite 2>/dev/null | head -1' || true)"
if [ -z "$GROUP_PATH" ]; then
  echo "Could not determine the budget sync id from the copied volume." >&2
  echo "Expected a file like /data/user-files/group-<sync-id>.sqlite." >&2
  exit 1
fi
SYNC_ID="$(basename "$GROUP_PATH")"
SYNC_ID="${SYNC_ID#group-}"
SYNC_ID="${SYNC_ID%.sqlite}"

echo "Building importer image..."
docker build -q -t "$IMPORTER_IMAGE" "$IMPORTER_DIR" >/dev/null

echo "Starting throwaway importer on 127.0.0.1:18088..."
E2E_ENV=()
if [ -n "${ACTUAL_E2E_PASSWORD:-}" ]; then
  E2E_ENV+=("-e" "ACTUAL_E2E_PASSWORD=$ACTUAL_E2E_PASSWORD")
fi

docker create \
  --name "$TEST_IMPORTER_CONTAINER" \
  --network "$TEST_NETWORK" \
  -p 127.0.0.1:18088:8088 \
  -v "$TEST_STATE_VOLUME:/state" \
  -e PORT=8088 \
  -e DATA_DIR=/state \
  -e ACTUAL_SERVER_URL="http://$TEST_ACTUAL_CONTAINER:5006" \
  -e ACTUAL_BUDGET_SYNC_ID="$SYNC_ID" \
  -e ACTUAL_SERVER_PASSWORD="$TEST_ACTUAL_PASSWORD" \
  -e HMAC_PEPPER="test-pepper-$(date +%s)-$RANDOM-$RANDOM" \
  -e SESSION_SECRET="test-session-$(date +%s)-$RANDOM-$RANDOM" \
  -e APP_PASSWORD="$TEST_APP_PASSWORD" \
  -e COOKIE_SECURE=false \
  -e LOG_LEVEL="${LOG_LEVEL:-info}" \
  -e BANK_PROFILE_PATH=/app/test/bank-profile.test.json \
  "${E2E_ENV[@]}" \
  "$IMPORTER_IMAGE" >/dev/null

docker cp "$IMPORTER_DIR/test" "$TEST_IMPORTER_CONTAINER:/app/test"
docker start "$TEST_IMPORTER_CONTAINER" >/dev/null

for _ in $(seq 1 90); do
  if docker exec "$TEST_IMPORTER_CONTAINER" node -e 'fetch("http://127.0.0.1:8088/healthz").then(r=>r.json()).then(d=>process.exit(d.actual&&d.actual.ready?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if ! docker exec "$TEST_IMPORTER_CONTAINER" node -e 'fetch("http://127.0.0.1:8088/healthz").then(r=>r.json()).then(d=>process.exit(d.actual&&d.actual.ready?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1; then
  echo "Throwaway importer did not connect to Actual. Check: docker logs $TEST_IMPORTER_CONTAINER" >&2
  exit 1
fi

echo "Creating test account '$TEST_ACCOUNT_NAME' in the throwaway budget..."
docker exec \
  -e SYNC_ID="$SYNC_ID" \
  -e ACCOUNT_NAME="$TEST_ACCOUNT_NAME" \
  "$TEST_IMPORTER_CONTAINER" \
  sh -c 'mkdir -p /tmp/actual-admin && exec node /app/test/throwaway/create-account.js' >/dev/null

echo "Running end-to-end duplicate-protection test..."
docker exec -i \
  -e BASE_URL=http://127.0.0.1:8088 \
  -e APP_PASSWORD="$TEST_APP_PASSWORD" \
  -e ACCOUNT_NAME="$TEST_ACCOUNT_NAME" \
  -e FIXTURE_DIR=/app/test/fixtures \
  "$TEST_IMPORTER_CONTAINER" \
  node /app/test/e2e.js

cat <<EOF

Throwaway environment is running.

  Importer: http://127.0.0.1:18088
  Password: $TEST_APP_PASSWORD
  Actual:   http://127.0.0.1:18086
  Actual password: $TEST_ACTUAL_PASSWORD
  Test budget sync id: $SYNC_ID
  Test account: $TEST_ACCOUNT_NAME

If the ports are not reachable from your workstation, tunnel them:
  ssh -L 18088:127.0.0.1:18088 -L 18086:127.0.0.1:18086 <docker-host>

Tear down with:
  $SCRIPT_DIR/down.sh
EOF
