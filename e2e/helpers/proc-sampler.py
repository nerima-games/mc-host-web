import json
import os
import subprocess
import sys
import threading
import time

root = os.getpid()
hz = os.sysconf('SC_CLK_TCK')
samples = []
stop = threading.Event()


def read_process(pid):
    try:
        stat = open(f'/proc/{pid}/stat').read()
        end = stat.rfind(')')
        fields = stat[end + 2:].split()
        cmd = open(f'/proc/{pid}/cmdline', 'rb').read().replace(b'\0', b' ').decode(errors='replace')
        return {'pid': pid, 'parent': int(fields[1]), 'cpu': int(fields[11]) + int(fields[12]),
                'start': int(fields[19]), 'cmd': cmd}
    except (OSError, ValueError, IndexError):
        return None


def sample():
    processes = {}
    for name in os.listdir('/proc'):
        if name.isdigit():
            proc = read_process(int(name))
            if proc:
                processes[proc['pid']] = proc
    descendants = {root}
    while True:
        expanded = descendants | {p['pid'] for p in processes.values() if p['parent'] in descendants}
        if expanded == descendants:
            break
        descendants = expanded
    def category(proc):
        cmd = proc['cmd']
        if proc['pid'] == root:
            return 'sampler'
        if '--type=renderer' in cmd:
            return 'renderer'
        if '--type=gpu-process' in cmd:
            return 'gpu'
        if 'chrome' in cmd or 'chromium' in cmd:
            return 'browser-other'
        if 'vite' in cmd:
            return 'preview-server'
        if 'multiplayer' in cmd or 'mc-server' in cmd:
            return 'multiplayer-server'
        if 'playwright' in cmd or 'pnpm e2e:browser' in cmd:
            return 'playwright'
        return 'unclassified'
    chosen = []
    for pid in descendants:
        if pid in processes:
            proc = processes[pid]
            chosen.append({k: proc[k] for k in ('pid', 'parent', 'cpu', 'start')} | {'category': category(proc)})
    with open('/proc/stat') as f:
        lines = f.readlines()
    cpu = next(line for line in lines if line.startswith('cpu ')).split()[1:]
    running = next((int(line.split()[1]) for line in lines if line.startswith('procs_running ')), None)
    return {'monotonicMs': time.monotonic() * 1000, 'cpuTotal': [int(x) for x in cpu],
            'procsRunning': running, 'processes': chosen}


def run_sampler():
    while not stop.is_set():
        try:
            samples.append(sample())
        except Exception as error:
            samples.append({'monotonicMs': time.monotonic() * 1000, 'error': str(error)})
        stop.wait(1)


thread = threading.Thread(target=run_sampler)
thread.start()
try:
    result = subprocess.run(sys.argv[1:], check=False).returncode
finally:
    stop.set()
    thread.join()
    samples.append(sample())
    with open('proc-samples.json', 'w') as output:
        json.dump({'hz': hz, 'samples': samples}, output)
    print('PROC_SAMPLER ' + json.dumps({'hz': hz, 'samples': len(samples),
                                        'errors': sum('error' in s for s in samples)}), flush=True)
sys.exit(result)
