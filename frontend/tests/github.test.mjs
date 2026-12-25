import test from 'node:test';
import assert from 'node:assert/strict';
import { appendToAutoload, formatFileSize, parseGithubRepo } from '../src/utils/github.js';

test('a repository is read from a name or any pasted address inside it', () => {
  for (const input of ['Fenix46/kstuff-ng-14.23', ' github.com/Fenix46/kstuff-ng-14.23 ', 'https://github.com/Fenix46/kstuff-ng-14.23/',
    'https://www.github.com/Fenix46/kstuff-ng-14.23/releases/tag/v0.1.2', 'http://github.com/Fenix46/kstuff-ng-14.23.git',
    'https://github.com/Fenix46/kstuff-ng-14.23?tab=readme#top', 'git@github.com:Fenix46/kstuff-ng-14.23.git'])
    assert.equal(parseGithubRepo(input), 'Fenix46/kstuff-ng-14.23', input);
});

test('anything else is refused before a request is made', () => {
  for (const input of ['', null, undefined, 'kstuff', 'https://example.com/owner/repo', 'https://github.com/owner', 'owner/', '/repo',
    'own er/repo', 'owner/..', '-owner/repo', 'https://github.com.evil.test/owner/repo'])
    assert.equal(parseGithubRepo(input), '', String(input));
});

test('file sizes are readable', () => {
  assert.equal(formatFileSize(2071064), '2.0 MB');
  assert.equal(formatFileSize(812345), '793 KB');
  assert.equal(formatFileSize(10), '1 KB');
  assert.equal(formatFileSize(0), '');
  assert.equal(formatFileSize(undefined), '');
});

test('autoload: append once, and never a second kstuff', () => {
  assert.deepEqual(appendToAutoload('repo/a,!2000', 'local/b'), { result: 'added', list: 'repo/a,!2000,local/b' });
  assert.deepEqual(appendToAutoload('', 'local/b'), { result: 'added', list: 'local/b' });
  assert.deepEqual(appendToAutoload(undefined, 'local/b'), { result: 'added', list: 'local/b' });
  assert.deepEqual(appendToAutoload('local/b', 'local/b'), { result: 'present' });
  assert.deepEqual(appendToAutoload('repo/kstuff@1', 'local/KStuff-14.23'), { result: 'conflict' });
});
