import { describe, expect, it } from 'vitest';
import { parseLog } from '../src/lib/logs';
import { findNoise } from '../src/lib/noise';

const noisy = (text: string) => [...findNoise(parseLog(text), new Set<number>())];

describe('CI noise', () => {
  it.each([
    'a2abf6c4d29d: Pull complete',
    'a2abf6c4d29d: Downloading [=====>      ]  12.5MB/29.1MB',
    '#5 sha256:4abcf20661432fb2d719aaf90656f55c287f8ca915dc1c92ec14ff61e67fbaf8 12.58MB / 29.13MB 0.4s',
    '#5 extracting sha256:4abcf20661432fb2d719aaf90656f55c287f8ca915dc1c92ec14ff61e67fbaf8',
    'npm warn deprecated inflight@1.0.6: This module is not supported',
    'npm WARN deprecated rimraf@3.0.2: Rimraf versions prior to v4 are no longer supported',
    '[INFO] Downloading from central: https://repo.maven.apache.org/maven2/junit/junit/4.13/junit-4.13.pom',
    'Download https://services.gradle.org/distributions/gradle-8.9-bin.zip',
    '  Downloading requests-2.32.3-py3-none-any.whl (64 kB)',
    'Requirement already satisfied: pip in /usr/lib/python3/dist-packages (24.0)',
    'Get:12 http://archive.ubuntu.com/ubuntu jammy/main amd64 curl amd64 7.81.0 [194 kB]',
    'Setting up libcurl4:amd64 (7.81.0-1ubuntu1.18) ...',
    '   Compiling serde v1.0.210',
    'go: downloading github.com/stretchr/testify v1.9.0',
    'remote: Counting objects: 100% (52/52), done.',
    ' * [new branch]      main       -> origin/main',
  ])('%s', (text) => {
    expect(noisy(text)).toEqual([1]);
    // with the time GitHub Actions puts in front
    expect(noisy(`2026-10-04T10:00:00.1234567Z ${text}`)).toEqual([1]);
  });

  it.each([
    '2026-10-04 10:00:00 INFO Downloading report 12 for user 7',
    '2026-10-04 10:00:00 INFO Setting up the payment provider (sandbox) now',
    '   Compiling shop (lib) failed',
    'npm warn ERESOLVE overriding peer dependency',
    'npm error code E404',
    'added 812 packages in 3s',
    'Progress: 4 of 9 orders done',
    'deadbeef: Pull complete',
    'a2abf6c4d29d: error pulling image',
  ])('keeps: %s', (text) => {
    expect(noisy(text)).toEqual([]);
  });

  it('never hides an error, a leaked secret or the heading of a step', () => {
    expect(noisy('Get:1 https://user:hunter2hunter2@repo.acme.dev/apt stable InRelease')).toEqual([]);
    const lines = parseLog('npm notice\nnpm notice New version');
    lines[0].level = 'ERROR';
    expect([...findNoise(lines, new Set([2]))]).toEqual([]);
  });
});
