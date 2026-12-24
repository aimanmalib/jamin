# 0036: A sparse health check, and a deploy that fails when it rolls back

Date: 2026-12-24. Status: accepted.

## Context

The image asked its own `/healthz` every 30 seconds for as long as the container ran. The container serves static
files and holds no state, so a check that often tells little more than a check every two minutes. The interval also
set the pace at start-up: without a start interval, Docker runs the first check only after one full interval, so a
new container could not be reported healthy in less than 30 seconds.

`deploy/deploy.sh` had two faults around the same check:

- It waited about 90 seconds for the container to become healthy, then went on whether it was healthy or not.
- When the browser check failed it replaced itself with `deploy.sh --rollback`. The rollback worked and ended with
  exit 0, so a deploy that had been undone looked like a success to its caller.

## Decision

1. **Health check** (`Dockerfile`): every 120 s with a 5 s timeout and 3 retries, and every 2 s during a 30 s start
   period. The command stays the same. `deploy/compose.yaml` sets no health check of its own, so the image is the only
   place that defines it.
2. **Waiting** (`deploy/deploy.sh`): `wait_healthy` waits up to `HEALTH_WAIT_S` seconds (60 unless `deploy/hos.env`
   says otherwise) and prints how long the container took.
3. **Rolling back**: a new container that is not healthy in time, or that fails the browser check, is replaced by the
   previous image through `roll_back`, which always ends with exit 1. The health decision comes after the previous
   image is held, so there is something to return to. On a first deploy the script says there is nothing to return to
   and also ends with exit 1.
4. **Manual rollback**: `deploy.sh --rollback` only warns when the container is slow to become healthy, because there
   is no further image to fall back to. Its exit code still depends on the public `/healthz`.

`tests/deploy-healthcheck.test.ts` reads the health check as numbers and compares them with limits, and runs
`deploy.sh` in a temporary folder with stand-ins for Docker and the network for each case above.

## Consequences

- A server that stops answering is marked unhealthy after about six minutes instead of about a minute and a half.
  Docker does not restart a container for being unhealthy; a process that exits is still restarted at once.
- The start interval needs Docker Engine 25 or newer.
- A caller of `deploy.sh` can rely on the exit code: 0 means the new image is live.

## Way back

`deploy/deploy.sh --rollback` returns to the previous image, which carries its own health check. To undo the change
itself, `git revert` the commit that added this file and deploy again.
