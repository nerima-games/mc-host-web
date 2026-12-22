import json
import pathlib
import sys

directory = pathlib.Path(sys.argv[1])
rows = []
missing = []
for round_number in range(1, 6):
    for revision in ('before', 'main', 'main-aa', 'head'):
        path = directory / f'{round_number}-{revision}-0.json'
        if not path.exists():
            missing.append(path.name)
            continue
        data = json.loads(path.read_text())
        rows.append({'round': round_number, 'revision': revision, 'frames': data['framesAtEnd'] - data['framesAtStart'], 'elapsedMs': data['elapsedMs'], 'fps': (data['framesAtEnd'] - data['framesAtStart']) * 1000 / data['elapsedMs']})
(directory / 'summary.json').write_text(json.dumps({'rows': rows, 'missing': missing}, indent=2))
print(json.dumps({'rows': rows, 'missing': missing}, indent=2))
if missing:
    sys.exit(1)
