import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { assertGraphFresh, parseGraph } from './graph.mjs'

const state = (outcome) => [
  '/\\ newerWritten = FALSE', '/\\ follows = {"absent"}', '/\\ adoptedCheckpoint = FALSE',
  `/\\ outcome = "${outcome}"`, '/\\ journal = "valid"', '/\\ deleted = FALSE',
  '/\\ attemptJournal = "waiting"', '/\\ adoptedFrom = "head-read"', '/\\ checkpoint = FALSE',
  '/\\ attemptCheckpoint = FALSE', '/\\ live = "absent"', '/\\ locked = "old"', '/\\ attemptLive = "none"',
].join('\n')
const node = (id, value, initial = false) => `${id} [label=${JSON.stringify(state(value))}${initial ? ',style = filled' : ''}]`
const edge = (from, to, action) => `${from} -> ${to} [label="${action}",color="black",fontcolor="black"];`
const graph = (lines) => ['strict digraph DiskGraph {', 'nodesep=0.35;', 'subgraph cluster_graph {', 'color="white";', ...lines, '}', '}', ''].join('\n')

test('normalizes state order and IDs while preserving initials, labels and self edges', () => {
  const left = graph([node('1', 'active', true), node('2', 'released'),
    edge('1', '2', 'LifecycleHide'), edge('1', '2', 'LifecycleRelease'), edge('2', '2', 'LifecycleHide'), edge('1', '2', 'LifecycleHide')])
  const right = graph([edge('-4', '9', 'LifecycleRelease'), node('9', 'released'),
    edge('9', '9', 'LifecycleHide'), node('-4', 'active', true), edge('-4', '9', 'LifecycleHide')])
  const parsed = JSON.parse(parseGraph(left))
  assert.equal(parseGraph(left), parseGraph(right))
  assert.equal(parsed.nodes.length, 2)
  const active = parsed.nodes.findIndex((value) => value.outcome === 'active')
  const released = parsed.nodes.findIndex((value) => value.outcome === 'released')
  assert.notEqual(active, -1)
  assert.notEqual(released, -1)
  assert.deepEqual(parsed.initial, [active])
  assert.deepEqual(new Set(parsed.edges.map((value) => JSON.stringify(value))), new Set([
    JSON.stringify([active, released, 'LifecycleHide']), JSON.stringify([active, released, 'LifecycleRelease']),
    JSON.stringify([released, released, 'LifecycleHide']),
  ]))
  const both = JSON.parse(parseGraph(graph([node('1', 'active', true), node('2', 'released', true), edge('1', '2', 'LifecycleHide')])))
  assert.deepEqual(both.initial, [active, released].sort((a, b) => a - b))
})

test('rejects missing endpoints, unreadable labels and incomplete state', () => {
  assert.throws(() => parseGraph(graph([node('1', 'active', true), edge('1', '2', 'LifecycleHide')])), /missing node/)
  assert.throws(() => parseGraph(graph([node('1', 'active', true), '1 -> 1 [label="",color="black",fontcolor="black"];'])), /Invalid DOT line/)
  assert.throws(() => parseGraph(graph(['1 [label="invalid",style = filled]', edge('1', '1', 'LifecycleHide')])), /Invalid state field/)
})

test('detects a changed byte and reports its position', () => {
  const directory = mkdtempSync(join(tmpdir(), 'graph-test-'))
  try {
    const path = join(directory, 'graph.json')
    writeFileSync(path, 'abc\n')
    assert.doesNotThrow(() => assertGraphFresh('abc\n', path))
    assert.throws(() => assertGraphFresh('abx\n', path), /first difference at byte 2/)
  } finally {
    rmSync(directory, { recursive: true })
  }
})
