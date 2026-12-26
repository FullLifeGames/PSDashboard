#!/usr/bin/env bash
# Whole games on release 1.2.3 (../base) and on the checkout in turn, on one runner.
set -e
git fetch -q --depth 1 https://github.com/FullLifeGames/PSDashboard.git refs/tags/v1.2.3
git worktree add -q ../base FETCH_HEAD && cp -a node_modules ../base/node_modules && for l in .smogon-cache .fit-corpus; do [ -e ../base/$l ] || ln -s "$PWD/$l" ../base/$l; done
(cd ../base && git log -1 --format='base %h %s')
npx playwright install --with-deps chromium > probe/out/pw.log 2>&1
plan=$(node probe/plan.mjs); echo "$plan"
BASE=$(cd ../base && pwd) node probe/whole.mjs 330 $plan 2>&1 | tee probe/out/whole.log
