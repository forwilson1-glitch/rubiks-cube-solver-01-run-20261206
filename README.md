# CubeTwist

[![Competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/forwilson1-glitch/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/forwilson1-glitch/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

CubeTwist is a two-phase (Kociemba) Rubik's Cube solver written for
[make.fun's "Build the best Rubik's Cube solver" bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).
It reads ten scrambled cubes and answers each with a short move string in
the half-turn metric.

## How it works

- **Coordinates.** Phase 1 tracks corner twist (3^7), edge flip (2^11) and
  the slice position (C(12,4)); phase 2 tracks corner permutation (8!),
  UD-edge permutation (8!) and slice-edge permutation (4!).
- **Tables at run time.** Every move table and pruning table is built by BFS
  when the program starts, so the repository ships no lookup tables.
- **Search.** Phase-1 depth ascending; every phase-1 path that reaches the
  G1 subgroup runs a phase-2 IDA* for its shortest tail, so the answer keeps
  improving while the node budget lasts. The search is cut off by a fixed
  node count, never by the clock, so two runs produce byte-identical output.
- **Inverse cubes.** Each cube is also solved from its inverse state (same
  optimal length, different phase split); the shorter of the two answers wins.

## Run

```sh
node main.ts
```

Reads `/input/<id>/cube.txt` (54-letter Kociemba facelet strings) and writes
`/output/<id>/solution.txt` for `i001`–`i010`. Node 22, standard library
only, no dependencies. One run of the whole set takes about 10 seconds.

## Practice result

On the kit's practice set: **698,131** points (house baseline: 585,405),
10/10 solved, solutions of 16–20 moves, deterministic across runs.
