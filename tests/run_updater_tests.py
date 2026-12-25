#!/usr/bin/env python3
"""Automatic updates against a local GitHub-API/catalog/asset fixture.

Compiles the actual updater, upstream resolver, boot guard, release channel,
repository, sources and slot storage. Only the network-presence probe is
replaced. Covers upstream-first updates, catalog fallback, ETag caching, rate
limits, checksum/ELF rejection, policies, approval, rollback, the boot budget,
offline boots, dead DNS with retries after autoload, crash rollback, fork-safe
self-update channels, repository pins, source switches, firmware limits,
publish-time ordering and ZIP assets."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import sys
import http.server
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import tempfile
import threading
import time
import zipfile

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--thread-sanitize', action='store_true')
args = parser.parse_args()
os.environ.setdefault('TSAN_OPTIONS', 'halt_on_error=1')
os.environ.setdefault('ASAN_OPTIONS', 'detect_leaks=1:halt_on_error=1')
os.environ.setdefault('UBSAN_OPTIONS', 'halt_on_error=1:print_stacktrace=1')
CHANNEL = 'tester/pldmgr-fork'
checks = 0


def check(condition, message=''):
    global checks
    checks += 1
    assert condition, message


def elf(body, *markers):
    header = bytearray(64)
    header[0:4] = b'\x7fELF'
    header[4], header[5], header[18] = 2, 1, 62
    return bytes(header) + body + b''.join(m + b'\0' for m in markers)


def archive(**members):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w') as z:
        for name, content in members.items():
            z.writestr(name.replace('__', '.'), content)
    return out.getvalue()


def sha(data):
    return hashlib.sha256(data).hexdigest()


class Fixture(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(('127.0.0.1', 0), Handler)
        self.routes, self.requests, self.lock = {}, [], threading.Lock()

    def route(self, path, body=b'', status=200, headers=None, etag=None, delay=0):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        self.routes[path] = dict(body=body, status=status, headers=headers or {}, etag=etag, delay=delay)

    def count(self, prefix):
        with self.lock:
            return sum(1 for path, _ in self.requests if path.startswith(prefix))

    def last(self, prefix):
        with self.lock:
            return [headers for path, headers in self.requests if path.startswith(prefix)][-1]


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        server = self.server
        with server.lock:
            server.requests.append((self.path, dict(self.headers)))
        route = server.routes.get(self.path)
        if not route:
            self.send_response(404); self.send_header('Content-Length', '0'); self.end_headers(); return
        if route['delay']:
            time.sleep(route['delay'])
        if route['etag'] and self.headers.get('If-None-Match') == route['etag']:
            self.send_response(304); self.send_header('ETag', route['etag']); self.end_headers(); return
        self.send_response(route['status'])
        for key, value in route['headers'].items():
            self.send_header(key, value)
        if route['etag']:
            self.send_header('ETag', route['etag'])
        self.send_header('Content-Length', str(len(route['body'])))
        self.end_headers()
        self.wfile.write(route['body'])


server = Fixture()
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE = f'http://127.0.0.1:{server.server_address[1]}'
CATALOG_URL = BASE + '/catalog.json'

with tempfile.TemporaryDirectory(prefix='pldmgr-updater-') as temp:
    # Resolved: self-update ELFs are opened without following symlinks, and
    # macOS temp directories live under the /var -> /private/var symlink.
    build = Path(temp).resolve()
    data = build / 'data'
    payloads = data / 'payloads'
    payloads.mkdir(parents=True)
    header = (ROOT / 'include/pldmgr.h').read_text().replace('/data/pldmgr', str(data))
    header = re.sub(r'(#define REPOSITORY_SOURCE_URL\s*\\\s*)"[^"]+"', lambda m: m.group(1) + '"' + CATALOG_URL + '"', header)
    (build / 'pldmgr.h').write_text(header)
    (build / 'assets_cacert_pem.h').write_text('static const unsigned char assets_cacert_pem[]={0};\nstatic const unsigned int assets_cacert_pem_len=0;\n')
    running = re.search(r'#define MENU_VERSION "([^"]+)"', header)[1]
    flags = shlex.split(os.environ.get('HOST_CC', 'clang')) + [
        '-std=c11', '-D_DEFAULT_SOURCE', '-g', '-O1', '-Wall', '-Wextra', '-pthread',
        '-ffunction-sections', '-fdata-sections', '-fno-omit-frame-pointer',
        '-fsanitize=thread' if args.thread_sanitize else '-fsanitize=address,undefined',
        '-I' + str(build), '-Iinclude', f'-DPLDMGR_GITHUB_API="{BASE}/gh"', f'-DPLDMGR_UPDATE_REPO="{CHANNEL}"',
        '-DPLDMGR_NETWORK_WAIT_MS=300', '-DPLDMGR_PATIENT_PROBE_MS=1500', '-DPLDMGR_RETRY_UNIT_MS=5', '-DBOOT_GUARD_PROBATION_SECONDS=1']
    def compile_source(name):
        extra = ['-Dpldmgr_get_local_ip=updater_test_ip', '-Dgetaddrinfo=updater_test_getaddrinfo'] if name == 'updater' else []
        obj = build / (name + '.o')
        subprocess.run(flags + extra + ['-c', f'src/{name}.c', '-o', str(obj)], cwd=ROOT, check=True)
        return str(obj)
    with ThreadPoolExecutor(3) as pool:
        objects = list(pool.map(compile_source, ['updater', 'unzip', 'upstream', 'boot_guard', 'channel', 'repository', 'sources', 'slot',
                 'utils', 'json_helpers', 'sha256', 'config', 'firmware']))
    binary = build / 'updater_tests'
    subprocess.run(flags + objects + ['tests/updater_driver.c', '-Wl,-dead_strip' if sys.platform == 'darwin' else '-Wl,--gc-sections', '-lcurl', '-o', str(binary)], cwd=ROOT, check=True)

    check(b'PLDMGR_CHANNEL:' + CHANNEL.encode() + b'\0' in binary.read_bytes(), 'channel marker survives --gc-sections')

    def run(*args, env=None, expect=0):
        result = subprocess.run([str(binary), *map(str, args)], env={**os.environ, 'UPDATER_FW': '1360', **(env or {})},
                                capture_output=True, text=True, timeout=120)
        assert result.returncode == expect, result.stdout + result.stderr
        return result

    def status(*args, **kw):
        result = run(*args, **kw)
        out = result.stdout
        start = out.index('{')
        end = out.rindex('}') + 1
        return json.loads(out[start:end]), out[end:] + result.stderr

    def items(doc):
        return {item['slot']: item for item in doc['items']}

    def slot_hash(url):
        return sha(url.strip().rstrip('/').encode())[:8]

    def install(kind, leaf, filename, content, **meta):
        slot = payloads / kind / leaf
        slot.mkdir(parents=True)
        (slot / filename).write_bytes(content)
        (slot / 'meta.json').write_text(json.dumps({'schema': 2, 'kind': kind, 'filename': filename, **meta}))
        return f'{kind}/{leaf}'

    def meta(key):
        return json.loads((payloads / key / 'meta.json').read_text())

    def payload_bytes(key):
        m = meta(key)
        return (payloads / key / m['filename']).read_bytes()

    # ── Pure resolver behaviour ───────────────────────────────
    for text, expected in [
        ('EchoStretch/kstuff-lite', '0 1 EchoStretch kstuff-lite -'),
        ('github.com/ps5-payload-dev/elfldr', '0 1 ps5-payload-dev elfldr -'),
        ('https://github.com/drakmor/ShadowMountPlus/releases/download/1.7/x.zip', '0 1 drakmor ShadowMountPlus -'),
        ('https://github.com/owner/repo.git', '0 1 owner repo -'),
        ('https://git.etawen.dev/earthonion/garlic-savemgr/releases', '0 2 earthonion garlic-savemgr https://git.etawen.dev'),
        ('http://github.com/owner/repo', '-1 0 - - -'), ('owner', '-1 0 - - -'), ('a/b/c', '-1 0 - - -'),
        ('https://user@evil/owner/repo', '-1 0 - - -'), ('../x/repo', '-1 0 - - -')]:
        check(run('parse', text).stdout.strip() == expected, (text, run('parse', text).stdout))
    for asset, version, expected in [
        ('https://github.com/x/y/releases/download/v7.0.31/ps5upload-7.0.31.elf', 'v7.0.31', '0 ps5upload-*.elf'),
        ('https://github.com/x/y/releases/download/v1.11/kstuff.elf', 'v1.11', '0 kstuff.elf'),
        ('https://github.com/x/y/releases/download/2.5B/etaHEN-2.5B.bin', '2.5B', '0 etaHEN-*.bin'),
        ('https://github.com/x/y/releases/download/1.3.2/ps5debug-NG_v1.3.2.elf', '1.3.2', '0 ps5debug-NG_v*.elf'),
        ('https://github.com/x/y/releases/download/v1.6.0/zftpd-ps5-zhttp-v1.6.0.elf', 'v1.6.0', '0 zftpd-ps5-zhttp-*.elf'),
        ('https://github.com/x/y/releases/download/1.7/SMP_1.7.zip', '1.7', '-1 -'),
        ('README.md', 'v1', '-1 -')]:
        check(run('derive', asset, version).stdout.strip() == expected, (asset, run('derive', asset, version).stdout))
    for pattern, name, expected in [('ps5upload-*.elf', 'PS5Upload-7.1.elf', '1'), ('kstuff.elf', 'kstuff.elf.sig', '0'),
                                    ('*', 'anything.bin', '1'), ('a*b*c', 'axxbyyc', '1'), ('a*b', 'ac', '0')]:
        check(run('glob', pattern, name).stdout.strip() == expected, (pattern, name))
    for version, expected in [('v1.11', '1'), ('0.20', '0'), ('2.5B', '2'), ('38108724867', '-1'), ('beta', '-1')]:
        check(run('major', version).stdout.strip() == expected, version)
    digest = 'sha256:' + 'AB' * 32
    releases = [
        {'tag_name': 'v3.0', 'draft': True, 'prerelease': False, 'assets': [{'name': 'tool-3.0.elf', 'browser_download_url': BASE + '/d', 'digest': digest}]},
        {'tag_name': 'v2.1-beta', 'draft': False, 'prerelease': True, 'assets': [{'name': 'tool-2.1-beta.elf', 'browser_download_url': BASE + '/d', 'digest': digest}]},
        {'tag_name': 'v1.10', 'draft': False, 'prerelease': False, 'published_at': '2026-10-01T00:00:00Z',
         'assets': [{'name': 'tool-1.10.elf', 'browser_download_url': BASE + '/a', 'digest': digest, 'size': 9},
                    {'name': 'tool-1.10-debug.elf', 'browser_download_url': BASE + '/b', 'digest': None}]},
        {'tag_name': 'v1.9', 'draft': False, 'prerelease': False, 'assets': [{'name': 'tool-1.9.elf', 'browser_download_url': BASE + '/c'}]},
        {'tag_name': 'v1.12', 'draft': False, 'prerelease': False, 'assets': [{'name': 'tool-1.12.zip', 'browser_download_url': BASE + '/z'}]},
    ]
    sample = build / 'releases.json'
    sample.write_text(json.dumps(releases))
    check(run('select', sample, 'tool-*.elf').stdout.split() == ['0', 'v1.10', 'tool-1.10.elf', 'ab' * 32], run('select', sample, 'tool-*.elf').stdout)
    check(run('select', sample, 'tool-*.elf', '', 'pre').stdout.split()[1] == 'v2.1-beta')
    check(run('select', sample, 'tool-*.elf', 'debug').stdout.split()[:3] == ['0', 'v1.10', 'tool-1.10-debug.elf'])
    check(run('select', sample, 'other-*.elf').stdout.split()[0] == '1')
    releases.insert(0, {'tag_name': 'v1.11-beta2', 'draft': False, 'prerelease': False,
                        'assets': [{'name': 'tool-1.11-beta2.elf', 'browser_download_url': BASE + '/e', 'digest': digest}]})
    sample.write_text(json.dumps(releases))
    check(run('select', sample, 'tool-*.elf').stdout.split()[1] == 'v1.10', 'unflagged beta tag is a prerelease')
    check(run('select', sample, 'tool-*.elf', '', 'pre').stdout.split()[1] == 'v2.1-beta')
    for version, expected in [('1.7-beta5fix1', True), ('2.5B', False), ('v1.0-rc1', True), ('1.16-ng-stable', False),
                              ('v0.9.0', False), ('nightly-20261001', True), ('38108724867', False)]:
        result = run('prerelease', version).stdout.strip()
        check(result == ('1' if expected else '0'), (version, result))
    sample.write_text('{"message":"Not Found"}')
    check(run('select', sample, '*').stdout.split()[0] == '-1')

    for first, second, expected in [
        ('2026-12-23T18:04:11Z', '2026-12-23T18:04:10Z', '1'), ('2026-12-23T18:04:11Z', '2026-12-23T19:04:11+01:00', '0'),
        ('2026-12-23T23:30:00-02:00', '2026-12-24T01:00:00Z', '1'), ('2026-12-23T18:04:11.5Z', '2026-12-23T18:04:11Z', '0'),
        ('', '2026-12-23T18:04:11Z', '-1'), ('', '', '0'), ('yesterday', '1999-01-01T00:00:00Z', '-1')]:
        check(run('time', first, second).stdout.strip() == expected, (first, second))

    # ── Inspecting a repository before installing from it ─────
    inspect_api = '/gh/repos/Some-One/kstuff-fork/releases?per_page=20'
    asset = lambda name, **extra: {'name': name, 'browser_download_url': BASE + '/x/' + name, **extra}
    server.route(inspect_api, [
        {'tag_name': 'v9.9', 'draft': True, 'prerelease': False, 'published_at': None, 'assets': [asset('kstuff.elf')]},
        {'tag_name': 'v0.3', 'draft': False, 'prerelease': False, 'published_at': '2026-12-25T01:00:00Z', 'assets': [asset('source.tar.gz')]},
        {'tag_name': 'v0.2-rc1', 'draft': False, 'prerelease': True, 'published_at': '2026-12-24T23:00:00Z', 'assets': [asset('kstuff.elf')]},
        {'tag_name': 'v0.1.2', 'draft': False, 'prerelease': False, 'published_at': '2026-12-24T12:30:00Z', 'name': 'ElKerninoStuff',
         'body': 'Hello\r\nSupports PS5 firmware 14.00-14.23\r\n',
         'assets': [asset('kstuff.elf', size=2071064, digest='sha256:' + 'AB' * 32), asset('kstuff.zip', digest=None),
                    asset('notes.txt'), {'name': 'broken.elf'}, asset('raw.bin', size=5)]},
        {'tag_name': 'v0.9', 'draft': False, 'prerelease': False, 'published_at': '2026-11-01T00:00:00Z', 'assets': [asset('kstuff.elf')]}])
    out = run('inspect', 'https://github.com/Some-One/kstuff-fork').stdout.strip().split('|')
    check(out == ['0', '', 'v0.1.2', '2026-12-24T12:30:00Z', '0', '1400-1423', 'kstuff.elf,2071064,' + 'ab' * 32,
                  'kstuff.zip,0,-', 'raw.bin,5,-'], out)
    out = run('inspect', 'Some-One/kstuff-fork', 'pre').stdout.strip().split('|')
    check(out[:6] == ['0', '', 'v0.2-rc1', '2026-12-24T23:00:00Z', '1', '0-0'], out)
    check(server.count(inspect_api) == 1, 'inspecting twice within a minute asks GitHub once')
    for repo, body, status_code, expected in [
        ('only/pre', [{'tag_name': 'v1-beta', 'assets': [asset('a.elf')]}], 200, 'only has prereleases'),
        ('no/files', [{'tag_name': 'v1', 'assets': [asset('a.txt')]}], 200, 'has no release with'),
        ('bad/json', b'[{"tag_name": "v1", ', 200, 'malformed release data'), ('bad/shape', {'message': 'x'}, 200, 'malformed release data'),
        ('no/repo', {'message': 'Not Found'}, 404, 'no/repo was not found'), ('ill/server', b'oops', 500, 'HTTP 500')]:
        server.route(f'/gh/repos/{repo}/releases?per_page=20', body, status=status_code)
        out = run('inspect', repo).stdout.strip().split('|')
        check(out[0] != '0' and expected in out[1] and not out[2] and len(out) == 6, (repo, out))
    out = run('inspect', 'nonsense').stdout.strip().split('|')
    check(out[0] == '-1' and 'owner/repo' in out[1], out)
    for cached in (data / 'upstream').glob('*'):
        cached.unlink()

    # ── Fixture world ─────────────────────────────────────────
    K = {v: elf(f'kstuff {v}'.encode()) for v in ['v1.11', 'v1.12', 'v1.13', 'v1.14', 'v2.0', 'v2.1']}
    SMP16, SMP17 = elf(b'smp 1.6'), elf(b'smp 1.7')
    LOCAL = elf(b'local upload')
    api = '/gh/repos/EchoStretch/kstuff-lite/releases?per_page=20'

    catalog_extra = []

    def catalog(kstuff_version):
        server.route('/catalog.json', {'name': 'Fixture', 'payloads': [
            {'name': 'kstuff-lite', 'filename': f'kstuff-lite_{kstuff_version}.elf', 'url': f'{BASE}/mirror/kstuff-{kstuff_version}.elf',
             'version': kstuff_version, 'checksum': sha(K[kstuff_version]), 'description': 'Kernel stuff. Supports Firmware 1.00-13.60', 'last_update': '2026-09-20',
             'source': 'https://github.com/EchoStretch/kstuff-lite/releases',
             'source_direct': 'https://github.com/EchoStretch/kstuff-lite/releases/download/v1.11/kstuff.elf'},
            {'name': 'ShadowMountPlus', 'filename': 'ShadowMountPlus_1.7.elf', 'url': f'{BASE}/mirror/smp-1.7.elf',
             'version': '1.7', 'checksum': sha(SMP17), 'extract_file': 'shadowmountplus.elf',
             'source': 'https://github.com/drakmor/ShadowMountPlus/releases',
             'source_direct': 'https://github.com/drakmor/ShadowMountPlus/releases/download/1.7/SMP_1.7.zip'}, *catalog_extra]})
        server.route(f'/mirror/kstuff-{kstuff_version}.elf', K[kstuff_version])
        (data / ('repo_cache_' + slot_hash(CATALOG_URL) + '.json.ts')).unlink(missing_ok=True)

    def upstream(*versions, etag=None, bad_digest=(), html=(), delay=0):
        body = []
        for version in versions:
            content = b'<html>not a payload</html>' if version in html else K[version]
            name = 'kstuff.elf'
            url = f'{BASE}/dl/{version}/{name}'
            server.route(f'/dl/{version}/{name}', content, delay=delay)
            body.append({'tag_name': version, 'draft': False, 'prerelease': False, 'published_at': '2026-10-15T10:00:00Z',
                         'assets': [{'name': name, 'browser_download_url': url, 'size': len(content),
                                     'digest': 'sha256:' + (sha(b'tampered') if version in bad_digest else sha(content))}]})
        body.append({'tag_name': 'v9.0-beta', 'draft': False, 'prerelease': True,
                     'assets': [{'name': 'kstuff.elf', 'browser_download_url': f'{BASE}/never', 'digest': 'sha256:' + sha(b'x')}]})
        server.route(api, body, etag=etag)

    h = slot_hash(CATALOG_URL)
    kstuff = install('repo', f'kstuff-lite@{h}', 'kstuff-lite_v1.11.elf', K['v1.11'], id='kstuff-lite', source_url=CATALOG_URL,
                     name='kstuff-lite', version='v1.11', checksum=sha(K['v1.11']),
                     source='https://github.com/EchoStretch/kstuff-lite/releases')
    smp = install('repo', f'shadowmountplus@{h}', 'ShadowMountPlus_1.6.elf', SMP16, id='shadowmountplus', source_url=CATALOG_URL,
                  name='ShadowMountPlus', version='1.6', checksum=sha(SMP16))
    local = install('local', 'manual', 'manual.elf', LOCAL, origin='web_upload')
    (data / 'autoload.txt').write_text(f'{kstuff}\n!500\nShadowMountPlus_1.6.elf\n{local}\n')
    (data / 'favorites.txt').write_text('ShadowMountPlus_1.6.elf\n')
    # Kernel payloads default to notify; this one's user chose otherwise.
    check(run('settings', json.dumps({'payloads': {kstuff: {'policy': 'safe'}}})).stdout.strip() == '0')
    catalog('v1.11')
    server.route('/mirror/smp-1.7.elf', SMP17)
    upstream('v1.12', 'v1.11', etag='"r1"')

    # Boot pass: upstream release newer than the mirror wins, archive-only
    # upstream falls back to the catalog, entries become ready in order.
    # The bare entry is waited for after its update renamed the file (items
    # run in sequence order, so local/manual finishes after ShadowMountPlus).
    doc, waits = status('pass', kstuff, local, 'ShadowMountPlus_1.6.elf', '!500')
    state = items(doc)
    check(state[kstuff]['state'] == 'updated' and meta(kstuff)['version'] == 'v1.12', state[kstuff])
    check(payload_bytes(kstuff) == K['v1.12'] and meta(kstuff)['checksum'] == sha(K['v1.12']))
    check(meta(kstuff)['filename'] == 'kstuff-lite_v1.12.elf' and 'upstream release' in state[kstuff]['message'])
    check(state[kstuff]['upstream'] == 'EchoStretch/kstuff-lite' and state[kstuff]['pattern'] == 'kstuff.elf')
    check(state[kstuff]['has_previous'] and state[kstuff]['previous'] == 'v1.11')
    previous = payloads / kstuff / '.previous'
    check((previous / 'kstuff-lite_v1.11.elf').read_bytes() == K['v1.11'])
    check(state[smp]['state'] == 'updated' and meta(smp)['version'] == '1.7' and payload_bytes(smp) == SMP17, state[smp])
    check('catalog' in state[smp]['message'])
    autoload = (data / 'autoload.txt').read_text().split()
    check(autoload == [kstuff, '!500', smp, local], autoload)
    check((data / 'favorites.txt').read_text().split() == [smp])
    check(state[local]['state'] == 'untracked' and state[local]['autoload'], state[local])
    check(f'WAIT {kstuff} -> {kstuff} rc=0' in waits and f'WAIT ShadowMountPlus_1.6.elf -> {smp} rc=0' in waits, waits)
    check('WAIT !500 ->  rc=0' in waits)
    check(server.count('/never') == 0 and server.count(api) == 1)
    check(not list(payloads.glob('.download-*')))

    # Second boot within the recheck window: no API request at all.
    doc, _ = status('pass', kstuff)
    check(items(doc)[kstuff]['state'] == 'current' and server.count(api) == 1)
    # Manual check: conditional request answered by 304, which GitHub does not
    # count against the rate limit.
    doc, _ = status('manual')
    check(server.count(api) == 2 and server.last(api).get('If-None-Match') == '"r1"')
    check(server.last(api).get('Accept') == 'application/vnd.github+json')
    check(items(doc)[kstuff]['state'] == 'current')

    # Rate limit: upstream pauses, the catalog still delivers its newer version.
    server.route(api, {'message': 'API rate limit exceeded'}, status=403,
                 headers={'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': str(int(time.time()) + 3600)})
    catalog('v1.13')
    doc, _ = status('manual')
    state = items(doc)[kstuff]
    check(meta(kstuff)['version'] == 'v1.13' and payload_bytes(kstuff) == K['v1.13'] and state['state'] == 'updated', state)
    requests = server.count(api)
    doc, _ = status('manual')
    check(server.count(api) == requests, 'rate-limited API must not be retried before reset')
    (data / 'upstream' / 'upstream_ratelimit').unlink()

    # Tampered upstream asset: discarded; the catalog's verified copy is used.
    catalog('v1.14')
    upstream('v1.14', bad_digest=('v1.14',), etag='"r2"')
    doc, _ = status('manual')
    state = items(doc)[kstuff]
    check(meta(kstuff)['version'] == 'v1.14' and payload_bytes(kstuff) == K['v1.14'], state)
    check(state['state'] == 'updated' and 'catalog' in state['message'], state)
    check(not list(payloads.glob('.download-*')))

    # A non-payload (HTML) asset with a matching digest is still rejected.
    K['v1.15'] = b'<html>not a payload</html>'
    upstream('v1.15', html=('v1.15',), etag='"r3"')
    doc, _ = status('manual')
    state = items(doc)[kstuff]
    check(state['state'] == 'failed' and 'not a PS5 payload' in state['message'], state)
    check(meta(kstuff)['version'] == 'v1.14' and payload_bytes(kstuff) == K['v1.14'])

    # Major update under the default "safe" policy waits for approval.
    upstream('v2.0', etag='"r4"')
    doc, _ = status('manual')
    state = items(doc)[kstuff]
    check(state['state'] == 'approval' and state['latest'] == 'v2.0' and meta(kstuff)['version'] == 'v1.14', state)
    out = run('apply', kstuff).stdout
    check('RESULT 0' in out and meta(kstuff)['version'] == 'v2.0' and payload_bytes(kstuff) == K['v2.0'], out)

    # Rollback restores the retained version and skips the replaced one.
    out = run('rollback', kstuff).stdout
    check('RESULT 0' in out and meta(kstuff)['version'] == 'v1.14' and payload_bytes(kstuff) == K['v1.14'], out)
    check((payloads / kstuff / '.previous' / 'kstuff-lite_v2.0.elf').exists())
    doc, _ = status('manual')
    state = items(doc)[kstuff]
    check(state['skip'] == 'v2.0' and state['state'] == 'current' and meta(kstuff)['version'] == 'v1.14', state)

    # Policies and validation.
    check(run('settings', json.dumps({'payloads': {kstuff: {'policy': 'notify', 'skip': ''}}})).stdout.strip() == '0')
    doc, _ = status('manual')
    check(items(doc)[kstuff]['state'] == 'available' and meta(kstuff)['version'] == 'v1.14')
    check(run('settings', json.dumps({'payloads': {kstuff: {'policy': 'off'}}})).stdout.strip() == '0')
    doc, _ = status('manual')
    check(items(doc)[kstuff]['state'] == 'disabled')
    for bad in [{'budget': 999}, {'enabled': 'yes'}, {'payloads': {kstuff: {'policy': 'always'}}},
                {'payloads': {'../etc': {}}}, {'payloads': {kstuff: {'repo': 'not a repo'}}},
                {'payloads': {kstuff: {'asset': 'a/b'}}}]:
        check(run('settings', json.dumps(bad)).stdout.strip() == '-2', bad)
    saved = json.loads((data / 'updates.json').read_text())
    check(saved['payloads'][kstuff]['policy'] == 'off' and saved['budget'] == 20)

    # Boot budget: a slow download never holds the sequence beyond the budget;
    # the update still lands for the next boot.
    check(run('settings', json.dumps({'budget': 1, 'payloads': {kstuff: {'policy': 'auto'}}})).stdout.strip() == '0')
    upstream('v2.1', etag='"r5"', delay=3)
    for cached in (data / 'upstream').glob('upstream_*'):
        cached.unlink()
    doc, waits = status('pass', kstuff)
    wait = re.search(rf'WAIT {re.escape(kstuff)} -> \S+ rc=(\d) ms=(\d+)', waits)
    check(wait and wait.group(1) == '1' and int(wait.group(2)) < 2500, waits)
    check(meta(kstuff)['version'] == 'v2.1' and items(doc)[kstuff]['state'] == 'updated', 'update lands after the budget')

    # Offline boot: no waiting, installed payloads stay.
    before = meta(kstuff)['version']
    doc, waits = status('pass', kstuff, env={'UPDATER_OFFLINE': '1'})
    wait = re.search(r'rc=(\d) ms=(\d+)', waits)
    check(wait.group(1) == '0' and int(wait.group(2)) < 1500, waits)
    check(items(doc)[kstuff]['state'] == 'offline' and doc['network'] == 'offline' and meta(kstuff)['version'] == before)

    # Disabled: nothing is checked or waited for.
    check(run('settings', json.dumps({'enabled': False})).stdout.strip() == '0')
    requests = server.count('/')
    doc, waits = status('pass', kstuff)
    check(items(doc)[kstuff]['state'] == 'disabled' and 'rc=0' in waits)
    check(run('settings', json.dumps({'enabled': True, 'budget': 20})).stdout.strip() == '0')

    # ── Kernel payload defaults and firmware limits ───────────
    settings = lambda key, **values: check(run('settings', json.dumps({'payloads': {key: values}})).stdout.strip() == '0', values)
    saved_prefs = lambda key: json.loads((data / 'updates.json').read_text())['payloads'].get(key, {})
    NG = {v: elf(f'official kstuff-ng {v}'.encode()) for v in ['v1.04', 'v1.05']}
    ng_entry = {'name': 'kstuff-ng', 'filename': 'kstuff-ng_v1.05.elf', 'url': f'{BASE}/mirror/kstuff-ng.elf', 'version': 'v1.05',
                'checksum': sha(NG['v1.05']), 'last_update': '2026-12-01', 'author': 'EchoStretch',
                'description': 'Kernel stuff. Supports Firmware 1.00-13.60',
                'source': 'https://github.com/EchoStretch/kstuff-ng/releases',
                'source_direct': 'https://github.com/EchoStretch/kstuff-ng/releases/download/v1.05/kstuff.elf'}
    catalog_extra.append(ng_entry)
    server.route('/mirror/kstuff-ng.elf', NG['v1.05'])
    catalog('v1.14')
    ng = install('repo', f'kstuff-ng@{h}', 'kstuff-ng_v1.04.elf', NG['v1.04'], id='kstuff-ng', source_url=CATALOG_URL, name='kstuff-ng',
                 version='v1.04', checksum=sha(NG['v1.04']), url=ng_entry['url'], source=ng_entry['source'], description=ng_entry['description'],
                 source_direct='https://github.com/EchoStretch/kstuff-ng/releases/download/v1.04/kstuff.elf')
    fw1423 = {'UPDATER_FW': '1423'}

    # No saved choice: kernel payloads only announce, others stay "safe".
    doc, _ = status('manual')
    state = items(doc)[ng]
    check(doc['firmware'] == '13.60')
    check(state['state'] == 'available' and state['latest'] == 'v1.05' and state['fw'] == 'ok' and meta(ng)['version'] == 'v1.04', state)
    check((state['sensitive'], state['policy'], state['policy_default'], state['policy_explicit'], state['pinned'],
           state['fw_min'], state['fw_max']) == (True, 'notify', 'notify', False, False, 100, 1360), state)
    state = items(doc)[smp]
    check((state['sensitive'], state['policy'], state['policy_default'], state['policy_explicit'], state['fw']) ==
          (False, 'safe', 'safe', False, 'unknown'), state)
    settings(ng, skip='')
    check('policy' not in saved_prefs(ng) and saved_prefs(kstuff)['policy'] == 'auto', 'only a chosen policy is written')

    # Incompatible under every policy, also "auto"; unknown firmware holds back.
    settings(ng, policy='auto')
    doc, _ = status('manual', env=fw1423)
    state = items(doc)[ng]
    check(doc['firmware'] == '14.23' and state['state'] == 'incompatible' and state['fw'] == 'incompatible' and state['policy_explicit'], state)
    check('1.00-13.60' in state['message'] and '14.23' in state['message'] and meta(ng)['version'] == 'v1.04', state)
    doc, _ = status('manual', env={'UPDATER_FW': '0'})
    state = items(doc)[ng]
    check(doc['firmware'] == '' and state['state'] == 'approval' and state['fw'] == 'unknown' and meta(ng)['version'] == 'v1.04', state)
    out = run('apply', ng, env=fw1423).stdout
    check('RESULT -1' in out and '"incompatible":true' in out and meta(ng)['version'] == 'v1.04', out)

    # ── Pinned repository ─────────────────────────────────────
    FORK = 'Fenix46/kstuff-ng-14.23'
    fork_api = f'/gh/repos/{FORK}/releases?per_page=20'
    F = {v: elf(f'fork kstuff {v}'.encode()) for v in ['v0.1.1', 'v0.1.2', 'v0.1.3']}
    for version, content in F.items():
        server.route(f'/dl/fork/{version}/kstuff.elf', content)

    def release(tag, when, content, url, body=None, name='kstuff.elf', prerelease=False):
        return {'tag_name': tag, 'name': tag, 'body': body, 'draft': False, 'prerelease': prerelease, 'published_at': when,
                'assets': [{'name': name, 'browser_download_url': url, 'size': len(content), 'digest': 'sha256:' + sha(content)}]}

    def fork(*versions, body=None):
        server.route(fork_api, [release(v, f'2026-12-2{v[-1]}T10:00:00Z', F[v], f'{BASE}/dl/fork/{v}/kstuff.elf', body) for v in versions])

    # The catalog's newer, compatible v1.05 is neither candidate nor fallback:
    # not while the pinned repository fails in any way, and not under "auto".
    settings(ng, repo=FORK)
    limited = {'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': str(int(time.time()) + 3600)}
    for body, code, headers, expected in [
        (b'oops', 500, {}, 'HTTP 500'), ({'message': 'Not Found'}, 404, {}, 'was not found'),
        (b'[{"tag_name":"v0.1.2","assets":[', 200, {}, 'malformed'), ([None], 200, {}, 'malformed'),
        ([{'tag_name': 'v1', 'assets': [{'name': 'readme.txt', 'browser_download_url': BASE + '/x'}]}], 200, {}, 'No matching'),
        ([release('v1-rc1', '2026-12-20T10:00:00Z', b'x', BASE + '/x')], 200, {}, 'Only prereleases'),
        ({'message': 'API rate limit exceeded'}, 403, limited, 'rate limit')]:
        server.route(fork_api, body, status=code, headers=headers)
        for cached in (data / 'upstream').glob('upstream_*'):
            cached.unlink()
        doc, _ = status('manual')
        state = items(doc)[ng]
        check(state['state'] == 'current' and expected in state['message'] and not state['latest'], state)
        check(meta(ng)['version'] == 'v1.04' and payload_bytes(ng) == NG['v1.04'], state)
    (data / 'upstream' / 'upstream_ratelimit').unlink()

    # The fork's lower version is offered as a switch, never installed alone.
    fork('v0.1.1', 'v0.1.2')
    doc, _ = status('manual', env=fw1423)
    state = items(doc)[ng]
    check((state['state'], state['latest'], state['source'], state['pinned'], state['fw'], state['upstream']) ==
          ('switch', 'v0.1.2', 'upstream', True, 'unknown', FORK), state)
    check(meta(ng)['version'] == 'v1.04' and FORK in state['message'], state)
    out = run('apply', ng, env=fw1423).stdout
    check('RESULT 0' in out and meta(ng)['version'] == 'v0.1.2' and payload_bytes(ng) == F['v0.1.2'], out)
    check(meta(ng)['source'] == f'https://github.com/{FORK}/releases' and not meta(ng)['description'], meta(ng))
    check((payloads / ng / '.previous' / 'kstuff-ng_v1.04.elf').read_bytes() == NG['v1.04'])
    for env in (fw1423, {'UPDATER_FW': '1360'}, {'UPDATER_FW': '0'}):
        doc, _ = status('manual', env=env)
        state = items(doc)[ng]
        check(state['state'] == 'current' and not state['latest'] and meta(ng)['version'] == 'v0.1.2', state)

    # Gate for the other install paths, with v0.1.2 installed from the pin.
    official = 'https://github.com/EchoStretch/kstuff-ng/releases'
    own = f'https://github.com/{FORK}/releases'
    gate = lambda key, version, source, low=0, high=0, text='', env=fw1423: run(
        'gate', key, version, source, low, high, text, env=env).stdout.strip().split('|')
    out = gate(ng, 'v1.05', official, 100, 1360)
    check(out[:2] == ['pinned', 'pinned'] and FORK in out[2], out)
    # The Payload API installs from the catalog, so it never updates a pinned slot.
    check(gate(ng, 'v0.1.3', own)[:2] == ['allow', 'pinned'], 'a click on the pinned source accepts unknown firmware')
    check(gate(ng, 'v0.1.3', own, 100, 1360)[:2] == ['incompatible', 'pinned'])
    check(gate(ng, 'v0.1.3', own, 0, 0, 'Supports Firmware 1.00-13.60')[:2] == ['incompatible', 'pinned'])
    check(gate(ng, 'v0.1.3', own, 1400, 1442, 'Supports Firmware 1.00-13.60')[:2] == ['allow', 'pinned'], 'numbers beat the description')
    settings(ng, policy='')
    settings(smp, skip='1.8')
    check(gate(smp, '1.8', official)[:2] == ['allow', 'off'])
    settings(smp, skip='', policy='off')
    check(gate(smp, '1.8', official)[:2] == ['allow', 'off'])
    settings(smp, policy='notify')
    out = gate(smp, '1.8', official)
    check(out[:2] == ['allow', 'held'] and 'approval' in out[2], out)
    settings(smp, policy='')
    check('policy' not in saved_prefs(ng) and saved_prefs(ng)['repo'] == FORK)
    check(gate(smp, '1.8', official)[:2] == ['allow', 'allow'] and gate(smp, '2.0', official)[:2] == ['allow', 'held'])
    check(gate(smp, '1.8', official, 0, 1200)[:2] == ['incompatible', 'incompatible'])
    check(gate('-', 'v1.05', official, 100, 1360)[:2] == ['incompatible', 'incompatible'])
    check(gate('-', 'v1.05', official, 100, 1360, env={'UPDATER_FW': '0'})[:2] == ['allow', 'allow'])

    # Newer fork release: default notify, "safe" wants a stated firmware,
    # release notes can rule it out, explicit "auto" on the pin installs.
    fork('v0.1.1', 'v0.1.2', 'v0.1.3')
    doc, _ = status('manual', env=fw1423)
    check(items(doc)[ng]['state'] == 'available' and items(doc)[ng]['latest'] == 'v0.1.3', items(doc)[ng])
    settings(ng, policy='safe')
    doc, _ = status('manual', env=fw1423)
    check(items(doc)[ng]['state'] == 'approval' and '14.23' in items(doc)[ng]['message'], items(doc)[ng])
    settings(ng, policy='auto')
    fork('v0.1.1', 'v0.1.2', 'v0.1.3', body='Supports PS5 firmware 14.00-14.10')
    doc, _ = status('manual', env=fw1423)
    state = items(doc)[ng]
    check((state['state'], state['fw_min'], state['fw_max']) == ('incompatible', 1400, 1410) and meta(ng)['version'] == 'v0.1.2', state)
    fork('v0.1.1', 'v0.1.2', 'v0.1.3')
    doc, _ = status('manual', env=fw1423)
    check(items(doc)[ng]['state'] == 'updated' and payload_bytes(ng) == F['v0.1.3'], items(doc)[ng])
    # A forced install overrides the firmware warning only.
    out = run('rollback', ng).stdout
    settings(ng, skip='')
    fork('v0.1.1', 'v0.1.2', 'v0.1.3', body='Supports PS5 firmware 14.00-14.10')
    out = run('apply', ng, env=fw1423).stdout
    check('"incompatible":true' in out and meta(ng)['version'] == 'v0.1.2', out)
    out = run('apply', ng, 'force', env=fw1423).stdout
    check('RESULT 0' in out and meta(ng)['version'] == 'v0.1.3', out)

    # An offer made before the source changed can't be installed afterwards.
    out = run('settings-apply', ng, json.dumps({'payloads': {ng: {'repo': ''}}})).stdout
    check('RESULT -1' in out and meta(ng)['version'] == 'v0.1.3', out)
    settings(ng, repo=FORK)

    # Uploaded file that is one of the fork's releases: recognised, not a switch.
    upload = install('local', 'my-upload', 'my-upload.elf', F['v0.1.2'], origin='web_upload')
    settings(upload, repo=FORK)
    doc, _ = status('manual', env=fw1423)
    state = items(doc)[upload]
    check(state['sensitive'] and state['policy'] == 'notify', 'the followed repository marks a neutral file name as a kernel payload')
    check(state['installed'] == 'v0.1.2' and state['latest'] == 'v0.1.3' and state['state'] == 'incompatible', state)
    check(meta(upload)['version'] == 'v0.1.2' and meta(upload)['checksum'] == sha(F['v0.1.2']) and
          meta(upload)['origin_detail'] == f'{BASE}/dl/fork/v0.1.2/kstuff.elf', meta(upload))
    check(payload_bytes(upload) == F['v0.1.2'] and not (payloads / upload / '.previous').exists())
    # Any other bytes stay an explicit switch.
    (payloads / upload / 'my-upload.elf').write_bytes(LOCAL)
    (payloads / upload / 'meta.json').write_text(json.dumps({'schema': 2, 'kind': 'local', 'filename': 'my-upload.elf', 'origin': 'web_upload', 'version': 'v1.06-beta'}))
    fork('v0.1.1', 'v0.1.2')
    server.routes[fork_api]['body'] = json.dumps([
        release('v0.2-beta', '2026-12-25T10:00:00Z', F['v0.1.3'], f'{BASE}/dl/fork/v0.1.3/kstuff.elf', prerelease=True),
        *json.loads(server.routes[fork_api]['body'])]).encode()
    settings(upload, policy='auto')
    doc, _ = status('manual', env=fw1423)
    state = items(doc)[upload]
    check(state['state'] == 'switch' and payload_bytes(upload) == LOCAL, state)
    check(state['latest'] == 'v0.1.2', 'a beta from elsewhere does not opt in to the pinned repository\'s betas')

    # A file written by Neo 0.7.1 loads unchanged; its "safe" was the
    # default written for every payload, not a choice, so kernel payloads ask again.
    before = (data / 'updates.json').read_text()
    old = {'enabled': True, 'budget': 7, 'self_update': False, 'payloads': {
        ng: {'policy': 'safe', 'prerelease': False, 'unverified': False, 'repo': '', 'asset': '', 'skip': 'v9'}}}
    (data / 'updates.json').write_text(json.dumps(old))
    doc, _ = status('status')
    state = items(doc)[ng]
    check((doc['budget'], doc['self_update'], state['policy'], state['policy_explicit'], state['skip']) == (7, False, 'notify', False, 'v9'), state)
    check(run('settings', '{}').stdout.strip() == '0')
    saved = json.loads((data / 'updates.json').read_text())
    check(saved['version'] == 2 and saved['budget'] == 7 and saved['payloads'][ng]['skip'] == 'v9' and not saved['payloads'][ng].get('policy'), saved)
    # From then on a chosen "safe" is kept.
    settings(ng, policy='safe')
    doc, _ = status('status')
    check((items(doc)[ng]['policy'], items(doc)[ng]['policy_explicit']) == ('safe', True), items(doc)[ng])
    (data / 'updates.json').write_text(before)

    # ── Publish order and archives ────────────────────────────
    # ShadowMountPlus, all on one day: 1.7beta13a, the typo 1.17beta13b, 1.7beta14a.
    beta_api = '/gh/repos/drakmor/SMPBeta/releases?per_page=20'
    B = {v: elf(f'smp {v}'.encode()) for v in ['1.6', '1.7beta13a', '1.17beta13b', '1.7beta14a']}
    beta_releases = []
    for version, when in [('1.7beta13a', '2026-12-23T09:00:00Z'), ('1.17beta13b', '2026-12-23T12:00:00Z'), ('1.7beta14a', '2026-12-23T18:00:00Z')]:
        packed = archive(shadowmountplus__elf=B[version], helper__elf=elf(b'helper'), readme__txt=b'hi')
        server.route(f'/dl/beta/{version}.zip', packed)
        beta_releases.append(release(version, when, packed, f'{BASE}/dl/beta/{version}.zip', name=f'SMP_{version}.zip', prerelease=True))
    catalog_extra.append({'name': 'SMP Beta', 'id': 'smp-beta', 'filename': 'SMP_1.6.elf', 'url': f'{BASE}/mirror/smp-1.6.elf', 'version': '1.6',
                          'checksum': sha(B['1.6']), 'extract_file': 'ShadowMountPlus.elf', 'source': 'https://github.com/drakmor/SMPBeta/releases',
                          'source_direct': 'https://github.com/drakmor/SMPBeta/releases/download/1.6/SMP_1.6.zip'})
    catalog('v1.14')
    beta = install('repo', f'smp-beta@{h}', 'SMP_1.6.elf', B['1.6'], id='smp-beta', source_url=CATALOG_URL, name='SMP Beta', version='1.6',
                   checksum=sha(B['1.6']), source='https://github.com/drakmor/SMPBeta/releases')
    settings(beta, prerelease=True)
    for count, version in [(1, '1.7beta13a'), (2, '1.17beta13b'), (3, '1.7beta14a')]:
        server.route(beta_api, beta_releases[:count][::-1])
        doc, _ = status('manual')
        state = items(doc)[beta]
        check(state['state'] == 'updated' and meta(beta)['version'] == version and payload_bytes(beta) == B[version], (version, state))
        check(meta(beta)['filename'].endswith('.elf') and meta(beta)['checksum'] == sha(B[version]), meta(beta))
    doc, _ = status('manual')
    check(items(doc)[beta]['state'] == 'current' and meta(beta)['version'] == '1.7beta14a', 'the higher typo tag is not newer')

    # Pinned Gitea repository shipping an archive with one payload.
    tool = install('local', 'tool', 'tool.elf', LOCAL, origin='web_upload')
    tool_api = '/api/v1/repos/dev/tool/releases?limit=20'
    settings(tool, repo=f'{BASE}/dev/tool', policy='auto')
    T1, T2 = elf(b'tool 1'), elf(b'tool 2')
    good, bad, empty = archive(tool__elf=T1, notes__txt=b'x'), archive(tool__elf=T2), archive(notes__txt=b'x')
    link = lambda name: f'{BASE}/dev/tool/releases/download/{name}/tool.zip'
    for name, content in [('1.0', good), ('1.1', bad), ('1.2', empty)]:
        server.route(f'/dev/tool/releases/download/{name}/tool.zip', content)
    releases = [release('1.0', '2026-12-01T10:00:00+01:00', good, link('1.0'), name='tool.zip')]
    server.route(tool_api, releases)
    doc, _ = status('manual')
    check(items(doc)[tool]['state'] == 'switch' and not items(doc)[tool]['sensitive'], items(doc)[tool])
    out = run('apply', tool).stdout
    check('RESULT 0' in out and payload_bytes(tool) == T1 and meta(tool)['origin_detail'] == link('1.0'), out)
    releases.append(release('1.1', '2026-12-02T10:00:00+01:00', empty, link('1.1'), name='tool.zip'))
    server.route(tool_api, releases)
    doc, _ = status('manual')
    check(items(doc)[tool]['state'] == 'failed' and 'Checksum mismatch' in items(doc)[tool]['message'], items(doc)[tool])
    releases[1] = release('1.2', '2026-12-02T10:00:00+01:00', empty, link('1.2'), name='tool.zip')
    server.route(tool_api, releases)
    doc, _ = status('manual')
    check(items(doc)[tool]['state'] == 'failed' and 'Archive not usable' in items(doc)[tool]['message'], items(doc)[tool])
    check(payload_bytes(tool) == T1 and meta(tool)['version'] == '1.0' and not list(payloads.glob('.download-*')))
    releases[1] = release('1.1', '2026-12-02T10:00:00+01:00', bad, link('1.1'), name='tool.zip')
    server.route(tool_api, releases)
    doc, _ = status('manual')
    check(items(doc)[tool]['state'] == 'updated' and payload_bytes(tool) == T2, items(doc)[tool])

    # Dead DNS (its payload is still in the autoload list): the gate opens at
    # once and installed payloads launch. The pass is repeated once autoload is
    # over; what it finds is installed for the next launch.
    def forget_checks():
        for cached in [*(data / 'upstream').glob('upstream_*'), *data.glob('repo_cache_*.ts')]:
            cached.unlink()
    K['v2.2'], K['v2.3'] = elf(b'kstuff v2.2'), elf(b'kstuff v2.3')
    no_dns = build / 'no-dns'
    before = meta(kstuff)['version']
    upstream('v2.2', etag='"r6"')
    for name, limit in [('UPDATER_DNS_DEAD', 1000), ('UPDATER_DNS_HANG', 2500)]:
        no_dns.touch(); forget_checks()
        doc, waits = status('pass', kstuff, env={name: str(no_dns)})
        wait = re.search(r'rc=(\d) ms=(\d+)', waits)
        check(wait.group(1) == '0' and int(wait.group(2)) < limit, waits)
        check(items(doc)[kstuff]['state'] == 'offline' and doc['network'] == 'offline' and meta(kstuff)['version'] == before)
    requests = server.count('/')
    out = run('retry', kstuff, no_dns, 0, env={'UPDATER_DNS_DEAD': str(no_dns)}).stdout
    check('LOOKUPS 6' in out and server.count('/') == requests, out)  # three retries, two hosts each
    check(meta(kstuff)['version'] == before)
    out = run('retry', kstuff, no_dns, 1, env={'UPDATER_DNS_DEAD': str(no_dns)}).stdout
    check(int(re.search(r'WAIT rc=0 ms=(\d+)', out)[1]) < 1000 and 'LOOKUPS 1\n' in out, out)  # one good pass ends it
    doc = json.loads(out[out.index('{'):])
    check(doc['network'] == 'online' and items(doc)[kstuff]['state'] == 'updated' and meta(kstuff)['version'] == 'v2.2', items(doc)[kstuff])

    # ── Boot guard ────────────────────────────────────────────
    # The guard itself is covered by run_boot_guard_tests.py; here: a real pass
    # records its update for the next boot, and a crash there undoes it.
    guard_file = data / 'boot_guard.txt'
    current = meta(kstuff)['version']
    prior = json.loads((payloads / kstuff / '.previous' / 'meta.json').read_text())['version']
    check(f'{kstuff}|{current}' in guard_file.read_text().split('unproven=')[1])
    for boot, expected in [('1000', '0'), ('5000', '1')]:
        out = run('guard-boot', 1, kstuff, env={'GUARD_BOOT': boot}).stdout.strip()
        check(out == expected, (boot, out))
    check(meta(kstuff)['version'] == prior)
    check(json.loads((data / 'updates.json').read_text())['payloads'][kstuff]['skip'] == current)

    # ── Release channel ───────────────────────────────────────
    fork = lambda v: elf(b'manager', b'PLDMGR_VER:' + v.encode(), b'PLDMGR_CHANNEL:' + CHANNEL.encode())
    official = lambda v: elf(b'manager', b'PLDMGR_VER:' + v.encode())
    selfdir = data / 'self'
    selfdir.mkdir()
    (selfdir / 'pldmgr_v0.99.0.elf').write_bytes(fork('0.99.0'))
    (selfdir / 'pldmgr_v1.0.0.elf').write_bytes(official('1.0.0'))
    (selfdir / 'pldmgr_v2.0.0.elf').write_bytes(elf(b'manager', b'PLDMGR_VER:2.0.0', b'PLDMGR_CHANNEL:someone/else'))
    (payloads / 'pldmgr').mkdir()
    (payloads / 'pldmgr' / 'pldmgr_v5.0.0.elf').write_bytes(official('5.0.0'))
    check(run('fd-matches', selfdir / 'pldmgr_v0.99.0.elf').stdout.strip() == '1')
    check(run('fd-matches', selfdir / 'pldmgr_v1.0.0.elf').stdout.strip() == '0')
    check(run('handoff').stdout.split()[:2] == ['1', '0.99.0'], 'fork never hands off to upstream or another fork')
    # The legacy folder is where other managers look for a newer build; Neo reads
    # it for no handoff (no ping-pong) and leaves its contents alone.
    neo = payloads / 'pldmgr' / f'pldmgr_v{running}.elf'
    neo.write_bytes(fork(running))
    run('attempt', '0.99.0')
    check(run('handoff').stdout.split()[0] == '0', 'a build that never came up is skipped')
    check('failed=0.99.0' in (selfdir / 'state.txt').read_text())
    (selfdir / 'state.txt').write_text(f'attempt={running}\nhealthy=\nfailed=0.99.0\n')
    run('healthy')
    check(f'healthy={running}' in (selfdir / 'state.txt').read_text() and 'attempt=\n' in (selfdir / 'state.txt').read_text())
    channel_api = f'/gh/repos/{CHANNEL}/releases?per_page=20'
    good = fork('0.98.0')
    server.route('/dl/manager-0.98.0', good)
    server.route(channel_api, [{'tag_name': 'v0.98.0', 'draft': False, 'prerelease': False,
                                'assets': [{'name': 'pldmgr_v0.98.0.elf', 'browser_download_url': BASE + '/dl/manager-0.98.0',
                                            'digest': 'sha256:' + sha(good)}]}])
    out = run('channel-check').stdout.strip().split('|')
    check(out[0] == 'ready' and out[1] == 'v0.98.0' and out[2] == '0.98.0' and out[4] == '0', out)
    check((selfdir / 'pldmgr_v0.98.0.elf').read_bytes() == good)
    check(not (selfdir / 'pldmgr_v1.0.0.elf').exists() and (payloads / 'pldmgr' / 'pldmgr_v5.0.0.elf').exists())
    check(run('handoff').stdout.split()[:2] == ['1', '0.98.0'])
    check(neo.read_bytes() == fork(running), 'self-updates leave the build other managers hand over to')
    impostor = official('0.98.1')
    server.route('/dl/manager-0.98.1', impostor)
    server.route(channel_api, [{'tag_name': 'v0.98.1', 'draft': False, 'prerelease': False,
                                'assets': [{'name': 'pldmgr_v0.98.1.elf', 'browser_download_url': BASE + '/dl/manager-0.98.1',
                                            'digest': 'sha256:' + sha(impostor)}]}])
    out = run('channel-check').stdout.strip().split('|')
    check(out[0] == 'error' and 'different update channel' in out[3] and not (selfdir / 'pldmgr_v0.98.1.elf').exists(), out)
    mislabeled = fork('0.98.3')
    server.route('/dl/manager-0.98.2', mislabeled)
    server.route(channel_api, [{'tag_name': 'v0.98.2', 'draft': False, 'prerelease': False,
                                'assets': [{'name': 'pldmgr_v0.98.2.elf', 'browser_download_url': BASE + '/dl/manager-0.98.2',
                                            'digest': 'sha256:' + sha(mislabeled)}]}])
    out = run('channel-check').stdout.strip().split('|')
    check(out[0] == 'error' and 'Embedded version' in out[3], out)

    # ── Server gone: every failure keeps the installed payloads ──
    snapshot = {key: payload_bytes(key) for key in [kstuff, smp, local, ng, beta, tool]}
    for cached in (data / 'upstream').glob('upstream_*'):
        cached.unlink()
    server.shutdown(); server.server_close()
    doc, waits = status('manual')
    check(all(payload_bytes(key) == value for key, value in snapshot.items()))
    check(items(doc)[kstuff]['state'] == 'offline' and doc['network'] == 'offline', items(doc)[kstuff])
    check(not list(payloads.glob('.download-*')) and not list(selfdir.glob('.download-*')))
    print(f'Updater: {checks} checks passed (upstream-first, catalog fallback, ETag/304, rate limit, checksum/ELF '
          'rejection, policies, approval, rollback, boot budget, offline, dead DNS, crash guard, release channel, '
          'pins, source switches, firmware limits, publish order, archives, install gate)')
