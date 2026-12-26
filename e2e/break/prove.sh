#!/usr/bin/env bash
# usage: prove.sh <expected failure text>=<mutation>... -- <playwright arguments>
# Passes only when the tests pass on the whole product and fail, for the expected reason, on each broken one.
set -u
cases=(); while [ "$1" != -- ]; do cases+=("$1"); shift; done; shift
bad=0
run() { pnpm exec playwright test --retries=0 --reporter=line --output "test-results/$1" "${@:2}" > "test-results/$1.txt" 2>&1; }
mkdir -p test-results
run whole "$@"; code=$?
echo "whole: exit $code"; tail -4 test-results/whole.txt; [ $code = 0 ] || bad=1
for entry in "${cases[@]}"; do
  reason=${entry%=*}; mutation=${entry##*=}
  python3 e2e/break/break.py "$mutation" || { bad=1; continue; }
  run "$mutation" "$@"; code=$?
  hits=$(grep -c -F "$reason" "test-results/$mutation.txt")
  echo "$mutation: exit $code, \"$reason\" $hits times"
  grep -E "Error: |^ +[-+] +|[0-9]+ (passed|failed)" "test-results/$mutation.txt" | sort | uniq -c | head -20
  { [ $code != 0 ] && [ "$hits" -gt 0 ]; } || bad=1
  find node_modules/.pnpm/@nerima-games* apps/web -name '*.whole' | while read -r whole; do mv "$whole" "${whole%.whole}"; done
done
exit $bad
