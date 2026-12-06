# Rubik's Cube Solver — 6 December 2026

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Ardikhj/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261206/leaderboard)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Ardikhj/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver written from scratch for the
[make.fun "Build the best Rubik's Cube solver, 6 December 2026" bounty](https://make.fun/c/rubiks-cube-solver-01-run-20261206).
One program answers 10 scrambled cubes in a single run, with a move string
as short as possible in the half-turn metric.

## Method

A Kociemba two-phase search, implemented from scratch in a single file
(`main.ts`, plain JavaScript, no dependencies, no network):

- **Phase 1** drives the cube into subgroup G1 (corners and edges oriented,
  E-slice edges in the E slice) with an IDA* search over the
  (corner-orientation, E-slice) and (edge-orientation, E-slice) pruning
  tables.
- **Phase 2** finishes inside G1 with an IDA* search over the
  (corner-permutation, E-permutation) and (UD-edge-permutation, E-permutation)
  pruning tables, using only the 10 moves that stay inside G1.
- Many phase-1 candidates are tried per depth level and the shortest total
  is kept; the search only ever looks for a total shorter than the best
  found so far.

All tables are built at startup by breadth-first search from the solved
coordinate, so the program ships no lookup data. All search budgets are
fixed node counts — never the wall clock — so two executions on the same
set write byte-identical outputs.

## Practice-set results (kit `grade-local`, process driver)

| instance | moves | points |
|----------|-------|--------|
| i001 | 21 | 664 |
| i002 | 20 | 592 |
| i003 | 20 | 650 |
| i004 | 21 | 556 |
| i005 | 19 | 767 |
| i006 | 21 | 556 |
| i007 | 21 | 664 |
| i008 | 18 | 756 |
| i009 | 20 | 650 |
| i010 | 21 | 608 |

**Practice score: 646,294 / 1,000,000** (house baseline two-phase 1.0.0
scores 585,405 on the same set). Every instance answered; each execution
takes about 6 seconds of the 60-second wall budget.

## Run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt` (54-letter facelet string, Kociemba order) and
writes `/output/<id>/solution.txt` (moves separated by spaces).
