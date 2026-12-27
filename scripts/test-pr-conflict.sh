#!/bin/sh
# Runs the step of the pr-conflict workflow against fake GitHub answers: a PR that conflicts with its base must fail.
set -eu
cd "$(dirname "$0")/.."
wf=.github/workflows/pr-conflict.yml
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

sed -n '/^        run: |$/,$p' "$wf" | sed '1d; s/^          //' >"$tmp/step.sh"
[ -s "$tmp/step.sh" ] || { echo "not ok: no run step in $wf" >&2; exit 1; }

mkdir "$tmp/bin"
printf '#!/bin/sh\n' >"$tmp/bin/sleep"
cat >"$tmp/bin/curl" <<'EOF'
#!/bin/sh
# gives the next answer, and the last one from then on
n=$(($(cat "$FAKE/count") + 1))
echo "$n" >"$FAKE/count"
answer=$(sed -n "${n}p" "$FAKE/answers")
[ -n "$answer" ] || answer=$(tail -n 1 "$FAKE/answers")
[ "$answer" != fail ] || exit 22
printf '%s\n' "$answer"
EOF
chmod +x "$tmp/bin/sleep" "$tmp/bin/curl"

# try NAME EXIT-CODE TEXT ANSWER...
try() {
  name=$1 want=$2 text=$3
  shift 3
  echo 0 >"$tmp/count"
  printf '%s\n' "$@" >"$tmp/answers"
  code=0
  FAKE="$tmp" PATH="$tmp/bin:$PATH" GITHUB_TOKEN=x PR=1 REPO=o/r bash -e "$tmp/step.sh" >"$tmp/out" 2>&1 || code=$?
  if [ "$code" != "$want" ] || ! grep -q "$text" "$tmp/out"; then
    echo "not ok: $name: exit code $code, want $want with \"$text\"" >&2
    cat "$tmp/out" >&2
    exit 1
  fi
  echo "ok: $name"
}

dirty='"mergeable": false, "mergeable_state": "dirty",'
try "a conflicting PR fails" 1 "::error::" "$dirty"
try "it waits until GitHub knows" 1 "::error::" '"mergeable": null, "mergeable_state": "unknown",' "$dirty"
try "a PR without a conflict passes" 0 "mergeable: true" '"mergeable": true, "mergeable_state": "blocked",'
try "an API failure warns and passes" 0 "::warning::" fail