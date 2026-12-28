# Saves

A save is a versioned JSON file holding the generated city and a snapshot of the simulation; every test, `yarn sim` run and screenshot starts from one.
Make one with `yarn new-save saves/<name>.json [--seed N] [--population N] [--time HH:MM]` (`demo.json` is seed 42, 20,000 citizens, 08:00, the morning rush).
Saves store the city itself, not just its seed, so they keep loading the same after the generator changes.
