# Fast Diff

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/bolo-liam/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/bolo-liam/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0, entered in the
[diff-speed-01-run-20261126](https://make.fun/bounty/diff-speed-01-run-20261126)
bounty ($100, 10 places).

`solve.js` exports `run(input)`, returning exactly what makefun-diff 1.0.0
returns for `{ old, new }`: the `makefun-diff/1` patch — same line splitting
(cut after every `\n`, a last line without one is a line too), same common
prefix/suffix trim, same Myers greedy search (deletion wins ties, no edge
pruning, snakes over every run of equal lines), same hunks (3 lines of
context, runs at most 6 kept lines apart share a hunk, deletions before
insertions, `%` after a line with no trailing newline).

It is an original implementation, written from the rule in the kit. Its speed
comes from interning lines to small integers once (so the search compares
ints, not strings), keeping the search state in a single flat `Int32Array`
of furthest-x values — one short row per edit depth — instead of allocating
a path object per diagonal per depth, and recovering the edit script by
walking that trace backwards with the reference's exact candidate gates
and tie-break. Verified byte-identical to makefun-diff 1.0.0 on the kit's
practice set (4/4 cases) and on 3,072 fuzzed small cases, and roughly
3× faster than the house baseline on the practice set.

`main.ts` is the harness driver: it reads every case from
`/input/cases.json`, answers each with `run`, and writes
`/output/answers.json`. Dependency-free; Node 22 runs `node /bot/main.ts`.
