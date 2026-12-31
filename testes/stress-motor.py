"""Exercise the packaged Windows motor with a private profile and loopback port.

Usage: python testes/stress-motor.py <exe> <1080p 30fps face clip >=30s>
                                 <1080p 30fps no-face clip >=2s> <output-dir>
"""
from concurrent.futures import ThreadPoolExecutor
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import uuid4


class Memory(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('faults', wintypes.DWORD)] + [
        (name, ctypes.c_size_t) for name in ('peak', 'working', 'peak_paged', 'paged',
                                             'peak_nonpaged', 'nonpaged', 'pagefile', 'peak_pagefile')]


def resources(process):
    handle = wintypes.HANDLE(int(process._handle))
    memory = Memory()
    memory.size = ctypes.sizeof(memory)
    if not ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(memory), memory.size):
        raise ctypes.WinError()
    creation, exit_time, kernel, user = (wintypes.FILETIME() for _ in range(4))
    if not ctypes.windll.kernel32.GetProcessTimes(handle, ctypes.byref(creation), ctypes.byref(exit_time),
                                                 ctypes.byref(kernel), ctypes.byref(user)):
        raise ctypes.WinError()
    cpu = sum((t.dwHighDateTime << 32) + t.dwLowDateTime for t in (kernel, user)) / 10**7
    return {'workingMiB': round(memory.working / 2**20, 2), 'peakWorkingMiB': round(memory.peak / 2**20, 2),
            'cpuSeconds': round(cpu, 3)}


def run(exe, face, blank, out):
    out.mkdir(parents=True, exist_ok=True)
    profile = Path(tempfile.mkdtemp(prefix='motor-', dir=out))
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    env = dict(os.environ, ANCHOR_PORTA=str(port))
    for key, name in (('LOCALAPPDATA', 'local'), ('APPDATA', 'roaming'), ('TEMP', 'temp'), ('TMP', 'temp')):
        directory = profile / name
        directory.mkdir(exist_ok=True)
        env[key] = str(directory)

    def http(route, payload=None):
        data = None if payload is None else json.dumps(payload).encode('utf-8')
        request = Request(f'http://127.0.0.1:{port}/v1/{route}', data=data,
                          headers={'Content-Type': 'application/json'})
        try:
            with urlopen(request, timeout=12) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            with error:
                return error.code, json.load(error)

    def get_final(task_id):
        for _ in range(480):
            code, state = http(f'analises/{task_id}')
            assert code == 200, state
            if state['state'] not in ('queued', 'running'):
                return state
            time.sleep(0.25)
        raise TimeoutError(f'análise {task_id} sem estado terminal')

    def task(video, duration, size):
        width, height = size
        return dict(job=dict(format='anchor-face-job', version=1, requestId='stress-' + uuid4().hex,
                             mediaPath=str(video), selection={'name': 'Fixture de teste'},
                             width=width, height=height, inPoint=0, outPoint=duration, fps=30),
                    options=dict(referencia='video15', passo=1, analise=960, usar_proxy=False))

    process = subprocess.Popen([str(exe)], cwd=profile, env=env, creationflags=subprocess.CREATE_NO_WINDOW)
    result = {}
    try:
        for _ in range(150):
            if process.poll() is not None:
                raise RuntimeError(f'motor encerrou na partida ({process.returncode})')
            try:
                code, status = http('status')
                if code == 200 and status.get('pid') in (None, process.pid):
                    break
            except URLError:
                time.sleep(0.2)
        else:
            raise RuntimeError('motor não respondeu na porta de teste')
        assert status['service'] == 'anchor-rosto', status
        result['version'] = status['version']
        result['startup'] = resources(process)
        fixture = task(face, 30, (1920, 1080))
        fixture['options']['referencia'] = 'caixa'
        code, found = http('rostos', fixture)
        assert code == 200 and found['faces'], found
        target = max(found['faces'], key=lambda f: f['width'] * f['height'])
        fixture['options'].update(referencia='video15', alvo=[target['x'], target['y']])

        started = time.perf_counter()
        code, pending = http('analises', fixture)
        assert code == 202, pending
        duplicate = dict(fixture, job=dict(fixture['job'], requestId='stress-concorrente-'+uuid4().hex, outPoint=22))
        code, busy = http('analises', duplicate)
        assert code == 409, busy
        with ThreadPoolExecutor(max_workers=8) as workers:
            responses = list(workers.map(lambda _: http('status')[0], range(48)))
        assert responses == [200] * 48, responses
        done = get_final(pending['id'])
        assert done['state'] == 'done', {k: v for k, v in done.items() if k != 'result'}
        rows = done['result']['rows']
        assert len(rows) >= 850, len(rows)
        assert all(a['time'] < b['time'] for a, b in zip(rows, rows[1:])), 'amostras fora de ordem'
        result['load'] = dict(statusRequests=len(responses), competingHttpCode=code, rows=len(rows),
                              coverage=done['result']['coverage'], wallSeconds=round(time.perf_counter()-started, 3),
                              **resources(process))

        code, missing = http('rostos', task(profile / 'ausente.mp4', 2, (640, 480)))
        assert 400 <= code < 500 and missing.get('error'), missing
        result['missingMediaHttpCode'] = code
        code, empty = http('rostos', task(blank, 2, (1920, 1080)))
        assert code == 200 and empty.get('faces') == [], empty
        result['noFace'] = 'zero candidatos'

        code, pending = http('analises', duplicate)
        assert code == 202, pending
        start_cancel = time.perf_counter()
        code, cancelled = http(f"analises/{pending['id']}/cancelar", {})
        assert code == 200, cancelled
        end = get_final(pending['id'])
        assert end['state'] == 'cancelled', end['state']
        result['cancelWallSeconds'] = round(time.perf_counter()-start_cancel, 3)
    finally:
        if process.poll() is None:
            try:
                http('encerrar', {})
                process.wait(timeout=15)
            except (URLError, subprocess.TimeoutExpired):
                process.kill()
                process.wait(timeout=5)
        result['exitCode'] = process.returncode
        (out / 'motor-stress.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    assert process.returncode == 0, result
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    run(*(Path(value).resolve() for value in sys.argv[1:5]))
