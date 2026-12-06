import json
import math
import sys
from pathlib import Path

mode = sys.argv[1]
root = Path('diagnostic-results')
records = []
for i in range(1, 6):
    path = root / f'trial-{i}.json'
    records.append(json.loads(path.read_text()) if path.exists() else None)

def identity(a, b):
    return len(a or []) == 1 and len(b or []) == 1 and all(a[0].get(k) == b[0].get(k) for k in ('pid', 'tid', 'startTime'))

def analyze(record):
    result = record['result']
    errors = []
    if not identity(result.get('navigationCandidates'), result.get('endCandidates')):
        errors.append('renderer identification')
    if not isinstance(result.get('frameDelta'), (int, float)):
        errors.append('frame delta missing')
    if record['status'] == 'timedOut':
        errors.append('test timeout')
    if result.get('mode') != 'B':
        return {'errors': errors}
    window = result.get('window')
    if not window or window.get('error') or not window.get('sampler'):
        return {'errors': errors + ['sampling window missing']}
    sampler = window['sampler']
    if sampler.get('error') or not identity(window['start'], window['end']) or not identity(result.get('navigationCandidates'), window['start']) or str(sampler['startTime']) != window['start'][0]['startTime']:
        errors.append('sampler or renderer identity')
    frames = window['frames']
    if len(frames) < 2 or abs(len(frames) - result.get('frameDelta', 0)) > 2 or any(a >= b for a, b in zip(frames, frames[1:])):
        errors.append('frame marks')
    before = min(window['before'], key=lambda x: x['b'] - x['a'])
    after = min(window['after'], key=lambda x: x['b'] - x['a'])
    lo1, hi1 = before['a'] - before['p'], before['b'] - before['p']
    lo2, hi2 = after['a'] - after['p'], after['b'] - after['p']
    if hi1 - lo1 > 50 or hi2 - lo2 > 50 or max(lo1, lo2) > min(hi1, hi2):
        errors.append('clock alignment')
    low, high = min(lo1, lo2), max(hi1, hi2)
    offset = (low + high) / 2
    samples = sampler['samples']
    if len(samples) < 2 or any(b['before'] < a['after'] or b['cpu'] < a['cpu'] or b['wait'] < a['wait'] for a, b in zip(samples, samples[1:])):
        errors.append('samples missing or counter reversed')
        return {'errors': errors, 'clocks': [before, after]}
    def point(frame):
        target = frame + offset
        index = min(range(len(samples)), key=lambda j: abs((samples[j]['before'] + samples[j]['after']) / 2e6 - target))
        sample = samples[index]
        point_ms = (sample['before'] + sample['after']) / 2e6
        distance = abs(point_ms - target)
        gaps = []
        if index > 0: gaps.append((sample['before'] - samples[index - 1]['after']) / 1e6)
        if index + 1 < len(samples): gaps.append((samples[index + 1]['before'] - sample['after']) / 1e6)
        uncertainty = distance + (high - low) / 2 + max(gaps, default=math.inf) + (sample['after'] - sample['before']) / 2e6
        return index, distance, uncertainty
    intervals = []
    rejected = 0
    for a, b in zip(frames, frames[1:]):
        if b - a < 1000: continue
        i, da, ua = point(a)
        j, db, ub = point(b)
        item = {'durationMs': b - a, 'boundaryDistanceMs': [da, db], 'uncertaintyMs': [ua, ub]}
        if ua > 150 or ub > 150 or i >= j or frames[0] + offset < samples[0]['before'] / 1e6 or frames[-1] + offset > samples[-1]['after'] / 1e6:
            item['rejected'] = 'boundary uncertainty or coverage'
        else:
            cpu = (samples[j]['cpu'] - samples[i]['cpu']) / 1e6 / (b - a)
            wait = (samples[j]['wait'] - samples[i]['wait']) / 1e6 / (b - a)
            residual = 1 - cpu - wait
            item.update(cpu=cpu, runqueue=wait, residual=residual)
            if any(x < 0 or x > 1 for x in (cpu, wait, residual)): item['rejected'] = 'counter ratio outside range'
        if 'rejected' in item: rejected += 1
        intervals.append(item)
    i, _, _ = point(frames[0])
    j, _, _ = point(frames[-1])
    duration = (samples[j]['after'] - samples[i]['after']) / 1e6
    whole = None if duration <= 0 else {'cpu': (samples[j]['cpu'] - samples[i]['cpu']) / 1e6 / duration, 'runqueue': (samples[j]['wait'] - samples[i]['wait']) / 1e6 / duration}
    if whole is not None: whole['residual'] = 1 - whole['cpu'] - whole['runqueue']
    return {'errors': errors, 'clocks': [before, after], 'intervals': intervals, 'rejected': rejected, 'whole': whole, 'samples': len(samples)}

report = []
for record in records:
    if record is None:
        report.append({'errors': ['trial missing']})
    else:
        try: report.append(analyze(record))
        except Exception as error: report.append({'errors': [f'analysis failed: {error}']})
valid = all(not entry['errors'] for entry in report)
if mode == 'compare' and valid:
    for i in (1, 3):
        left, middle, right = (records[j]['result']['frameDelta'] for j in (i - 1, i, i + 1))
        if left <= 0 or right <= 0 or not 0.8 <= middle / left <= 1.25 or not 0.8 <= middle / right <= 1.25:
            valid = False
        if records[i - 1]['status'] == records[i + 1]['status'] == 'passed' and records[i]['status'] != 'passed': valid = False
out = {'mode': mode, 'gatePassed': valid, 'records': records, 'analysis': report}
(root / f'{mode}-analysis.json').write_text(json.dumps(out, indent=2))
print(json.dumps(out))
if mode == 'compare' and not valid: sys.exit(1)
