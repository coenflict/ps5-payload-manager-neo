#!/usr/bin/env python3
"""Installing from a GitHub repository, against a local GitHub fixture.

Compiles the actual installer, release lookup, ZIP extractor, slot storage and
updater settings. Only the console's firmware version is supplied by the test."""
import hashlib, http.server, io, json, os, re, shlex, subprocess, sys, tempfile, threading, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault('ASAN_OPTIONS', 'detect_leaks=1:halt_on_error=1')
os.environ.setdefault('UBSAN_OPTIONS', 'halt_on_error=1:print_stacktrace=1')
checks = 0


def check(condition, message=''):
    global checks
    checks += 1
    assert condition, message


def elf(body):
    header = bytearray(64)
    header[0:4] = b'\x7fELF'
    header[4], header[5], header[18] = 2, 1, 62
    return bytes(header) + body


def sha(data):
    return hashlib.sha256(data).hexdigest()


def zipped(**files):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name.replace('__', '/').replace('_elf', '.elf').replace('_txt', '.txt'), data)
    return buffer.getvalue()


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.server.requests.append(self.path)
        status, body = self.server.routes.get(self.path, (404, b''))
        self.send_response(status)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
server.daemon_threads = True
server.routes, server.requests = {}, []
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE = f'http://127.0.0.1:{server.server_address[1]}'

with tempfile.TemporaryDirectory(prefix='pldmgr-github-') as temp:
    build = Path(temp).resolve()
    data = build / 'data'
    payloads = data / 'payloads'
    header = (ROOT / 'include/pldmgr.h').read_text().replace('/data/pldmgr', str(data))
    header = re.sub(r'(#define REPOSITORY_SOURCE_URL\s*\\\s*)"[^"]+"', lambda m: m.group(1) + f'"{BASE}/catalog.json"', header)
    check(BASE in header)
    (build / 'pldmgr.h').write_text(header)
    (build / 'assets_cacert_pem.h').write_text('static const unsigned char assets_cacert_pem[]={0};\nstatic const unsigned int assets_cacert_pem_len=0;\n')
    flags = shlex.split(os.environ.get('HOST_CC', 'clang')) + [
        '-std=c11', '-D_DEFAULT_SOURCE', '-g', '-O0', '-Wall', '-Wextra', '-pthread', '-ffunction-sections', '-fdata-sections',
        '-fno-omit-frame-pointer', '-fsanitize=address,undefined', '-I' + str(build), '-Iinclude',
        f'-DPLDMGR_GITHUB_API="{BASE}/gh"', f'-DPLDMGR_GITHUB_DOWNLOAD="{BASE}/dl/"',
        '-DPLDMGR_NETWORK_WAIT_MS=300']
    sources = [f'src/{name}.c' for name in ['github_install', 'updater', 'upstream', 'boot_guard', 'channel', 'repository', 'sources',
                                            'slot', 'utils', 'json_helpers', 'sha256', 'config', 'firmware', 'unzip']]
    sources.append('tests/github_install_driver.c')
    objects = [str(build / (Path(name).stem + '.o')) for name in sources]
    # Unoptimised: a quarter of the compile time, with the same sanitizers.
    for i in range(0, len(sources), 4):
        batch = [subprocess.Popen(flags + (['-Dpldmgr_get_local_ip=github_test_ip'] if src == 'src/updater.c' else []) +
                                  ['-c', src, '-o', obj], cwd=ROOT) for src, obj in zip(sources[i:i + 4], objects[i:i + 4])]
        check(all([p.wait() == 0 for p in batch]), sources[i:i + 4])
    binary = build / 'github_tests'
    subprocess.run(flags + objects + ['-Wl,-dead_strip' if sys.platform == 'darwin' else '-Wl,--gc-sections', '-lcurl', '-o', str(binary)], check=True)

    def run(*commands, firmware='1423'):
        """Pairs of command, argument in one process; returns [(rc, json)]."""
        result = subprocess.run([str(binary), *commands], env={**os.environ, 'TEST_FIRMWARE': firmware},
                                capture_output=True, text=True, timeout=120)
        assert result.returncode == 0, result.stdout + result.stderr
        check(not list(payloads.glob('.download-*')), 'staging files left behind')
        answers = [line.split('|', 1) for line in result.stdout.splitlines()]
        assert len(answers) == len(commands) // 2, result.stdout
        return [(int(rc), json.loads(text) if text else None) for rc, text in answers]

    def install(repo, asset, firmware='1423', **extra):
        rc, answer = run('install', json.dumps({'repo': repo, 'asset': asset, **extra}), firmware=firmware)[0]
        check((rc == 0) == answer['ok'], answer)
        return answer

    def publish(repo, *releases):
        """Releases as (tag, date, {asset: bytes}, options); newest answer replaces the cached one."""
        body = []
        for tag, date, assets, options in releases:
            listed = []
            for name, content in assets.items():
                url = f'{BASE}/dl/{repo}/releases/download/{tag}/{name}'
                server.routes[url[len(BASE):]] = (200, options.get('serve', {}).get(name, content))
                entry = {'name': name, 'browser_download_url': options.get('url', url), 'size': options.get('size', len(content))}
                if options.get('digest', True):
                    entry['digest'] = 'sha256:' + sha(content)
                listed.append(entry)
            body.append({'tag_name': tag, 'draft': False, 'prerelease': options.get('prerelease', False), 'name': tag,
                         'published_at': date + 'T12:00:00Z', 'body': options.get('notes', ''), 'assets': listed})
        server.routes[f'/gh/repos/{repo}/releases?per_page=20'] = (200, json.dumps(body).encode())
        for cached in (data / 'upstream').glob('upstream_*'):
            cached.unlink()

    def meta(slot):
        return json.loads((payloads / slot / 'meta.json').read_text())

    def content(slot):
        return (payloads / slot / meta(slot)['filename']).read_bytes()

    def prefs(slot):
        return json.loads((data / 'updates.json').read_text())['payloads'].get(slot)

    def slots():
        return sorted(str(p.parent.relative_to(payloads)) for p in payloads.glob('*/*/meta.json'))

    K1, K2, K3 = elf(b'kstuff 0.1.2'), elf(b'kstuff 0.1.3'), elf(b'kstuff 0.2-beta')
    REPO = 'Fenix46/kstuff-ng-14.23'

    # ── Repository names are checked before any request ───────
    refused = ['', 'owner', 'a/b/c', '../x', 'owner/..', 'owner/re po', 'http://github.com/a/b', 'https://gitlab.com/a/b',
               'https://github.com.evil.test/a/b', 'https://user@github.com/a/b', 'example.com/repo', '-x/repo', 'o' * 40 + '/repo',
               'owner/repo\nHost: x', 'owner/repo%2f', 'https://github.com/owner', 'x' * 700 + '/y', 'file:///etc/passwd']
    for repo, (rc, answer) in zip(refused, run(*[part for repo in refused for part in ('inspect', repo)])):
        check(rc == -1 and answer == {'ok': False, 'message': 'Enter a GitHub repository as owner/repo or as its github.com URL'}, (repo, answer))
    for body in ['', '{', '[]', '{"repo":5,"asset":"a.elf"}', '{"repo":"a/b","asset":"a.elf","force":1}', '{"repo":"a/b","asset":"a.elf"} x']:
        rc, answer = run('install', body)[0]
        check(rc == -1 and answer['message'] == 'Invalid request', (body, answer))
    check(run('install', '{"repo":"a/b"}')[0][1]['message'] == 'Choose a file to install')
    check(not server.requests, server.requests)

    # ── Inspecting ────────────────────────────────────────────
    ordered = {'tool-ps4.elf': K1, 'all.zip': b'z', 'tool.elf': K1, 'notes.txt': b'n', 'pldmgr.elf': K1, 'pack-PS5.zip': b'z',
               'tool-ps5.elf': K1, '.hidden.elf': K1, 'n' * 125 + '.elf': K1}
    publish('dev/many', ('v1', '2026-12-01', ordered, {'digest': False, 'notes': 'Supports PS5 FW 7.00-13.60'}))
    publish(REPO, ('v0.1.1', '2026-12-20', {'kstuff.elf': K2}, {}),
            ('v0.1.2', '2026-12-24', {'kstuff.elf': K1}, {'notes': 'ElKerninoStuff\r\nSupports firmware 14.00-14.23'}),
            ('v0.2-beta1', '2026-12-25', {'kstuff.elf': K3}, {'prerelease': True}))
    forms = [REPO, f'https://github.com/{REPO}', f'github.com/{REPO}/releases/tag/v0.1.2', f' https://www.github.com/{REPO}.git ',
             f'https://github.com/{REPO}?tab=readme-ov-file#install']
    answers = run(*[part for form in forms for part in ('inspect', form)], 'inspect-pre', REPO, 'inspect', 'dev/many', 'inspect', 'no/repo')
    for form, (rc, answer) in zip(forms, answers):
        check(rc == 0 and answer == {
            'ok': True, 'repo': REPO, 'version': 'v0.1.2', 'published': '2026-12-24', 'prerelease': False, 'fw_min': 1400, 'fw_max': 1423,
            'fw': 'ok', 'assets': [{'name': 'kstuff.elf', 'size': len(K1), 'verified': True}]}, (form, answer))
    pre, many, missing = [answer for _, answer in answers[len(forms):]]
    check(pre['version'] == 'v0.2-beta1' and pre['prerelease'] is True and pre['fw'] == 'unknown', pre)
    check([a['name'] for a in many['assets']] == ['tool-ps5.elf', 'pack-PS5.zip', 'tool.elf', 'all.zip', 'tool-ps4.elf'], many)
    check(many['fw'] == 'incompatible' and (many['fw_min'], many['fw_max']) == (700, 1360) and not many['assets'][0]['verified'], many)
    check(not missing['ok'] and 'no/repo was not found' in missing['message'], missing)
    check(sum('kstuff-ng' in path for path in server.requests) == 1, 'inspecting again is answered from the cache')
    check(run('inspect', 'dev/many', firmware='0')[0][1]['fw'] == 'unknown')

    # ── A new slot, pinned to its repository ──────────────────
    answer = install(REPO, 'kstuff.elf')
    check(answer == {'ok': True, 'slot': 'local/kstuff', 'version': 'v0.1.2'}, answer)
    slot = answer['slot']
    m = meta(slot)
    url = f'{BASE}/dl/{REPO}/releases/download/v0.1.2/kstuff.elf'
    check(m['kind'] == 'local' and m['filename'] == 'kstuff_v0.1.2.elf' and content(slot) == K1, m)
    check((m['version'], m['checksum'], m['url'], m['last_update'], m['origin'], m['origin_detail']) ==
          ('v0.1.2', sha(K1), url, '2026-12-24', 'upstream', url), m)
    p = prefs(slot)
    check((p['repo'], p['asset'], p['prerelease'], p['skip']) == (REPO, 'kstuff.elf', False, ''), p)

    # The next release goes into the same slot and keeps a way back.
    (data / 'autoload.txt').write_text('kstuff_v0.1.2.elf\n')
    run('settings', json.dumps({'payloads': {slot: {'policy': 'notify', 'skip': 'v0.1.3', 'repo': f'https://github.com/{REPO.lower()}'}}}))
    publish(REPO, ('v0.1.3', '2026-12-25', {'kstuff.elf': K2}, {}))
    answer = run('install', json.dumps({'repo': REPO, 'asset': 'kstuff.elf'}), 'launch', slot)[0][1]
    check(answer == {'ok': True, 'slot': slot, 'version': 'v0.1.3'} and slots() == [slot], answer)
    check(content(slot) == K2 and meta(slot)['version'] == 'v0.1.3' and (data / 'autoload.txt').read_text() == slot + '\n')
    check(prefs(slot)['policy'] == 'notify' and prefs(slot)['skip'] == '' and prefs(slot)['repo'] == REPO, prefs(slot))
    guard = (data / 'boot_guard.txt').read_text()
    check(slot in guard and 'v0.1.3' in guard, 'a replaced build is watched by the crash guard')
    run('rollback', slot)
    check(content(slot) == K1 and meta(slot)['version'] == 'v0.1.2' and meta(slot)['url'] == url and meta(slot)['last_update'] == '2026-12-24')
    # Following prereleases is the user's choice for this slot.
    publish(REPO, ('v0.2-beta1', '2026-12-26', {'kstuff.elf': K3}, {'prerelease': True}))
    check('only has prereleases' in install(REPO, 'kstuff.elf')['message'])
    check(install(REPO, 'kstuff.elf', prerelease=True)['slot'] == slot and prefs(slot)['prerelease'] is True)

    # Another fork with the same file name never replaces this one.
    publish('other/kstuff-fork', ('v9', '2026-12-25', {'kstuff.elf': K2}, {}))
    second = install('other/kstuff-fork', 'kstuff.elf')
    check(second['slot'] == 'local/kstuff-2' and content(slot) == K3 and prefs('local/kstuff-2')['repo'] == 'other/kstuff-fork', second)
    # Settings of a deleted slot don't count as an installed one.
    run('delete', 'local/kstuff-2')
    check(install('other/kstuff-fork', 'kstuff.elf')['slot'] == 'local/kstuff-2')

    # A catalog slot the user pinned to a fork is updated in place.
    pinned = payloads / 'repo/etahen@12345678'
    pinned.mkdir(parents=True)
    (pinned / 'etaHEN_2.0.bin').write_bytes(elf(b'etahen 2.0'))
    (pinned / 'meta.json').write_text(json.dumps({'schema': 2, 'kind': 'repo', 'filename': 'etaHEN_2.0.bin', 'id': 'etahen', 'name': 'etaHEN',
                                                  'source_url': 'https://example.test/c.json', 'version': '2.0'}))
    run('settings', json.dumps({'payloads': {'repo/etahen@12345678': {'repo': 'fork/etaHEN'}}}))
    publish('fork/etaHEN', ('2.5B', '2026-12-25', {'etaHEN-2.5B.bin': K1}, {}))
    answer = install('fork/etaHEN', 'etaHEN-2.5B.bin')
    m = meta('repo/etahen@12345678')
    check(answer['slot'] == 'repo/etahen@12345678' and m['kind'] == 'repo' and m['id'] == 'etahen' and m['version'] == '2.5B', (answer, m))
    check(m['filename'] == 'etahen_2.5B.bin' and prefs(answer['slot'])['asset'] == 'etaHEN-*.bin', m)

    # Two payloads of one repository get a slot each; a renamed file keeps its slot.
    A, B = elf(b'ftp'), elf(b'klog')
    publish('dev/tools', ('1.0', '2026-12-01', {'ftpsrv-1.0.elf': A, 'klogsrv-1.0.elf': B}, {}))
    first, second = install('dev/tools', 'ftpsrv-1.0.elf')['slot'], install('dev/tools', 'klogsrv-1.0.elf')['slot']
    check((first, second) == ('local/ftpsrv', 'local/klogsrv') and prefs(first)['asset'] == 'ftpsrv-*.elf', (first, second))
    publish('dev/tools', ('1.1', '2026-12-02', {'ftp-server-1.1.elf': B, 'klogsrv-1.1.elf': A}, {}))
    check(install('dev/tools', 'ftp-server-1.1.elf')['slot'] == first and prefs(first)['asset'] == 'ftp-server-*.elf')
    check(install('dev/tools', 'klogsrv-1.1.elf')['slot'] == second and content(second) == A)

    # ── Names that would hide what a payload is ───────────────
    for repo, asset, expected in [('x/MyLoader', 'payload.elf', 'local/myloader'), ('x/kstuff-new', 'hen.elf', 'local/kstuff-new-hen'),
                                  ('x/plain', 'Some_Tool_v1.2-ps5.elf', 'local/some_tool')]:
        publish(repo, ('v1.2', '2026-12-01', {asset: K1}, {}))
        check(install(repo, asset)['slot'] == expected, (repo, asset, slots()))

    # ── Archives ──────────────────────────────────────────────
    archive = zipped(release__shadowmountplus_elf=A, README_txt=b'read me')
    publish('drakmor/ShadowMountPlus', ('1.7beta14a', '2026-12-23', {'SMP_1.7beta14a.zip': archive}, {}))
    answer = install('drakmor/ShadowMountPlus', 'SMP_1.7beta14a.zip', prerelease=True)
    m = meta(answer['slot'])
    check(answer['slot'] == 'local/shadowmountplus' and content(answer['slot']) == A and m['checksum'] == sha(A), (answer, m))
    check(m['filename'] == 'shadowmountplus_1.7beta14a.elf' and m['url'].endswith('.zip') and prefs(answer['slot'])['asset'] == 'SMP_*.zip', m)

    answer_slot = answer['slot']

    # ── Refusals change nothing ───────────────────────────────
    before, settings = slots(), (data / 'updates.json').read_text()
    page = b'<html>not a payload</html>'
    for name, asset, body, options, expected in [
        ('tampered', 'a.elf', K1, {'serve': {'a.elf': K2}}, 'Checksum mismatch'),
        ('short', 'a.elf', K1, {'serve': {'a.elf': K1[:-1]}, 'digest': False}, 'incomplete'),
        ('page', 'a.elf', page, {}, 'not a PS5 payload'), ('page-bin', 'a.bin', page, {}, 'not a PS5 payload'),
        ('huge', 'a.elf', K1, {'size': 600 << 20}, 'too large'),
        ('elsewhere', 'a.elf', K1, {'url': 'https://evil.test/a.elf'}, 'no file that can be installed'),
        ('self', 'pldmgr_v9.elf', K1, {}, 'no file that can be installed'),
        ('two', 'a.zip', zipped(a_elf=A, b_elf=B), {}, 'has 2 matching payloads: a.elf, b.elf'),
        ('empty', 'a.zip', zipped(a_txt=b'x'), {}, 'no .elf or .bin'), ('fake', 'a.zip', page, {}, 'Not a ZIP'),
        ('inner-self', 'a.zip', zipped(pldmgr_elf=A), {}, 'Payload Manager cannot'),
        ('inner-page', 'a.zip', zipped(a_elf=page), {}, 'not a PS5 payload')]:
        publish('bad/' + name, ('v1', '2026-12-01', {asset: body}, options))
        answer = install('bad/' + name, asset)
        check(not answer['ok'] and expected in answer['message'] and 'incompatible' not in answer, (name, answer))
    publish('bad/gone', ('v1', '2026-12-01', {'a.elf': K1}, {}))
    server.routes['/dl/bad/gone/releases/download/v1/a.elf'] = (404, b'')
    check(install('bad/gone', 'a.elf')['message'] == 'Download failed')
    check('no installable file named b.elf' in install('bad/gone', 'b.elf')['message'])
    check(slots() == before and (data / 'updates.json').read_text() == settings)
    # Settings that can't be saved (the table is full): no untracked copy stays behind.
    full = json.loads(settings)
    for i in range(512 - len(full['payloads'])):
        full['payloads'][f'local/filler-{i}'] = {'policy': 'off'}
    (data / 'updates.json').write_text(json.dumps(full))
    publish('bad/settings', ('v1', '2026-12-01', {'lonely.elf': K1}, {}))
    check('nothing was installed' in install('bad/settings', 'lonely.elf')['message'] and slots() == before)
    (data / 'updates.json').write_text(settings)

    # ── Firmware ──────────────────────────────────────────────
    publish('fw/kstuff', ('v1.05', '2026-12-01', {'kstuff.elf': K1}, {'notes': 'Supports Firmware 1.00-13.60'}))
    downloads = len(server.requests)
    answer = install('fw/kstuff', 'kstuff.elf')
    check(answer == {'ok': False, 'incompatible': True, 'message': 'v1.05 is for firmware 1.00-13.60; this console runs 14.23'}, answer)
    check(not any(path.startswith('/dl/') for path in server.requests[downloads:]) and slots() == before)
    check(install('fw/kstuff', 'kstuff.elf', force=True)['ok'])
    check(install('fw/kstuff', 'kstuff.elf', firmware='1360')['ok'] and install('fw/kstuff', 'kstuff.elf', firmware='0')['ok'])
    check(len(slots()) == len(before) + 1)
    # Every slot shows up as a normal, tracked payload.
    items = {item['slot']: item for item in run('status', '')[0][1]['items']}
    check(set(items) == set(slots()) and items[slot]['repo'] == REPO and items[slot]['installed'] == 'v0.2-beta1', items.get(slot))

    # ── Automatic updates take over from here ─────────────────
    publish('dev/follow', ('v1.0', '2026-12-01', {'follow-v1.0.elf': A}, {}))
    follow = install('dev/follow', 'follow-v1.0.elf')['slot']
    items = {item['slot']: item for item in run('check', '')[0][1]['items']}
    check(items[follow]['state'] == 'current' and items[follow]['upstream'] == 'dev/follow', items[follow])
    check(items[answer_slot]['state'] == 'current', items[answer_slot])
    publish('dev/follow', ('v1.1', '2026-12-02', {'follow-v1.1.elf': B}, {}), ('v1.0', '2026-12-01', {'follow-v1.0.elf': A}, {}))
    items = {item['slot']: item for item in run('check', '')[0][1]['items']}
    check(items[follow]['state'] == 'updated' and content(follow) == B and meta(follow)['version'] == 'v1.1', items[follow])
    check(meta(follow)['last_update'] == '2026-12-02' and meta(follow)['url'].endswith('/v1.1/follow-v1.1.elf'), meta(follow))

print(f'{checks} GitHub install checks passed')
