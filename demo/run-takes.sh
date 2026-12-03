#!/bin/zsh
cd /Users/abed42/Lab/halfdome
for spec in "$@"; do
  mode=${spec%%:*}; n=${spec##*:}
  node demo/take.mjs --mode $mode --take $n 2>&1 | tee demo/takes/$mode-$n.console.log
  node demo/analyze.mjs demo/takes/$mode-$n | head -1
  sleep 3
done
