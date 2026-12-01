// Every SolidHat test count the README states must be the latest count recorded in docs/MEASURED.md "Test count".
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { countsLine, heroSentence } from './opening-text.js';

const readme = readFileSync('README.md', 'utf8');
const measured = readFileSync('docs/MEASURED.md', 'utf8');
const start = measured.indexOf('\n## Test count\n');
const record = start < 0 ? '' : measured.slice(start).split('\n## ')[1] ?? '';
const latest = /`solidhat test` (\d+)\s+files, (\d+) tests/.exec(record);

describe('README test counts', () => {
  it('reads the latest count from docs/MEASURED.md', () => {
    expect(latest).not.toBeNull();
  });

  it('states the measured number of SolidHat tests everywhere it gives one', () => {
    const stated = [...readme.matchAll(/(\d+) SolidHat tests|SolidHat tests \((\d+)/g)].map((m) => m[1] ?? m[2]);
    expect(stated.length).toBeGreaterThan(0);
    for (const n of stated) expect(n).toBe(latest?.[2]);
  });

  it('states the measured number of SolidHat test files', () => {
    const files = [...readme.matchAll(/SolidHat tests in (\d+) files/g)].map((m) => m[1]);
    expect(files.length).toBeGreaterThan(0);
    for (const n of files) expect(n).toBe(latest?.[1]);
  });
});

describe('README opening', () => {
  const top = readme.slice(0, readme.indexOf('\n## '));

  // The header is HTML (logo, title, badges): the first line with text that is not the title opens with the sentence.
  const text = (l: string): string => l.replace(/<[^>]*>/g, '').trim();
  it('opens with the home page title sentence', () => {
    const first = top.split('\n').find((l) => !/^\s*(#|<h\d)/.test(l) && text(l) !== '') ?? '';
    expect(text(first).slice(0, heroSentence.length)).toBe(heroSentence);
  });

  it('says what a visitor can press: the mainnet demo release and the simulator', () => {
    expect(top).toMatch(/\*\*Release on mainnet\*\*/);
    expect(top).toMatch(/\*\*Try the simulator\*\*/);
  });

  it('states the three mainnet numbers counted from examples/mainnet.json', () => {
    expect(top).toContain(countsLine());
  });
});
