#!/usr/bin/env bash
# Tests per-device keys in the device edge functions
# (20261202120000_device_keys_and_scan_receipts, functions/_shared/auth.ts):
# a device acts only with its own key, only for its own students and jobs,
# and the removed shared secret opens nothing even if it is still set.
#
# LOCAL STACK ONLY. It refuses any API URL that isn't 127.0.0.1 / localhost.
# GitHub Actions runs it on every push that touches backend/
# (.github/workflows/backend-tests.yml). To run it yourself, from backend/:
#   supabase start
#   supabase migration up
#   supabase functions serve --env-file supabase/functions/.env     (separate terminal)
# Then:  bash scripts/test-device-auth.sh
#
# It creates its own rows (two devices "Form ZZ TestA" / "Form ZZ TestB", one
# student and one register job on each) and deletes them at the end, even if
# a check fails. It prints no secrets.

set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
BACKEND="$HERE/.."
cd "$BACKEND" || exit 1

STATUS_ENV=$(supabase status -o env 2>/dev/null) || { echo "Local stack not running (supabase start)."; exit 1; }
val() { printf '%s\n' "$STATUS_ENV" | sed -nE "s/^$1=\"?([^\"]*)\"?\$/\\1/p" | head -1; }
API=$(val API_URL)
KEY=$(val SERVICE_ROLE_KEY); [ -n "$KEY" ] || KEY=$(val SECRET_KEY)
case "$API" in
  http://127.0.0.1:*|http://localhost:*) ;;
  *) echo "Refusing to run: API_URL is not local."; exit 1 ;;
esac
[ -n "$KEY" ] || { echo "No service-role key from supabase status."; exit 1; }

# The shared-secret path was removed (2026-12-02). If an old
# DEVICE_SHARED_SECRET is still in the env file, prove it opens nothing.
SHARED=$(sed -nE 's/^DEVICE_SHARED_SECRET=("?)(.*)\1\r?$/\2/p' supabase/functions/.env 2>/dev/null | tr -d '\r')
KEY_B=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
HASH_B=$(printf '%s' "$KEY_B" | sha256sum | cut -c1-64)

FN="$API/functions/v1"
curl -s -o /dev/null --max-time 10 -X POST "$FN/log-attendance" || { echo "Functions not reachable: run 'supabase functions serve --env-file supabase/functions/.env'."; exit 1; }

# --- PostgREST helpers (service role) ----------------------------------------
rest() {  # rest METHOD PATH [JSON]
  local args=(-s -X "$1" "$API/rest/v1/$2" -H "apikey: $KEY" -H "Authorization: Bearer $KEY"
              -H "Content-Type: application/json" -H "Prefer: return=representation")
  [ $# -ge 3 ] && args+=(-d "$3")
  curl "${args[@]}"
}
field() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);const r=Array.isArray(j)?j[0]:j;console.log(r==null?'':(r['$1']??''))})"; }
ids()   { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log(Array.isArray(j)?j.map(r=>r.id).join(','):'')})"; }

# --- Function call helper ------------------------------------------------------
LAST_CODE=""; LAST_BODY=""
call() {  # call FUNCTION SECRET JSON   (SECRET "" = no header)
  local out
  if [ -n "$2" ]; then
    out=$(curl -s -w '\n%{http_code}' -X POST "$FN/$1" -H "Content-Type: application/json" -H "x-device-secret: $2" -d "$3")
  else
    out=$(curl -s -w '\n%{http_code}' -X POST "$FN/$1" -H "Content-Type: application/json" -d "$3")
  fi
  LAST_CODE=$(printf '%s' "$out" | tail -n1)
  LAST_BODY=$(printf '%s' "$out" | sed '$d')
}
FAILS=0; PASSES=0
check() {  # check NAME CONDITION...
  local name="$1"; shift
  if "$@"; then
    echo "PASS  $name"; PASSES=$((PASSES+1))
  else
    echo "FAIL  $name  (HTTP $LAST_CODE: $LAST_BODY)"; FAILS=$((FAILS+1))
    # On GitHub Actions, also as an annotation (readable without the job log).
    [ -n "${GITHUB_ACTIONS:-}" ] && echo "::error::FAIL $name (HTTP $LAST_CODE: $LAST_BODY)"
  fi
}
code_is()     { [ "$LAST_CODE" = "$1" ]; }
code_not_in() { for c in "$@"; do [ "$LAST_CODE" = "$c" ] && return 1; done; return 0; }
body_has()    { printf '%s' "$LAST_BODY" | grep -q "$1"; }

# --- Fixtures -------------------------------------------------------------------
# Finds the test rows by their fixed names, so it also clears leftovers from an
# interrupted run. Children first: devices and students are ON DELETE RESTRICT.
cleanup() {
  local s d
  s=$(rest GET "students?sid=in.(ZZTEST-A1,ZZTEST-B1)&select=id" | ids)
  d=$(rest GET "devices?form=eq.Form%20ZZ&select=id" | ids)
  [ -n "$s" ] && rest DELETE "attendance?sid=in.($s)" >/dev/null
  [ -n "$d" ] && rest DELETE "attendance?device_id=in.($d)" >/dev/null
  [ -n "$d" ] && rest DELETE "enrollment_jobs?device_id=in.($d)" >/dev/null
  [ -n "$s" ] && rest DELETE "enrollment_jobs?student_id=in.($s)" >/dev/null
  rest DELETE "students?sid=in.(ZZTEST-A1,ZZTEST-B1)" >/dev/null
  rest DELETE "devices?form=eq.Form%20ZZ" >/dev/null
  rest DELETE "academic?year=eq.ZZTEST" >/dev/null
}
trap cleanup EXIT
cleanup

# log-attendance needs exactly one active term. A fresh database (CI) has
# none: add a temporary one around today. An existing one is left alone.
if [ -z "$(rest GET "academic?status=eq.active&select=id" | ids)" ]; then
  rest POST academic "{\"term\":\"Term 1\",\"year\":\"ZZTEST\",\"status\":\"active\",\"start_date\":\"$(date -u -d '-10 days' +%F)\",\"end_date\":\"$(date -u -d '+10 days' +%F)\"}" >/dev/null
fi

DEV_A=$(rest POST devices '{"form":"Form ZZ","class":"TestA"}' | field id)
DEV_B=$(rest POST devices "{\"form\":\"Form ZZ\",\"class\":\"TestB\",\"secret_hash\":\"$HASH_B\",\"secret_set_at\":\"$(date -u +%FT%TZ)\"}" | field id)
[ -n "$DEV_A" ] && [ -n "$DEV_B" ] || { echo "Could not create test devices (migration applied?)."; exit 1; }
STU_A=$(rest POST students "{\"sid\":\"ZZTEST-A1\",\"fullname\":\"Test A\",\"form\":\"Form ZZ\",\"fin1\":0,\"fin2\":0,\"device_id\":\"$DEV_A\"}" | field id)
STU_B=$(rest POST students "{\"sid\":\"ZZTEST-B1\",\"fullname\":\"Test B\",\"form\":\"Form ZZ\",\"fin1\":0,\"fin2\":0,\"device_id\":\"$DEV_B\"}" | field id)
JOB_A=$(rest POST enrollment_jobs "{\"device_id\":\"$DEV_A\",\"student_id\":\"$STU_A\",\"finger_slot\":\"fin1\",\"command\":\"register\",\"status\":\"pending\",\"fid\":5}" | field id)
JOB_B=$(rest POST enrollment_jobs "{\"device_id\":\"$DEV_B\",\"student_id\":\"$STU_B\",\"finger_slot\":\"fin1\",\"command\":\"register\",\"status\":\"pending\",\"fid\":5}" | field id)

# A weekday, so the scan can actually be logged (weekend scans are ignored).
case $(date -u +%u) in 6) BACK="1 day ago" ;; 7) BACK="2 days ago" ;; *) BACK="now" ;; esac
NOW=$(date -u -d "$BACK" +"%Y-%m-%d %H:%M:%S")
AHEAD=$(date -u -d "+2 days" +"%Y-%m-%d %H:%M:%S")
scan() { echo "{\"type\":\"student\",\"sid\":\"$1\",\"scan_id\":\"scan-zztest-$RANDOM$RANDOM\",\"timestamp\":\"$2\"}"; }
# "Got past auth and the device check": anything but 401 / 404 / 422. (The
# outcome itself -- logged, weekend, before_term, no_active_term -- depends on
# the local term and today's date.)
passed_auth() { code_not_in 401 404 422; }

echo "== log-attendance"
call log-attendance "" "$(scan ZZTEST-A1 "$NOW")";              check "no header -> 401" code_is 401
call log-attendance "not-the-secret" "$(scan ZZTEST-A1 "$NOW")"; check "wrong secret -> 401" code_is 401
if [ -n "$SHARED" ]; then
  call log-attendance "$SHARED" "$(scan ZZTEST-A1 "$NOW")";     check "old shared secret, device without key -> 401" code_is 401
  call log-attendance "$SHARED" "$(scan ZZTEST-B1 "$NOW")";     check "old shared secret, device with key -> 401" code_is 401
fi
call log-attendance "$KEY_B" "$(scan ZZTEST-B1 "$NOW")";        check "own key, own student -> accepted" passed_auth
if body_has '"logged"'; then
  SRC=$(rest GET "attendance?sid=eq.$STU_B&select=source_device_id,received_at" | field source_device_id)
  check "own key -> source_device_id recorded" [ "$SRC" = "$DEV_B" ]
fi
call log-attendance "$KEY_B" "$(scan ZZTEST-A1 "$NOW")";        check "own key, other device's student -> 422 wrong_device" eval 'code_is 422 && body_has wrong_device'
if grep -qE '^SCAN_TIME_WINDOW_ENFORCE=("?)true' supabase/functions/.env; then
  call log-attendance "$KEY_B" "$(scan ZZTEST-B1 "$AHEAD")";    check "2 days ahead, enforced -> 422 clock_ahead" eval 'code_is 422 && body_has clock_ahead'
else
  call log-attendance "$KEY_B" "$(scan ZZTEST-B1 "$AHEAD")";    check "2 days ahead, log-only -> not refused" code_not_in 401 422
fi

echo "== get-enrollment-job"
if [ -n "$SHARED" ]; then
  call get-enrollment-job "$SHARED" '{"class_name":"Form ZZ TestA"}'; check "old shared secret + class_name -> 401, no job" eval "code_is 401 && ! body_has $JOB_A"
fi
call get-enrollment-job "not-the-secret" '{"class_name":"Form ZZ TestA"}'; check "wrong secret + class_name -> 401" code_is 401
call get-enrollment-job "$KEY_B" '{"class_name":"Form ZZ TestA"}';  check "own key gets OWN job, class_name ignored" eval "body_has $JOB_B && ! body_has $JOB_A"

echo "== update-enrollment-job"
call update-enrollment-job "$KEY_B" "{\"id\":\"$JOB_A\",\"status\":\"completed\",\"fid\":9}";  check "own key, other device's job -> 404" code_is 404
if [ -n "$SHARED" ]; then
  call update-enrollment-job "$SHARED" "{\"id\":\"$JOB_A\",\"status\":\"completed\",\"fid\":9}"; check "old shared secret, any job -> 401" code_is 401
fi
call update-enrollment-job "$KEY_B" "{\"id\":\"$JOB_B\",\"status\":\"pending\"}";              check "status other than completed/failed -> 400" code_is 400
call update-enrollment-job "$KEY_B" "{\"id\":\"$JOB_B\",\"status\":\"completed\",\"fid\":999}"; check "fid out of range -> 400" code_is 400
call update-enrollment-job "$KEY_B" "{\"id\":\"$JOB_B\",\"status\":\"completed\",\"fid\":5,\"student_id\":\"$STU_A\",\"finger_slot\":\"fin2\"}"
check "own key, own job -> ok" code_is 200
FIN_B=$(rest GET "students?id=eq.$STU_B&select=fin1" | field fin1)
FIN_A=$(rest GET "students?id=eq.$STU_A&select=fin1,fin2" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s)[0];console.log(r.fin1+','+r.fin2)})")
check "slot written to the JOB's student, not the body's" [ "$FIN_B" = "5" ]
check "body's student_id left untouched" [ "$FIN_A" = "0,0" ]
call update-enrollment-job "$KEY_B" "{\"id\":\"$JOB_B\",\"status\":\"completed\",\"fid\":6}"
FIN_B=$(rest GET "students?id=eq.$STU_B&select=fin1" | field fin1)
check "duplicate report of a completed job changes no slot" eval '[ "$LAST_CODE" = 200 ] && [ "$FIN_B" = "5" ]'

echo
if [ "$FAILS" -eq 0 ]; then echo "All $PASSES checks passed."; else echo "$FAILS check(s) failed, $PASSES passed."; fi
[ -n "${GITHUB_ACTIONS:-}" ] && echo "::notice::test-device-auth: $PASSES passed, $FAILS failed"
exit "$FAILS"
