#!/usr/bin/env python3
"""Crash guard: real guard file and slot storage, one process per manager start.

Covers updates installed after launch, crashes behind a manager handoff, manager
restarts within a boot, clock corrections, orderly exits, damaged guard files and
PM NG's restart marker."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
argparse.ArgumentParser().parse_args()
os.environ.setdefault('ASAN_OPTIONS', 'detect_leaks=1:halt_on_error=1')
os.environ.setdefault('UBSAN_OPTIONS', 'halt_on_error=1:print_stacktrace=1')
checks = 0


def check(condition, message=''):
    global checks
    checks += 1
    assert condition, message


with tempfile.TemporaryDirectory(prefix='pldmgr-guard-') as temp:
    build = Path(temp).resolve()
    data = build / 'data'
    (build / 'pldmgr.h').write_text((ROOT / 'include/pldmgr.h').read_text().replace('/data/pldmgr', str(data)))
    flags = shlex.split(os.environ.get('HOST_CC', 'clang')) + [
        '-std=c11', '-D_DEFAULT_SOURCE', '-g', '-O1', '-Wall', '-Wextra', '-pthread', '-ffunction-sections', '-fdata-sections',
        '-fno-omit-frame-pointer', '-fsanitize=address,undefined', '-I' + str(build), '-Iinclude', '-DBOOT_GUARD_PROBATION_SECONDS=1']
    binary = build / 'guard_tests'

    def compile_source(source):
        obj = build / (Path(source).stem + '.o')
        subprocess.run(flags + ['-c', source, '-o', str(obj)], cwd=ROOT, check=True)
        return str(obj)
    with ThreadPoolExecutor(3) as pool:
        objects = list(pool.map(compile_source, [*(f'src/{name}.c' for name in ['boot_guard', 'slot', 'json_helpers', 'utils', 'sha256', 'config']),
                                                 'tests/boot_guard_driver.c']))
    subprocess.run(flags + objects + ['-Wl,-dead_strip' if sys.platform == 'darwin' else '-Wl,--gc-sections', '-o', str(binary)], check=True)
    guard, marker = data / 'boot_guard.txt', data / 'self_update_restart.txt'
    A, B, C = 'local/a', 'local/b', 'local/c'

    def run(boot, *actions):
        result = subprocess.run([str(binary), str(boot), *map(str, actions)], capture_output=True, text=True, timeout=60)
        assert result.returncode == 0, result.stdout + result.stderr
        return result.stdout.strip()

    def version(slot):
        return json.loads((data / 'payloads' / slot / 'meta.json').read_text()).get('version', '')

    def lines():
        return dict(line.split('=', 1) for line in guard.read_text().splitlines())

    def world(*slots):
        """Each slot at v2 with v1 retained, nothing on trial."""
        for slot in slots:
            run(1, 'plain', slot, 'v1', 'plain', slot, 'v2')
        guard.unlink(missing_ok=True)

    # Nothing on trial: launches are not recorded, no file appears.
    world(A, B, C)
    check(run(1000, 'start', 'launch', A, 'done') == 'rolled:0' and not guard.exists())

    # Installed after its launch, by hand or through the API: the pair outlives
    # the restart, the next boot launches it, crashes, and it is undone although
    # another manager came up first and handed over to this one.
    run(1000, 'start', 'launch', A, 'done', 'install', A, 'v3')
    check(lines() == {'state': 'clean', 'boot': '1000', 'launched': '', 'unproven': f'{A}|v3'}, guard.read_text())
    check(run(5000, 'start', 'launch', B, 'launch', A) == 'rolled:0' and version(A) == 'v3')
    check(lines() == {'state': 'launching', 'boot': '5000', 'launched': f'{A}|v3', 'unproven': f'{A}|v3'}, guard.read_text())
    check(run(9000, 'takeover') == f'skip:{A}|v3 rolled:1' and version(A) == 'v2' and version(B) == 'v2')
    check(lines() == {'state': 'clean', 'boot': '9000', 'launched': '', 'unproven': ''}, guard.read_text())
    check(run(9000, 'start') == 'rolled:0' and version(A) == 'v2')

    # Manager restarts within one boot are no crash, replaced instance or not,
    # and prove nothing. The boot time may drift with clock corrections.
    world(A)
    run(5000, 'install', A, 'v3', 'launch', A)
    for start, boot in [('takeover', 5000), ('start', 5000), ('start', 5007), ('start', 5000)]:
        check(run(boot, start, 'launch', A, 'done') == 'rolled:0' and version(A) == 'v3', (start, boot))
        check(lines()['unproven'] == f'{A}|v3')
    # The clock is set by hours while the update is on trial.
    run(5000, 'start', 'launch', A, 'done', 'clock', 90000)
    check(lines()['boot'] == '90000' and lines()['state'] == 'probation')
    check(run(90001, 'start') == 'rolled:0' and version(A) == 'v3')
    # An orderly exit within probation, then a reboot.
    run(90001, 'start', 'launch', A, 'done', 'stop')
    check(run(95000, 'start') == 'rolled:0' and version(A) == 'v3' and lines()['unproven'] == f'{A}|v3')
    # A crash during probation counts; a healthy run ends the trial for good.
    run(95000, 'start', 'launch', A, 'done')
    check(run(96000, 'start') == f'skip:{A}|v3 rolled:1' and version(A) == 'v2')
    run(96000, 'install', A, 'v4', 'launch', A, 'healthy')
    check(lines() == {'state': 'clean', 'boot': '96000', 'launched': '', 'unproven': ''}, guard.read_text())
    run(97000, 'start', 'launch', A)
    check(run(98000, 'start') == 'rolled:0' and version(A) == 'v4')

    # Only what ran is proven: v5 arrived while v4 was on trial.
    world(A)
    run(100, 'install', A, 'v4', 'launch', A, 'install', A, 'v5', 'healthy')
    check(lines()['unproven'] == f'{A}|v5')
    # Several on trial: all launched ones go back; not reached (C) stays on trial.
    world(A, B, C)
    run(100, 'install', A, 'v3', 'install', B, 'v3', 'install', C, 'v3', 'launch', A, 'launch', B)
    check(run(500, 'start') == f'skip:{A}|v3 skip:{B}|v3 rolled:2')
    check([version(A), version(B), version(C)] == ['v2', 'v2', 'v3'] and lines()['unproven'] == f'{C}|v3')

    # A build changed or restored by hand since is never touched.
    world(A)
    run(100, 'install', A, 'v3', 'launch', A, 'plain', A, 'v9')
    check(run(500, 'start') == 'rolled:0' and version(A) == 'v9' and lines()['unproven'] == '')
    run(500, 'install', A, 'v10', 'restore', A, 'launch', A)
    check(lines()['launched'] == '' and lines()['unproven'] == '')
    check(run(900, 'start') == 'rolled:0' and version(A) == 'v9')
    # Uploads without a version are covered too, but there is nothing to skip.
    run(900, 'install', A, '', 'launch', A)
    check(run(1500, 'start') == 'rolled:1' and version(A) == 'v9')
    # No retained build: nothing to go back to, and startup carries on.
    run(1500, 'install', 'local/new', 'v1', 'launch', 'local/new')
    check(run(2500, 'start') == 'rolled:0' and version('local/new') == 'v1' and lines()['state'] == 'clean')

    # Autoload can't launch a new build before the guard knows about it.
    world(A)
    run(100, 'race', A, 'v3')
    check(lines()['launched'] == f'{A}|v3' and lines()['state'] == 'launching', guard.read_text())
    check(run(500, 'start') == f'skip:{A}|v3 rolled:1' and version(A) == 'v2')
    # A version that holds the file's own separators is guarded and skipped by its real name.
    world(A)
    run(100, 'install', A, '1.0, build|3', 'launch', A)
    check(lines()['unproven'] == f'{A}|1.0_ build_3', guard.read_text())
    check(run(500, 'start') == f'skip:{A}|1.0, build|3 rolled:1' and version(A) == 'v2')
    # The same build recorded under another version stays on trial, also while it runs.
    world(A, B)
    run(100, 'install', A, '1.0', 'launch', A, 'plain', A, 'v1.0', 'rename', A, '1.0', 'v1.0', 'rename', B, 'v2', 'v3', 'rename', A, '9', '8')
    check(lines()['unproven'] == lines()['launched'] == f'{A}|v1.0', guard.read_text())
    check(run(500, 'start') == f'skip:{A}|v1.0 rolled:1')

    # Boot time unavailable (now or when recorded): a replaced instance decides.
    world(A)
    for recorded, now in [(0, 0), (5000, 0), (0, 5000)]:
        run(recorded, 'install', A, 'v3', 'launch', A)
        check(run(now, 'takeover') == 'rolled:0' and version(A) == 'v3', (recorded, now))
        run(recorded, 'start', 'launch', A)
        check(run(now, 'start').endswith('rolled:1') and version(A) == 'v2', (recorded, now))
    # Written by Neo 0.7: no boot, no unproven list.
    run(1, 'plain', A, 'v3')
    guard.write_text(f'state=probation\nlaunched={A}|v3\n')
    check(run(5000, 'takeover') == 'rolled:0' and lines()['unproven'] == f'{A}|v3')
    guard.write_text(f'state=probation\nlaunched={A}|v3\n')
    check(run(5000, 'start') == f'skip:{A}|v3 rolled:1' and version(A) == 'v2')

    # Damaged files: malformed pairs are ignored and the file is repaired.
    run(1, 'plain', A, 'v3')
    for junk in [b'', b'\0\0\xff\xfe', b'state=launching', b'launched=|||,,|x,repo/|\nstate=probation\nboot=zz\n', b'x' * 200000,
                 b'state=launching\nboot=1\nlaunched=../../etc|1,local/a/../b|2,' + b'A' * 5000 + b'\nunproven=local/a']:
        guard.write_bytes(junk)
        check(run(100, 'start') == 'rolled:0' and version(A) == 'v3', junk[:60])
        check(lines()['state'] == 'clean' and lines()['boot'] == '100' and 'etc' not in guard.read_text() and '..' not in guard.read_text(), guard.read_text())
    guard.write_text('unproven=' + ','.join(f'local/p{i}|{i}' for i in range(200)) + '\n')
    run(100, 'start')
    check(guard.read_text().count('|') == 64 and 'local/p199|199' in guard.read_text())

    # PM NG restarted into Neo after running autoload in this boot.
    now = int(time.time())
    for text, boot, expected in [(f'5000\t{now}\t0.8.0\n', 5002, 1), (f'5000\t{now}\t0.8.0\n', 5100, 0),
                                 (f'5000\t{now - 600}\t0.8.0\n', 5000, 0), ('junk', 5000, 0), (f'5000\t{now}\t\n', 0, 0)]:
        marker.write_text(text)
        check(run(boot, 'ng-marker', 'ng-marker') == f'ran:{expected} ran:0' and not marker.exists(), text)
    print(f'Boot guard: {checks} checks passed (late installs, crash behind a handoff, same-boot restarts, clock changes, '
          'orderly exit, several on trial, manual changes, damaged and older files, PM NG restart)')
