import { readFileSync } from 'node:fs'

const fields = ['adoptedCheckpoint', 'adoptedFrom', 'attemptCheckpoint', 'attemptJournal', 'attemptLive',
  'checkpoint', 'deleted', 'follows', 'journal', 'live', 'locked', 'newerWritten', 'outcome']
const booleans = new Set(['adoptedCheckpoint', 'attemptCheckpoint', 'checkpoint', 'deleted', 'newerWritten'])

function parseState(label) {
  const state = {}
  for (const line of label.split('\n')) {
    const match = /^\/\\ (\w+) = (.+)$/.exec(line)
    if (!match || !fields.includes(match[1]) || Object.hasOwn(state, match[1])) throw new Error(`Invalid state field: ${line}`)
    const [, name, value] = match
    if (booleans.has(name)) {
      if (value !== 'TRUE' && value !== 'FALSE') throw new Error(`Invalid boolean: ${line}`)
      state[name] = value === 'TRUE'
    } else if (name === 'follows') {
      if (value !== '{"absent"}') throw new Error(`Invalid follows: ${value}`)
      state[name] = ['absent']
    } else {
      const parsed = JSON.parse(value)
      if (typeof parsed !== 'string') throw new Error(`Invalid state value: ${line}`)
      state[name] = parsed
    }
  }
  if (Object.keys(state).length !== fields.length) throw new Error('Missing state field')
  return Object.fromEntries(fields.map((name) => [name, state[name]]))
}

export function parseGraph(dot) {
  const nodes = new Map()
  const initial = new Set()
  const edges = []
  for (const line of dot.split('\n')) {
    const node = /^(-?\d+) \[label="((?:\\.|[^"\\])*)"(,style = filled)?\];?$/.exec(line)
    if (node) {
      if (nodes.has(node[1])) throw new Error(`Duplicate node: ${node[1]}`)
      nodes.set(node[1], parseState(JSON.parse(`"${node[2]}"`)))
      if (node[3]) initial.add(node[1])
      continue
    }
    const edge = /^(-?\d+) -> (-?\d+) \[label="(Lifecycle[A-Za-z0-9]+)",color="black",fontcolor="black"\];$/.exec(line)
    if (edge) {
      edges.push([edge[1], edge[2], edge[3]])
      continue
    }
    if (line === '' || ['strict digraph DiskGraph {', 'nodesep=0.35;', 'subgraph cluster_graph {', 'color="white";', '}'].includes(line)
      || /^\{rank = same; (?:-?\d+;)+\}$/.test(line)) continue
    throw new Error(`Invalid DOT line: ${line}`)
  }
  if (nodes.size === 0 || initial.size === 0 || edges.length === 0) throw new Error('Incomplete TLC graph')
  const ordered = [...nodes].map(([id, state]) => [id, JSON.stringify(state)]).sort((a, b) => a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)
  const ids = new Map()
  const states = []
  for (const [oldId, state] of ordered) {
    if (states.at(-1) === state) throw new Error('Duplicate state value')
    ids.set(oldId, states.length)
    states.push(state)
  }
  const normalizedEdges = new Set()
  for (const [from, to, action] of edges) {
    if (!ids.has(from) || !ids.has(to)) throw new Error('Graph edge has a missing node')
    normalizedEdges.add(JSON.stringify([ids.get(from), ids.get(to), action]))
  }
  const result = {
    initial: [...initial].map((id) => ids.get(id)).sort((a, b) => a - b),
    nodes: states.map((state) => JSON.parse(state)),
    edges: [...normalizedEdges].map((edge) => JSON.parse(edge)).sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0)),
  }
  return `${JSON.stringify(result, null, 2)}\n`
}

export function assertGraphFresh(actual, path) {
  const expected = readFileSync(path)
  const generated = Buffer.from(actual)
  if (expected.equals(generated)) return
  let offset = 0
  while (offset < expected.length && offset < generated.length && expected[offset] === generated[offset]) offset += 1
  throw new Error(`Stale graph ${path}: first difference at byte ${offset}`)
}
