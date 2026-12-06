import { describe, expect, it } from 'vitest';
import { checkWorkflow, findToken, parseRepo, resolveRepo, UsageError } from '../src/auth.js';

describe('findToken', () => {
  const noGh = () => '';
  it('prefers GITHUB_TOKEN, then GH_TOKEN, then gh auth token', () => {
    expect(findToken({ GITHUB_TOKEN: 'a', GH_TOKEN: 'b' }, () => 'c')).toBe('a');
    expect(findToken({ GH_TOKEN: 'b' }, () => 'c')).toBe('b');
    expect(findToken({}, (cmd, args) => (cmd === 'gh' && args.join(' ') === 'auth token' ? 'c' : ''))).toBe('c');
  });
  it('is a usage error when there is no token', () => {
    expect(() => findToken({}, noGh)).toThrow(UsageError);
    expect(() => findToken({ GITHUB_TOKEN: '  ' }, noGh)).toThrow(/gh auth login/);
  });
});

describe('parseRepo', () => {
  it.each([
    ['techvaness/CiPulse', 'techvaness/CiPulse'],
    ['https://github.com/techvaness/CiPulse', 'techvaness/CiPulse'],
    ['https://github.com/techvaness/CiPulse.git', 'techvaness/CiPulse'],
    ['https://user@github.com/a/b.git', 'a/b'],
    ['git@github.com:a/b.git', 'a/b'],
    ['ssh://git@github.com/a/b', 'a/b'],
    ['a/b.js', 'a/b.js'],
  ])('%s is %s', (input, want) => {
    expect(parseRepo(input)).toBe(want);
  });
  it.each(['a', 'a/b/c', '../x', 'a/..', 'a b/c', 'https://gitlab.com/a/b', 'a/b?x=1', 'a/b#x', '.hidden/x'])(
    'refuses %s',
    (input) => {
      expect(parseRepo(input)).toBeNull();
    },
  );
});

describe('resolveRepo', () => {
  it('reads the origin remote when no repo is given', () => {
    const exec = (cmd: string, args: string[]) =>
      cmd === 'git' && args.includes('get-url') ? 'git@github.com:o/r.git' : '';
    expect(resolveRepo(undefined, '.', exec)).toBe('o/r');
  });
  it('is a usage error without an argument or a github.com remote', () => {
    expect(() => resolveRepo(undefined, '.', () => '')).toThrow(UsageError);
    expect(() => resolveRepo(undefined, '.', () => 'https://gitlab.com/o/r')).toThrow(/origin remote/);
    expect(() => resolveRepo('nope', '.', () => '')).toThrow(/owner\/repo/);
  });
});

describe('checkWorkflow', () => {
  it('accepts file names and ids', () => {
    expect(checkWorkflow('ci.yml')).toBe('ci.yml');
    expect(checkWorkflow('.github/workflows/build.yaml')).toBe('build.yaml');
    expect(checkWorkflow('12345')).toBe('12345');
    expect(checkWorkflow(undefined)).toBeUndefined();
  });
  it.each(['../ci.yml', 'ci.yml?x=1', 'ci', 'a/b.yml', 'ci.yml#'])('refuses %s', (w) => {
    expect(() => checkWorkflow(w)).toThrow(UsageError);
  });
});
