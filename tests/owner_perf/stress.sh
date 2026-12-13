#!/usr/bin/env bash
# Interleave frozen and current processes, including both shelf distributions.
set -euo pipefail
reference=${1:?private frozen source directory}
output=${2:?new output directory}
mkdir -m 700 "$output"
failed=0
index=0
for size in 0 500 5000 25000; do
  for kind in stock shelf; do
    for load in steady changing concurrent;do
      if [[ $size != 25000 && ($kind = shelf || $load != steady) ]];then continue;fi
      order=(baseline candidate)
      if ((index%2)); then order=(candidate baseline);fi
      index=$((index+1))
      for which in "${order[@]}";do
        from=.
        if [[ $which = baseline ]];then from=$reference;fi
        record="$output/$which-$size-$kind-$load.json"
        if ! deno run --cached-only --allow-read --allow-write="$output" tests/owner_perf/views.ts \
          "$from" "$record" "$size" "$kind" 100 "$load";then
          test -s "$record" || exit 2
          if [[ $which != baseline ]];then failed=1;fi
        fi
      done
    done
  done
done
exit "$failed"
