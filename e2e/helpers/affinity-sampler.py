import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

arm = sys.argv[1]
directory = Path(os.environ['S04_TRIAL_DIR'])
root = os.getpid()
allowed = sorted(os.sched_getaffinity(0))
hz = os.sysconf('SC_CLK_TCK')
samples = []
errors = []
stop = threading.Event()
gpu_identity = None


def process(pid):
    try:
        stat = Path(f'/proc/{pid}/stat').read_text()
        fields = stat[stat.rfind(')') + 2:].split()
        cmd = Path(f'/proc/{pid}/cmdline').read_bytes().replace(b'\0', b' ').decode(errors='replace')
        return {'pid': pid, 'parent': int(fields[1]), 'start': int(fields[19]),
                'cpu': int(fields[11]) + int(fields[12]), 'cmd': cmd}
    except (OSError, ValueError, IndexError):
        return None


def descendants():
    processes = {int(p.name): value for p in Path('/proc').iterdir() if p.name.isdigit()
                 if (value := process(int(p.name))) is not None}
    ids = {root}
    while True:
        expanded = ids | {p['pid'] for p in processes.values() if p['parent'] in ids}
        if expanded == ids:
            return [processes[pid] for pid in ids if pid in processes]
        ids = expanded


def thread_data(pid):
    threads = []
    for entry in Path(f'/proc/{pid}/task').iterdir():
        tid = int(entry.name)
        try:
            sched = (entry / 'schedstat').read_text().split()
            threads.append({'tid': tid, 'name': (entry / 'comm').read_text().strip(),
                            'affinity': sorted(os.sched_getaffinity(tid)),
                            'runNs': int(sched[0]), 'waitNs': int(sched[1])})
        except (OSError, ValueError, IndexError) as error:
            errors.append(f'thread {pid}/{tid}: {error}')
    return threads


def configure_gpu(proc):
    pid = proc['pid']
    os.kill(pid, signal.SIGSTOP)
    try:
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            state = Path(f'/proc/{pid}/status').read_text()
            if any(line.startswith('State:') and '\tT' in line for line in state.splitlines()):
                break
            time.sleep(0.01)
        else:
            raise RuntimeError('GPU process did not stop')
        tids = [int(p.name) for p in Path(f'/proc/{pid}/task').iterdir()]
        before = {tid: sorted(os.sched_getaffinity(tid)) for tid in tids}
        if arm == 'B':
            for tid in tids:
                os.sched_setaffinity(tid, {allowed[0]})
        after = {tid: sorted(os.sched_getaffinity(tid)) for tid in tids}
        if arm == 'B' and any(value != [allowed[0]] for value in after.values()):
            raise RuntimeError('GPU affinity verification failed')
        return {'pid': pid, 'start': proc['start'], 'before': before, 'after': after}
    finally:
        os.kill(pid, signal.SIGCONT)


def sample():
    global gpu_identity
    processes = descendants()
    gpu = [p for p in processes if '--type=gpu-process' in p['cmd']]
    if len(gpu) == 1 and gpu_identity is None:
        try:
            gpu_identity = configure_gpu(gpu[0])
            (directory / 'ready.json').write_text(json.dumps({'allowed': allowed, 'gpu': gpu_identity, 'arm': arm}))
        except (OSError, RuntimeError) as error:
            errors.append(f'GPU setup: {error}')
    selected = []
    for proc in processes:
        category = 'gpu' if '--type=gpu-process' in proc['cmd'] else 'renderer' if '--type=renderer' in proc['cmd'] else None
        if category is None:
            continue
        try:
            threads = thread_data(proc['pid'])
            selected.append({k: proc[k] for k in ('pid', 'start', 'cpu')} | {'category': category, 'threads': threads})
        except OSError as error:
            errors.append(f'process {proc["pid"]}: {error}')
    samples.append({'monotonicMs': time.monotonic() * 1000, 'processes': selected})


def monitor():
    while not stop.is_set():
        try:
            sample()
        except Exception as error:
            errors.append(f'sample: {error}')
        stop.wait(1)


thread = threading.Thread(target=monitor)
thread.start()
try:
    status = subprocess.run(sys.argv[2:], check=False).returncode
finally:
    stop.set()
    thread.join()
    result = {'arm': arm, 'hz': hz, 'allowed': allowed, 'gpu': gpu_identity, 'errors': errors, 'samples': samples}
    (directory / 'proc-samples.json').write_text(json.dumps(result))
    print('AFFINITY_SAMPLER ' + json.dumps({'arm': arm, 'samples': len(samples), 'errors': errors, 'gpu': gpu_identity}), flush=True)
sys.exit(status)
