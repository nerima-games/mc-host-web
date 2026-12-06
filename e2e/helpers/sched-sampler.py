import json
import select
import sys
import time

pid = int(sys.argv[1])
path = f'/proc/{pid}/task/{pid}/schedstat'
stat_path = f'/proc/{pid}/stat'
start_time = open(stat_path).read().rsplit(')', 1)[1].split()[19]
samples = []
error = None
stopping = False
while True:
    a = time.monotonic_ns()
    try:
        cpu, wait, _ = map(int, open(path).read().split())
        current = open(stat_path).read().rsplit(')', 1)[1].split()[19]
        b = time.monotonic_ns()
        if current != start_time:
            raise RuntimeError('process start time changed')
        samples.append({'before': a, 'after': b, 'cpu': cpu, 'wait': wait})
        if len(samples) == 1:
            print('READY', flush=True)
    except Exception as exc:
        error = str(exc)
        break
    if stopping:
        break
    if select.select([sys.stdin], [], [], 0.1)[0]:
        sys.stdin.readline()
        stopping = True
print(json.dumps({'pid': pid, 'tid': pid, 'startTime': start_time, 'samples': samples, 'error': error}), flush=True)
