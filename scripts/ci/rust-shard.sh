#!/usr/bin/env bash
# Splits the library tests of src-tauri over parallel CI jobs and proves that every test ran once.
#
#   select K N   stdin: the output of `cargo test --lib -- --list --format terse`.
#                Writes the sorted list of ALL test names to $SHARD_ALL_FILE and prints the names
#                of shard K of N (1-based) on stdout: the tests at positions K, K+N, K+2N, ... of
#                the sorted list. Every test is in exactly one shard by construction, and the
#                neighbouring tests of one module land in different shards, which balances the load.
#   proof K      Writes the proof of shard K to $SHARD_PROOF_FILE: the size and SHA-256 of the full
#                list, how many tests this shard selected, and the counts of its `test result:` line
#                (read from $SHARD_TEST_LOG).
#   check N DIR  Reads the proof files shard-1.txt ... shard-N.txt in DIR and fails unless all N are
#                there, every shard saw the same list, the shards selected exactly that many tests in
#                total, nothing failed, and passed + ignored equals what each shard selected.
set -euo pipefail

mode="${1:-}"

case "$mode" in
  select)
    k="${2:?shard number}"; n="${3:?shard count}"
    all="${SHARD_ALL_FILE:?SHARD_ALL_FILE}"
    { grep -E ': test$' || true; } | sed 's/: test$//' | LC_ALL=C sort -u > "$all"
    total=$(wc -l < "$all")
    if [ "$total" -eq 0 ]; then echo "::error::cargo listed no library tests." >&2; exit 1; fi
    if [ "$k" -lt 1 ] || [ "$k" -gt "$n" ]; then echo "::error::Shard $k is not between 1 and $n." >&2; exit 1; fi
    picked=$(awk -v k="$k" -v n="$n" '(NR - 1) % n == k - 1' "$all")
    # An empty selection would make `cargo test -- --exact` (no names) run EVERY test.
    if [ -z "$picked" ]; then echo "::error::Shard $k of $n selected no test." >&2; exit 1; fi
    printf '%s\n' "$picked"
    ;;
  proof)
    k="${2:?shard number}"
    all="${SHARD_ALL_FILE:?SHARD_ALL_FILE}"; sel="${SHARD_SELECTED_FILE:?SHARD_SELECTED_FILE}"
    log="${SHARD_TEST_LOG:?SHARD_TEST_LOG}"; proof="${SHARD_PROOF_FILE:?SHARD_PROOF_FILE}"
    result=$(sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -E '^test result: ' | tail -n 1 || true)
    if [ -z "$result" ]; then echo "::error::No 'test result:' line in the shard's test log." >&2; exit 1; fi
    num() { printf '%s' "$result" | sed -n "s/.* \([0-9][0-9]*\) $1.*/\1/p" | head -n 1; }
    {
      echo "shard=$k"
      echo "total=$(wc -l < "$all" | tr -d ' ')"
      echo "sha=$(sha256sum "$all" | cut -d' ' -f1)"
      echo "selected=$(wc -l < "$sel" | tr -d ' ')"
      echo "passed=$(num passed)"
      echo "failed=$(num failed)"
      echo "ignored=$(num ignored)"
    } > "$proof"
    cat "$proof"
    ;;
  check)
    n="${2:?shard count}"; dir="${3:?proof directory}"
    get() { sed -n "s/^$2=//p" "$dir/shard-$1.txt" | head -n 1; }
    fail=0
    err() { echo "::error::$*" >&2; fail=1; }
    for i in $(seq 1 "$n"); do
      [ -f "$dir/shard-$i.txt" ] || { err "shard $i has no proof file."; continue; }
      [ "$(sed -n 's/^shard=//p' "$dir/shard-$i.txt" | head -n 1)" = "$i" ] || err "proof file shard-$i.txt is for another shard."
    done
    # A matrix with more shards than N would leave the extra ones running every test unchecked.
    found=$(find "$dir" -maxdepth 1 -name 'shard-*.txt' | wc -l | tr -d ' ')
    [ "$found" -eq "$n" ] || err "found $found shard proofs, expected exactly $n (the matrix and RUST_TEST_SHARDS disagree)."
    [ "$fail" -eq 0 ] || exit 1
    total=$(get 1 total); sha=$(get 1 sha)
    sum_selected=0; sum_done=0
    for i in $(seq 1 "$n"); do
      [ "$(get "$i" total)" = "$total" ] || err "shard $i saw $(get "$i" total) tests, shard 1 saw $total."
      [ "$(get "$i" sha)" = "$sha" ] || err "shard $i listed a different set of tests than shard 1."
      [ "$(get "$i" failed)" = "0" ] || err "shard $i has failed tests."
      sel=$(get "$i" selected); passed=$(get "$i" passed); ign=$(get "$i" ignored)
      [ "$((passed + ign))" -eq "$sel" ] || err "shard $i selected $sel tests but passed $passed and ignored $ign."
      sum_selected=$((sum_selected + sel)); sum_done=$((sum_done + passed + ign))
    done
    [ "$sum_selected" -eq "$total" ] || err "the shards selected $sum_selected tests in total, the list has $total."
    [ "$sum_done" -eq "$total" ] || err "the shards ran $sum_done tests in total, the list has $total."
    [ "$fail" -eq 0 ] || exit 1
    echo "All $n shards: $total library tests, each in exactly one shard, all passed or ignored (sha256 $sha)."
    ;;
  *)
    echo "usage: rust-shard.sh select K N | proof K | check N DIR" >&2; exit 2
    ;;
esac
