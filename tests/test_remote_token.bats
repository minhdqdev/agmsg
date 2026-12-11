#!/usr/bin/env bats

load test_helper

TOKEN="test-token.0123456789"

setup() {
  setup_test_env
  export AGMSG_AGENT_PID=""
  unset AGMSG_REMOTE_TOKEN
  bash "$SCRIPTS/join.sh" testteam alice claude-code /tmp/project-a
  MOCK_AUTH_TOKEN="$TOKEN" MOCK_TEAM_CIPHER_PROFILE=none \
    python3 "$BATS_TEST_DIRNAME/helpers/mock_remote_server.py" 0 \
    </dev/null > "$TEST_SKILL_DIR/server.port" 2>"$TEST_SKILL_DIR/server.log" 3>&- &
  MOCK_SERVER_PID=$!
  wait_for_file_contains "$TEST_SKILL_DIR/server.port" '^[0-9][0-9]*$'
  ENDPOINT="http://127.0.0.1:$(cat "$TEST_SKILL_DIR/server.port")"
  printf '%s\n' "$TOKEN" > "$TEST_SKILL_DIR/token.in"
  STORED="$TEST_SKILL_DIR/run/remote-credentials/testteam/token"
}

teardown() {
  local pidfile pid
  for pidfile in "$TEST_SKILL_DIR"/run/remote-sync.*.pid; do
    [ -f "$pidfile" ] || continue
    pid="$(cat "$pidfile")"
    kill "$pid" 2>/dev/null || true
    wait_for_pid_exit "$pid"
  done
  kill "$MOCK_SERVER_PID" 2>/dev/null || true
  wait "$MOCK_SERVER_PID" 2>/dev/null || true
  teardown_test_env
}

connect() { run bash "$SCRIPTS/remote.sh" connect --no-e2ee --endpoint "$ENDPOINT" "$@" testteam; }

@test "token: connect without one is refused with the way to pass it" {
  connect
  [ "$status" -ne 0 ]
  [[ "$output" == *"HTTP 401"* ]]
  [[ "$output" == *"--token-file"* ]]
  [ ! -f "$STORED" ]
}

@test "token: connect stores it 0600, outside config.json, and never prints it" {
  connect --token-file "$TEST_SKILL_DIR/token.in"
  [ "$status" -eq 0 ]
  [[ "$output" != *"$TOKEN"* ]]
  [ "$(cat "$STORED")" = "$TOKEN" ]
  [ -n "$(find "$STORED" -perm 600)" ]
  ! grep -qF "$TOKEN" "$TEST_SKILL_DIR/teams/testteam/config.json"
}

@test "token: AGMSG_REMOTE_TOKEN works, and a reconnect reuses the stored one" {
  AGMSG_REMOTE_TOKEN="$TOKEN" connect
  [ "$status" -eq 0 ]
  connect
  [ "$status" -eq 0 ]
  [ "$(cat "$STORED")" = "$TOKEN" ]
}

@test "token: the stored one is not sent to a different address" {
  connect --token-file "$TEST_SKILL_DIR/token.in"
  [ "$status" -eq 0 ]
  ENDPOINT="${ENDPOINT/127.0.0.1/localhost}"
  connect
  [ "$status" -ne 0 ]
  [[ "$output" == *"HTTP 401"* ]]
}

@test "token: the sync engine sends it" {
  connect --token-file "$TEST_SKILL_DIR/token.in"
  [ "$status" -eq 0 ]
  run bash "$SCRIPTS/remote-sync.sh" once --team testteam
  [ "$status" -eq 0 ]
  printf 'wrong-token\n' > "$STORED"
  run bash "$SCRIPTS/remote-sync.sh" once --team testteam
  [ "$status" -ne 0 ]
  [[ "$output" == *"401"* ]]
  [[ "$output" != *"wrong-token"* ]]
}

@test "token: set-token rotates and clears" {
  connect --token-file "$TEST_SKILL_DIR/token.in"
  [ "$status" -eq 0 ]
  run bash "$SCRIPTS/remote.sh" set-token testteam --token-file - <<< "rotated"
  [ "$status" -eq 0 ]
  [[ "$output" != *"rotated"* ]]
  [ "$(cat "$STORED")" = "rotated" ]
  run bash "$SCRIPTS/remote.sh" set-token testteam --clear
  [ "$status" -eq 0 ]
  [ ! -e "$STORED" ]
}

@test "token: a value that could break the curl config is refused" {
  AGMSG_REMOTE_TOKEN='a"b' connect
  [ "$status" -ne 0 ]
  [[ "$output" == *"characters"* ]]
}

@test "token: never sent over plaintext http to a public address, even when encrypted" {
  AGMSG_REMOTE_TOKEN="$TOKEN" run bash "$SCRIPTS/remote.sh" connect \
    --endpoint "http://203.0.113.7:8787" --e2ee testteam
  [ "$status" -ne 0 ]
  [[ "$output" == *"plaintext http"* ]]
}

@test "token: pull needs one, then stores it" {
  local id=018f3f7e-2222-7000-8000-000000000002
  run bash "$SCRIPTS/remote.sh" pull --no-e2ee --endpoint "$ENDPOINT" --team-id "$id" cloned
  [ "$status" -ne 0 ]
  run bash "$SCRIPTS/remote.sh" pull --no-e2ee --endpoint "$ENDPOINT" \
    --token-file "$TEST_SKILL_DIR/token.in" --team-id "$id" cloned
  [ "$status" -eq 0 ]
  [[ "$output" != *"$TOKEN"* ]]
  [ "$(cat "$TEST_SKILL_DIR/run/remote-credentials/cloned/token")" = "$TOKEN" ]
}
