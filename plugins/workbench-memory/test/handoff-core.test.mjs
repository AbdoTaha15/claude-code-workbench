import { test } from 'node:test'
import assert from 'node:assert/strict'

import * as core from '../lib/handoff-core.mjs'
import * as node from '../lib/handoff.mjs'

// Fake secrets are built from pieces so no scanner reads the source as one.
const AWS = 'AKIA' + 'ABCDEFGHIJKLMNOP'
const OPENAI = 'sk-' + 'a1B2c3D4e5F6g7H8i9J0kL'
const GITHUB = 'gh' + 'p_' + 'x'.repeat(36)
const SLACK = 'xox' + 'b-' + '1234567890-abcdef'
const KEY = '-----BEGIN RSA PRIVATE ' + 'KEY-----\nMIIEow\nIBAAK\n-----END RSA PRIVATE ' + 'KEY-----'

// The one scrub table: hooks/note.ts (the mod), hooks/inject.mjs and
// bin/workbench-handoff all use this module's scrub.
test('scrub redacts each pattern', () => {
  assert.equal(core.scrub(`aws ${AWS} end`), 'aws [redacted] end')
  assert.equal(core.scrub(`key ${OPENAI} end`), 'key [redacted] end')
  assert.equal(core.scrub(`gh ${GITHUB} end`), 'gh [redacted] end')
  assert.equal(core.scrub(`slack ${SLACK} end`), 'slack [redacted] end')
  assert.equal(core.scrub(`pem\n${KEY}\nafter`), 'pem\n[redacted]\nafter')
  assert.equal(core.scrub('db Password: hunter2 ok'), 'db [redacted] ok')
  assert.equal(
    core.scrub('SECRET=abc123 TOKEN = xyz API_KEY:k1 api-key=k2 apikey=k3'),
    '[redacted] [redacted] [redacted] [redacted] [redacted]',
  )
  // Words that only look like the names are left alone.
  assert.equal(core.scrub('max_tokens is 1024; the token budget; sk-short'), 'max_tokens is 1024; the token budget; sk-short')
})

test('scrub redacts secret values under JSON keys', () => {
  for (const key of ['password', 'secret', 'token', 'api_key', 'API_KEY']) {
    assert.equal(core.scrub(`{"user": "a", "${key}": "s3cr3t value", "n": 1}`), '{"user": "a", [redacted], "n": 1}', key)
  }
  assert.equal(core.scrub('{"token":"x\\"y"}'), '{[redacted]}')
  assert.equal(core.scrub('{"max_tokens": 1024, "tokenizer": "bpe"}'), '{"max_tokens": 1024, "tokenizer": "bpe"}')
})

test('scrub redacts a Bearer authorization header', () => {
  assert.equal(core.scrub('curl -H Authorization: Bearer abc.def-123 https://x'), 'curl -H [redacted] https://x')
  assert.equal(core.scrub('authorization:bearer   tok'), '[redacted]')
  assert.equal(core.scrub('Authorization: Basic'), 'Authorization: Basic')
})

test('scrub redacts a fine-grained GitHub token', () => {
  const pat = 'github' + '_pat_' + '11ABCDEFG0' + 'x'.repeat(40)
  assert.equal(core.scrub(`use ${pat} here`), 'use [redacted] here')
  assert.equal(core.scrub('github_pat_short'), 'github_pat_short')
})

test('an unterminated private key block is redacted to the end', () => {
  assert.equal(core.scrub(`before\n-----BEGIN PRIVATE ${'KEY'}-----\nMIIEow\nIBAAK`), 'before\n[redacted]')
  // Two whole blocks stay two redactions, with the text between them kept.
  assert.equal(core.scrub(`${KEY}\nmid\n${KEY}`), '[redacted]\nmid\n[redacted]')
})

// One slug function for the writer (mod, helper) and the reader.
test('projectSlug turns the project directory into one folder name', () => {
  for (const [root, slug] of [
    ['/projects/my-app', 'projects-my-app'],
    ['/projects/my-app/', 'projects-my-app'],
    ['/srv/a b/c.d', 'srv-a b-c.d'],
    ['C:\\Users\\dev\\app', 'C--Users-dev-app'],
    ['/', 'root'],
  ]) {
    assert.equal(core.projectSlug(root), slug)
  }
})

test('capNote, summaryName and summariesToPrune', () => {
  assert.equal(core.capNote('abc', 3), 'abc')
  assert.equal(core.capNote('abcd', 3), 'ab…')
  assert.equal(core.summaryName(Date.UTC(2026, 11, 3, 1, 2, 3, 456)), '2026-12-03T01-02-03Z.md')
  const names = Array.from({ length: 12 }, (_, i) => core.summaryName(Date.UTC(2026, 11, 1 + i, 8)))
  assert.deepEqual(core.summariesToPrune(['latest.md', 'notes.txt', ...[...names].reverse()]), [names[1], names[0]])
})

test('the Node wrapper re-exports the core, not a copy', () => {
  for (const name of ['projectSlug', 'scrub', 'capNote', 'summaryName', 'summariesToPrune', 'NOTE_MAX', 'KEEP_SUMMARIES', 'MAX_AGE_MS', 'SUMMARY_NAME']) {
    assert.equal(node[name], core[name], name)
  }
})
