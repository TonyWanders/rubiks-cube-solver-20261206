# Rubik's Cube solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/TonyWanders/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/TonyWanders/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

Entry for make.fun's "Build the best Rubik's Cube solver, 6 December 2026"
($150, 50 places). One program, `main.ts`, answers a set of 10 scrambled
3x3x3 cubes: it reads `/input/<id>/cube.txt` (a 54-letter facelet string) and
writes `/output/<id>/solution.txt` (moves in the half-turn metric, separated
by spaces).

## Method

Herbert Kociemba's two-phase algorithm, implemented from scratch in this one
file (no dependencies). Phase 1 drives the cube into the subgroup
<U, D, R2, F2, L2, B2>, guided by the sliceTwist and sliceFlip pruning
tables; phase 2 solves inside that subgroup, guided by the
sliceURFtoDLFParity and sliceURtoDFParity tables. Coordinates are Kociemba's:
twist, flip, FRtoBR, URFtoDLF, URtoDF, URtoUL, UBtoDF. Move and pruning
tables are built once at startup by breadth-first search (about 2 s).

Unlike the house baseline, which stops at the first solution of at most 22
moves, this solver keeps searching for shorter solutions until its node
budget is spent: a first pass secures a solution for every cube, then a
fixed share of nodes goes to each longest solution, with the move order
rotated so different phase-1 solutions come up first.

## Determinism

The search is bounded by counted nodes only. It never reads the wall clock,
the environment, the network, or anything outside `/input` and `/bot`, so
two runs on the same set write byte-identical outputs. The whole 60-second
wall is budgeted in nodes: 10 cubes at 10M nodes for the first pass plus
15M nodes each for the second pass is about 10 s locally including table
build.

## Local results (practice set)

Practice score 658,050 (mean about 658 points per cube), against the house
baseline's 585,405 on the same set. Solutions are 19-21 moves; par is 14-16.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` is plain JavaScript in a `.ts` file (no TypeScript-only syntax),
so it runs as-is on Node 22, which strips types natively.
