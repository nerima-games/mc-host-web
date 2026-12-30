import json
import math
import os
import statistics
import sys
from pathlib import Path


def read_sample(directory: Path, name: str) -> dict:
    data = json.loads((directory / f'{name}.json').read_text())
    loaded = data['milestone']['millis']
    rendered = data['renderedMilestone']['millis']
    if not all(isinstance(value, (int, float)) and math.isfinite(value) for value in (loaded, rendered)):
        raise ValueError(f'{name}: invalid milestone')
    if rendered < loaded or data['renderedMilestone']['frames'] is None:
        raise ValueError(f'{name}: invalid milestone order')
    events = sorted(
        (event for event in data['events'] if event['name'].startswith('probe:mesh:')),
        key=lambda event: event['start'] + event['duration'],
    )
    coordinates = set()
    mesh = None
    for event in events:
        coordinates.add(event['name'].split(':')[2])
        if len(coordinates) == 289:
            mesh = event['start'] + event['duration']
            break
    if mesh is None or not math.isfinite(mesh):
        raise ValueError(f'{name}: 289 unique meshes missing')
    return {'name': name, 'loaded_ms': loaded, 'mesh_ms': mesh, 'rendered_ms': rendered,
            'frames_at_loaded': data['milestone']['frames'], 'frames_at_rendered': data['renderedMilestone']['frames']}


def main() -> None:
    if len(sys.argv) != 2:
        raise ValueError('expected results directory')
    directory = Path(sys.argv[1])
    samples = {}
    comparisons = []
    controls = []
    for round_number in range(1, 5):
        names = [f'ab-{round_number}-{suffix}' for suffix in ('a1', 'b1', 'b2', 'a2')]
        names += [f'aa-{round_number}-a{number}' for number in range(1, 5)]
        for name in names:
            samples[name] = read_sample(directory, name)
        comparisons.extend([(names[0], names[1]), (names[3], names[2])])
        controls.extend([(names[4], names[5]), (names[6], names[7])])

    metrics = {}
    for metric in ('loaded_ms', 'rendered_ms'):
        ab = [{'main': a, 'candidate': b, 'difference_ms': samples[b][metric] - samples[a][metric]} for a, b in comparisons]
        aa = [{'first': a, 'second': b, 'difference_ms': samples[b][metric] - samples[a][metric]} for a, b in controls]
        ab_median = statistics.median(pair['difference_ms'] for pair in ab)
        aa_median = statistics.median(abs(pair['difference_ms']) for pair in aa)
        metrics[metric] = {'comparisons': ab, 'controls': aa, 'candidate_minus_main_median_ms': ab_median,
                           'control_absolute_median_ms': aa_median, 'not_slower': ab_median <= aa_median}

    result = {
        'run_url': f"{os.environ['GITHUB_SERVER_URL']}/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{os.environ['GITHUB_RUN_ID']}",
        'main_sha': 'e87efe563dcab31c7c4d86760248877b4eefdfc8',
        'candidate_sha': os.environ['GITHUB_SHA'],
        'samples': samples,
        'metrics': metrics,
        'decision': 'not_slower' if all(metric['not_slower'] for metric in metrics.values()) else 'slower',
    }
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
