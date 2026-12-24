// The container health check is sparse in steady state and tight while the container starts, and deploy/deploy.sh
// returns to the previous image, with a failing exit code, when the new container does not become healthy (decision
// 0036). The script runs here in a temporary folder with stand-ins for docker, git, curl, getent, df and npx.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const repo = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

/** The final image's HEALTHCHECK lines, with continuation lines joined and comments left out. */
const healthchecks = read('Dockerfile').replace(/\\\n/g, ' ').split('\n').filter((l) => /^\s*HEALTHCHECK\b/i.test(l));

/** A Docker duration such as `120s`, `2m` or `1m30s`, in seconds. NaN when the flag is missing or malformed. */
function seconds(flag: string): number {
  const text = new RegExp(`--${flag}=(\\S+)`).exec(healthchecks[0] ?? '')?.[1] ?? '';
  if (!/^(\d+(\.\d+)?(ms|s|m|h))+$/.test(text)) return NaN;
  const unit: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600 };
  return [...text.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)].reduce((sum, m) => sum + Number(m[1]) * (unit[m[2] ?? ''] ?? NaN), 0);
}

describe('container health check', () => {
  const retries = Number(/--retries=(\d+)/.exec(healthchecks[0] ?? '')?.[1]);

  it('is defined once, in the image, and asks /healthz', () => {
    expect(healthchecks).toHaveLength(1);
    expect(healthchecks[0]).toMatch(/\sCMD\s.*\/healthz\b/);
    expect(read('deploy/compose.yaml')).not.toMatch(/^\s*healthcheck\s*:/m);
  });

  it('is sparse in steady state and still notices a dead server within six minutes', () => {
    expect(seconds('interval')).toBeGreaterThanOrEqual(120);
    expect(retries).toBeGreaterThan(0);
    expect(retries).toBeLessThanOrEqual(3);
    expect(seconds('interval') * retries).toBeLessThanOrEqual(360);
  });

  it('is tight while the container starts', () => {
    expect(seconds('start-period')).toBeGreaterThanOrEqual(30);
    expect(seconds('start-interval')).toBeGreaterThan(0);
    expect(seconds('start-interval')).toBeLessThanOrEqual(3);
  });
});

const standIns: Record<string, string> = {
  docker: `case "$*" in
  *Health.Status*) cat "$FAKE/health" ;;
  "image inspect -f"*|"inspect -f {{.Image}}"*) echo sha256:0123456789abcdef ;;
  *"up -d"*) echo "$JAMIN_TAG" >>"$FAKE/ups"; [ "$JAMIN_TAG" != old ] || echo "$OLD_HEALTH" >"$FAKE/health" ;;
esac`,
  git: 'case "$*" in *rev-parse*) echo abc1234 ;; *archive*) tar -cf - -T /dev/null ;; esac',
  curl: 'printf 200',
  getent: 'exit 0',
  df: 'printf "Avail\\n 99G\\n"',
  npx: 'echo "$*" >>"$FAKE/browser"; exit "$NPX_RC"',
};
const hosEnv = `JAMIN_DOMAIN=jamin.invalid
JAMIN_NETWORK=n
PROXY_CONTAINER=p
PROXY_DYNAMIC_DIR=/d
CERT_RESOLVER=c
BUILD_CMD=true
HEALTH_WAIT_S=1
`;

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

interface Case { health: string; oldHealth?: string; npx?: number; first?: boolean; args?: string[] }

function deploy({ health, oldHealth = 'healthy', npx = 0, first = false, args = [] }: Case) {
  const root = mkdtempSync(join(tmpdir(), 'jamin-health-'));
  dirs.push(root);
  const fake = join(root, 'fake');
  const dir = join(root, 'repo', 'deploy');
  mkdirSync(fake);
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(standIns)) writeFileSync(join(fake, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  for (const name of ['compose.yaml', 'traefik.yaml.tmpl']) copyFileSync(join(repo, 'deploy', name), join(dir, name));
  writeFileSync(join(dir, 'deploy.sh'), read('deploy/deploy.sh'), { mode: 0o755 });
  writeFileSync(join(dir, 'hos.env'), hosEnv);
  writeFileSync(join(fake, 'health'), `${health}\n`);
  if (!first) writeFileSync(join(dir, args.length ? 'PREVIOUS_TAG' : 'CURRENT_TAG'), 'old\n');
  // Only these variables: GIT_* from a hook or HEALTH_WAIT_S from a shell must not reach the script.
  const env = { PATH: `${fake}:${process.env['PATH'] ?? ''}`, HOME: root, TMPDIR: root, FAKE: fake, NPX_RC: String(npx), OLD_HEALTH: oldHealth };
  const run = spawnSync('bash', ['deploy/deploy.sh', ...args], { cwd: join(root, 'repo'), env, encoding: 'utf8', timeout: 50_000 });
  const lines = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : []);
  return {
    code: run.status, out: run.stdout + run.stderr, current: lines(join(dir, 'CURRENT_TAG'))[0],
    ups: lines(join(fake, 'ups')).map((t) => (t === 'old' ? 'old' : 'new')), browserRuns: lines(join(fake, 'browser')).length,
  };
}

describe('deploy.sh and an unhealthy container', { timeout: 60_000 }, () => {
  it('keeps a healthy container and ends with 0', () => {
    const r = deploy({ health: 'healthy' });
    expect(r.out).toMatch(/container healthy after \d+ s/);
    expect(r).toMatchObject({ code: 0, ups: ['new'], browserRuns: 1 });
    expect(r.current).toMatch(/^abc1234-\d{12}$/);
  });

  it('rolls back and ends with 1 when the container is not healthy in time, before any browser check', () => {
    const r = deploy({ health: 'starting' });
    expect(r.out).toContain('container not healthy: rolling back');
    expect(r).toMatchObject({ code: 1, current: 'old', ups: ['new', 'old'], browserRuns: 0 });
  });

  it('rolls back and ends with 1 when the browser check fails', () => {
    const r = deploy({ health: 'healthy', npx: 1 });
    expect(r.out).toContain('browser check failed: rolling back');
    expect(r).toMatchObject({ code: 1, current: 'old', ups: ['new', 'old'], browserRuns: 1 });
  });

  it('ends with 1 on an unhealthy first deploy, which has nothing to return to', () => {
    const r = deploy({ health: 'unhealthy', first: true });
    expect(r.out).toContain('no previous image to return to');
    expect(r).toMatchObject({ code: 1, ups: ['new'], browserRuns: 0 });
  });

  it('only warns when a manual rollback is slow to become healthy', () => {
    const r = deploy({ health: 'starting', oldHealth: 'starting', args: ['--rollback'] });
    expect(r.out).toContain('not healthy within 1 s');
    expect(r).toMatchObject({ code: 0, current: 'old', ups: ['old'], browserRuns: 0 });
  });
});
