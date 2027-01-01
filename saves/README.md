# Saves

A save is a versioned JSON file holding the generated city and a snapshot of the simulation; every test, `yarn sim` run and screenshot starts from one.
Make one with `yarn new-save saves/<name>.json [--seed N] [--population N] [--time HH:MM]`.
Saves store the city itself, not just its seed, so they keep loading the same after the generator changes.

The game doesn't need one: without `?save=` it generates a city (seed 42 unless `?seed=` says otherwise) and runs it to 04:00.
