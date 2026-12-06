#!/usr/bin/env bash
set -u
output=$1
{
  printf '[time]\n'
  date -u '+%Y-%m-%dT%H:%M:%S.%NZ'
  printf '[kernel]\n'
  uname -a
  printf '[image]\n'
  printf '%s %s\n' "${ImageOS:-unknown}" "${ImageVersion:-unknown}"
  printf '[nproc]\n'
  nproc
  printf '[lscpu]\n'
  lscpu
  printf '[cpuinfo]\n'
  awk '/^(model name|cpu MHz)[[:space:]]*:/ { print }' /proc/cpuinfo
  printf '[stat]\n'
  awk '/^cpu([0-9]+)? / { print }' /proc/stat
  printf '[loadavg]\n'
  cat /proc/loadavg
  printf '[pressure]\n'
  if [ -r /proc/pressure/cpu ]; then cat /proc/pressure/cpu; else printf 'unavailable\n'; fi
  printf '[processes]\n'
  ps -eo pid,pcpu,etimes,comm --sort=-pcpu | head -n 16
} > "$output" 2>&1
