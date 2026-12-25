#!/usr/bin/env python3
"""ZIP extraction: valid archives, a table of malformed ones and mutation fuzzing."""
import io, os, random, shlex, struct, subprocess, tempfile, time, zipfile, zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault('ASAN_OPTIONS', 'detect_leaks=1:halt_on_error=1')
os.environ.setdefault('UBSAN_OPTIONS', 'halt_on_error=1:print_stacktrace=1')
flags = shlex.split(os.environ.get('HOST_CC', 'clang')) + [
    '-std=c11', '-D_DEFAULT_SOURCE', '-g', '-O1', '-Wall', '-Wextra', '-Werror', '-Iinclude',
    '-fsanitize=address,undefined', '-fno-omit-frame-pointer', '-pthread']
checks = 0


def check(condition, message=''):
    global checks
    checks += 1
    assert condition, message


def deflate(data, level=9, strategy=zlib.Z_DEFAULT_STRATEGY):
    c = zlib.compressobj(level, zlib.DEFLATED, -15, 9, strategy)
    return c.compress(data) + c.flush()


def zeros(megabytes):
    """Deflate stream of that many zero megabytes, built from one repeated block."""
    c = zlib.compressobj(9, zlib.DEFLATED, -15)
    block = c.compress(bytes(1 << 20)) + c.flush(zlib.Z_FULL_FLUSH)
    return block * megabytes + zlib.compressobj(9, zlib.DEFLATED, -15).flush()


def member(name, data, method=8, **over):
    """One member. Keys prefixed l_ override only the local header, c_ only the directory."""
    return dict(name=name.encode() if isinstance(name, str) else name, data=data, method=method, over=over)


def archive(*members, prefix=b'', gap=b'', comment=b'', eocd=None, count=None, tail=b''):
    out, central = bytearray(prefix), bytearray()
    for m in members:
        o = m['over']
        packed = o.get('packed_data', deflate(m['data']) if m['method'] == 8 else m['data'])
        base = dict(flags=0, method=m['method'], crc=zlib.crc32(m['data']), packed=len(packed), size=len(m['data']),
                    name=m['name'], extra=b'', disk=0, madeby=0x031e, attr=0o100644 << 16)
        base.update({k: v for k, v in o.items() if k in base})
        local = {**base, **{k[2:]: v for k, v in o.items() if k.startswith('l_')}}
        entry = {**base, 'offset': len(out), **{k[2:]: v for k, v in o.items() if k.startswith('c_')}}
        out += struct.pack('<4s5H3I2H', b'PK\3\4', 20, local['flags'], local['method'], 0, 0, local['crc'],
                           local['packed'], local['size'], len(local['name']), len(local['extra'])) + local['name'] + local['extra']
        out += packed + o.get('descriptor', b'')
        central += struct.pack('<4s6H3I5H2I', b'PK\1\2', entry['madeby'], 20, entry['flags'], entry['method'], 0, 0,
                               entry['crc'], entry['packed'], entry['size'], len(entry['name']), len(entry['extra']), 0,
                               entry['disk'], 0, entry['attr'], entry['offset']) + entry['name'] + entry['extra']
    offset = len(out)
    out += central + gap
    n = len(members) if count is None else count
    fields = dict(disk=0, cd_disk=0, here=n, total=n, size=len(central), offset=offset, comment=len(comment))
    fields.update(eocd or {})
    return bytes(out + struct.pack('<4s4H2IH', b'PK\5\6', *fields.values()) + comment + tail)


rng = random.Random(7)
ELF = b'\x7fELF\2\1' + bytes(58) + b'payload code ' * 400 + bytes(rng.randrange(256) for _ in range(3000))
OTHER = b'\x7fELF\2\1' + bytes(58) + b'other'
NOISE = bytes(rng.randrange(256) for _ in range(200000))

# Extraction syncs its output; tmpfs keeps thousands of small cases quick.
shm = '/dev/shm' if os.access('/dev/shm', os.W_OK) else None
with tempfile.TemporaryDirectory(prefix='pldmgr-unzip-') as build, tempfile.TemporaryDirectory(prefix='pldmgr-unzip-', dir=shm) as temp:
    temp = Path(temp)
    binary, work = Path(build) / 'unzip_tests', temp / 'work'
    work.mkdir()
    # Compile both units while the cases are being generated.
    objects = [str(Path(build) / 'unzip.o'), str(Path(build) / 'driver.o')]
    compilers = [subprocess.Popen(flags + ['-c', unit, '-o', obj], cwd=ROOT)
                 for unit, obj in zip(['src/unzip.c', 'tests/unzip_driver.c'], objects)]
    cases = []

    # Cases are queued and run by one process: starting a sanitized binary
    # hundreds of times would take longer than the extractions.
    def queue(data, want, limit, stale, verify):
        area = work / str(len(cases))
        area.mkdir()
        source = temp / f'{len(cases)}.zip'
        source.write_bytes(data)
        if stale:
            (area / 'payload').write_bytes(b'stale')
        cases.append((area, verify, (str(source), want, str(area / 'payload'), str(limit))))

    def good(data, content, name, want='', limit=1 << 24, stale=True):
        queue(data, want, limit, stale, lambda result, found: check(
            result == ['0', name, ''] and found == {'payload': content}, (want, result, list(found))))

    def bad(label, data, text, want='', limit=1 << 24):
        queue(data, want, limit, True, lambda result, found: check(
            result[0] == '-1' and not result[1] and text in result[2] and not found, (label, result, list(found))))

    # ── Archives from ordinary tools ──────────────────────────
    for method in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, 'w', method) as z:
            z.writestr('release/', b'')
            z.writestr('release/README.md', b'# notes')
            z.writestr('release/kstuff.elf', ELF)
            z.writestr('__MACOSX/release/._kstuff.elf', b'resource fork')
        good(buffer.getvalue(), ELF, 'kstuff.elf')
        good(buffer.getvalue(), ELF, 'kstuff.elf', 'KSTUFF.ELF')
        good(buffer.getvalue(), ELF, 'kstuff.elf', 'Release/kstuff.elf')
        good(buffer.getvalue(), ELF, 'kstuff.elf', 'NULL', stale=False)

    class Pipe(io.RawIOBase):  # not seekable: members get data descriptors
        def __init__(self): self.data = bytearray()
        def writable(self): return True
        def write(self, b): self.data += bytes(b); return len(b)
    pipe = Pipe()
    with zipfile.ZipFile(pipe, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('a.txt', b'x' * 50); z.writestr('tool.bin', ELF)
    good(bytes(pipe.data), ELF, 'tool.bin')

    # Every deflate block type, and data that needs many blocks.
    for label, packed, data in [('stored blocks', deflate(NOISE, 0), NOISE), ('dynamic', deflate(ELF), ELF),
                                ('fixed', deflate(ELF, 9, zlib.Z_FIXED), ELF), ('fixed noise', deflate(NOISE, 9, zlib.Z_FIXED), NOISE),
                                ('huffman only', deflate(ELF, 9, zlib.Z_HUFFMAN_ONLY), ELF),
                                ('long runs', deflate(bytes(4000000)), bytes(4000000))]:
        good(archive(member('t.elf', data, packed_data=packed)), data, 't.elf')

    # ── Selection ─────────────────────────────────────────────
    two = archive(member('ps4/tool.elf', OTHER), member('ps5/tool.elf', ELF), member('docs/tool.txt', b'text'))
    bad('two payloads', two, 'has 2 matching payloads: ps4/tool.elf, ps5/tool.elf')
    bad('ambiguous base name', two, 'has 2 matching payloads', 'tool.elf')
    good(two, ELF, 'tool.elf', 'PS5/Tool.elf')
    good(two, ELF, 'tool.elf', '*5/*.elf')
    bad('missing member', two, 'does not contain other.elf', 'other.elf')
    bad('member is not a payload', two, 'does not contain', 'tool.txt')
    bad('partial path', two, 'does not contain', '5/tool.elf')
    root = archive(member('sub/tool.elf', OTHER), member('tool.elf', ELF))
    good(root, ELF, 'tool.elf', 'tool.elf')
    names = archive(member('tool-ps5.elf', ELF), member('tool-ps4.elf', OTHER))
    good(names, ELF, 'tool-ps5.elf', '*PS5*')
    bad('ambiguous glob', names, '2 matching', 'tool-*.elf')
    good(archive(member('dir\\tool.elf', ELF)), ELF, 'tool.elf', 'dir/tool.elf')
    bad('same path twice', archive(member('t.elf', ELF), member('t.elf', OTHER)), '2 matching', 't.elf')
    bad('many candidates', archive(*[member(f'payload-number-{i:03}.elf', OTHER) for i in range(200)]), 'has 200 matching payloads')
    bad('no payload', archive(member('a.txt', ELF)), 'no .elf or .bin')
    bad('directory named like a payload', archive(member('a.elf/', b'', method=0)), 'no .elf or .bin')
    bad('symlink', archive(member('a.elf', b'/etc/passwd', attr=0o120777 << 16)), 'no .elf or .bin')
    bad('extension only', archive(member('.elf', ELF)), 'no .elf or .bin')
    good(archive(member('odd.txt', b'x', method=99), member('t.elf', ELF)), ELF, 't.elf')

    # ── Malformed and hostile archives ────────────────────────
    one = archive(member('t.elf', ELF))
    m = lambda **over: archive(member('t.elf', ELF, **over))
    for label, data, text in [
        ('empty file', b'', 'Not a ZIP'), ('text', b'<html>not found</html>' * 9, 'Not a ZIP'), ('ELF', ELF, 'Not a ZIP'),
        ('empty archive', archive(), 'empty'), ('truncated', one[:-1], 'Not a ZIP'), ('half', one[:len(one) // 2], 'Not a ZIP'),
        ('trailing data', one + b'x', 'Not a ZIP'), ('prepended data', b'MZ' + one, 'Damaged'),
        ('data after directory', archive(member('t.elf', ELF), gap=b'hidden'), 'Damaged'),
        ('directory offset past end', archive(member('t.elf', ELF), eocd={'offset': 0x7fffffff}), 'Damaged'),
        ('directory size past end', archive(member('t.elf', ELF), eocd={'size': 0x7fffffff}), 'Damaged'),
        ('directory wraps 32 bits', archive(member('t.elf', ELF), eocd={'size': 0xfffffffe, 'offset': 0x80}), 'Damaged'),
        ('count too high', archive(member('t.elf', ELF), count=2), 'Damaged'),
        ('count too low', archive(member('t.elf', ELF), member('b.txt', b'x'), count=1), 'Damaged'),
        ('count zero', archive(member('t.elf', ELF), count=0), 'empty'),
        ('too many files', archive(member('t.elf', ELF), count=20000), 'too many'),
        ('multi-disk', archive(member('t.elf', ELF), eocd={'disk': 1}), 'Multi-part'),
        ('directory on another disk', archive(member('t.elf', ELF), eocd={'cd_disk': 1}), 'Multi-part'),
        ('split entry count', archive(member('t.elf', ELF), eocd={'here': 0}), 'Multi-part'),
        ('spanned member', m(disk=1), 'Multi-part'),
        ('zip64 count', archive(member('t.elf', ELF), eocd={'here': 0xffff, 'total': 0xffff}), 'ZIP64'),
        ('zip64 offset', archive(member('t.elf', ELF), eocd={'offset': 0xffffffff}), 'ZIP64'),
        ('zip64 locator', archive(member('t.elf', ELF), gap=b'PK\6\7' + bytes(16)), 'ZIP64'),
        ('zip64 size', m(c_size=0xffffffff), 'ZIP64'), ('zip64 packed size', m(c_packed=0xffffffff), 'ZIP64'),
        ('zip64 member offset', m(c_offset=0xffffffff), 'ZIP64'),
        ('zip64 extra field', m(c_extra=struct.pack('<2HQ', 1, 8, 5)), 'ZIP64'),
        ('zip64 local sizes', m(l_size=0xffffffff, l_packed=0xffffffff), 'ZIP64'),
        ('encrypted', m(flags=1), 'Encrypted'), ('strong encryption', m(flags=0x41), 'Encrypted'),
        ('encrypted neighbour', archive(member('t.elf', ELF), member('x.txt', b'x', flags=1)), 'Encrypted'),
        ('encrypted only locally', m(l_flags=1), 'disagree'),
        ('parent path', archive(member('../t.elf', ELF)), 'unsafe'), ('inner parent path', archive(member('a/../t.elf', ELF)), 'unsafe'),
        ('trailing parent path', archive(member('t.elf', ELF), member('a/..', b'')), 'unsafe'),
        ('backslash parent path', archive(member('a\\..\\t.elf', ELF)), 'unsafe'),
        ('absolute path', archive(member('/data/t.elf', ELF)), 'unsafe'), ('UNC path', archive(member('\\\\host\\t.elf', ELF)), 'unsafe'),
        ('drive path', archive(member('C:\\t.elf', ELF)), 'unsafe'), ('empty name', archive(member('', ELF)), 'unsafe'),
        ('NUL in name', archive(member(b't.txt\0.elf', ELF)), 'unsafe'), ('newline in name', archive(member('t\n.elf', ELF)), 'unsafe'),
        ('member offset in directory', m(c_offset=len(one) - 40), 'invalid file offset'),
        ('member offset wrong', m(c_offset=3), 'invalid file offset'), ('member offset huge', m(c_offset=0xfffffffe), 'invalid file offset'),
        ('packed size past directory', m(c_packed=len(one)), 'invalid file offset'),
        ('longer name locally', m(l_name=b't.elf' + b'A' * 9), 'disagree'),
        ('local name runs past directory', one[:26] + b'\xff\xff' + one[28:], 'invalid file offset'),
        ('local extra runs past directory', one[:28] + b'\xff\xff' + one[30:], 'invalid file offset'),
        ('two entries, one file', archive(member('a.txt', ELF), member('t.elf', ELF, c_offset=0)), 'overlapping'),
        ('nested member', archive(member('a.zip', archive(member('t.elf', ELF)), method=0), member('t.elf', ELF, c_offset=35)), 'overlapping'),
        ('other name locally', m(l_name=b'x.elf'), 'disagree'), ('other method locally', m(l_method=0), 'disagree'),
        ('other CRC locally', m(l_crc=1), 'disagree'), ('other size locally', m(l_size=1), 'disagree'),
        ('unsupported method', m(method=0, c_method=12, l_method=12), 'unsupported compression'),
        ('wrong CRC', m(crc=1), 'checksum mismatch'),
        ('wrong CRC, stored', archive(member('t.elf', ELF, method=0, crc=1)), 'checksum mismatch'),
        ('stored size mismatch', archive(member('t.elf', ELF, method=0, size=len(ELF) + 1)), 'inconsistent'),
        ('expands beyond declared size', m(size=len(ELF) - 1), 'decompression failed'),
        ('expands to less than declared', m(size=len(ELF) + 1), 'decompression failed'),
        ('garbage after deflate stream', m(packed_data=deflate(ELF) + b'zz'), 'decompression failed'),
        ('truncated deflate stream', m(packed_data=deflate(ELF)[:-20]), 'decompression failed'),
        ('invalid block type', m(packed_data=b'\7' + deflate(ELF)), 'decompression failed'),
        ('distance before start', m(packed_data=bytes([0x63, 0x00, 0x12, 0x00]), size=9), 'decompression failed'),
        ('deflate of nothing', m(packed_data=b''), 'inconsistent'), ('empty payload', archive(member('t.elf', b'')), 'is empty'),
        ('bomb over hard cap', archive(member('t.elf', ELF, size=0x7fffffff)), 'too large'),
        ('base name too long', archive(member('n' * 300 + '.elf', ELF)), 'too long')]:
        bad(label, data, text, limit=1 << 40)
    bad('over the limit', one, 'too large', limit=len(ELF) - 1)
    good(one, ELF, 't.elf', limit=len(ELF))
    bomb = archive(member('t.elf', b'', size=129 << 20, packed_data=zeros(129)))
    check(len(bomb) < 200000)
    bad('real bomb over hard cap', bomb, 'too large', limit=1 << 40)
    bad('bomb declaring a small size', archive(member('t.elf', b'x' * 1000, packed_data=zeros(50), crc=0)), 'inconsistent')
    bad('small-size bomb within bounds', archive(member('t.elf', bytes(60000), packed_data=zeros(50))), 'decompression failed')

    # A comment holding a fake end record must not redirect the parser.
    hidden = archive(member('evil.elf', OTHER))
    good(archive(member('t.elf', ELF), comment=b'release notes'), ELF, 't.elf')
    bad('second archive in the comment', archive(member('t.elf', ELF), comment=hidden), 'Damaged')
    plain, link = temp / 'plain.zip', temp / 'link.zip'
    plain.write_bytes(one)
    link.symlink_to(plain)

    # ── Mutation fuzzing (fixed seeds, so a failure is reproducible) ──
    small = b'\x7fELF' + b'abcabcabd' * 30 + bytes(range(64))
    seeds = []
    for i, data in enumerate([archive(member('dir/tool.elf', small)), archive(member('a.txt', b'text'), member('dir/tool.elf', small, method=0)),
                              archive(member('dir/tool.elf', small, packed_data=deflate(small, 9, zlib.Z_FIXED)), comment=b'c' * 30),
                              archive(member('tool.elf', NOISE[:400], packed_data=deflate(NOISE[:400], 0)), member('b/', b'', method=0))]):
        seeds.append(temp / f'seed{i}.zip'); seeds[-1].write_bytes(data)
    for compiler in compilers:
        check(compiler.wait(timeout=240) == 0, 'compile')
    subprocess.run(flags + objects + ['-o', str(binary)], cwd=ROOT, check=True)
    subprocess.run([str(binary), 'arguments'], check=True, cwd=temp)
    started, runs = time.time(), []
    for first in (0, 15000):
        area = temp / f'fuzz{first}'
        area.mkdir()
        runs.append(subprocess.Popen([str(binary), 'fuzz', str(first), '15000', str(area)] + list(map(str, seeds)),
                                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True))
    # Beside the queue: a symlinked archive and an unwritable destination.
    extra = [(str(link), '', str(work / 'linked'), '9999999'), (str(plain), '', str(temp / 'missing/out'), '9999999')]
    manifest = '\n'.join('|'.join(case) for case in [c[2] for c in cases] + extra) + '\n'
    result = subprocess.run([str(binary), 'extract'], input=manifest, capture_output=True, text=True, timeout=120)
    check(result.returncode == 0, result.stdout + result.stderr)
    lines = [line.split('|', 2) for line in result.stdout.splitlines()]
    check(len(lines) == len(cases) + 2, 'every case ran')
    for (area, verify, _), line in zip(cases, lines):
        verify(line, {p.name: p.read_bytes() for p in area.iterdir()})
    check(lines[-2][0] == '-1' and not (work / 'linked').exists(), lines[-2])
    check(lines[-1] == ['-1', '', 'Could not store the extracted payload'], lines[-1])
    for run in runs:
        output = run.communicate(timeout=240)[0]
        check(run.returncode == 0, output)
        print(f'fuzz: {output.strip()} after {time.time() - started:.1f}s')

print(f'{checks} unzip checks passed')
