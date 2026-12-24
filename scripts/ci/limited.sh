#!/usr/bin/env bash
# limited <name> runs a function that installs something. A stalled download can wait for a very long time. Stop an installer after 4 minutes and start it again.
# Finished downloads stay in the cache. An installer can read `attempt`. sudo reaches the package manager, which runs as root.
limited() {
  local attempt pid guard code
  set -m # gives each installer a process group of its own
  for attempt in 1 2 3; do
    "$1" &
    pid=$!
    {
      sleep "${TOOLBOX_LIMIT:-240}"
      echo "$1 did not end in time"
      for signal in TERM KILL; do
        sudo -n kill "-$signal" -- "-$pid" 2>/dev/null || kill "-$signal" -- "-$pid" || true
        sleep 3
      done
    } &
    guard=$!
    code=0
    wait "$pid" || code=$?
    [ "$code" = 0 ] || sleep 5 # also lets the guard end what is left of a stopped installer
    kill -- "-$guard" 2>/dev/null || true
    [ "$code" != 0 ] || return 0
    echo "Attempt $attempt of $1 failed with code $code"
  done
  return "$code"
}
