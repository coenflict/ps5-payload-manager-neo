#!/usr/bin/env python3
"""Check on which PS5 firmwares a payload built with the PS5 Payload SDK can start.

    check_firmware_support.py ELF [VERSION ...]      e.g. pldmgr.elf 14.23 14.40

The SDK's __kernel_init() picks its kernel offsets with a switch on the firmware
version and returns -ENOSYS for one it does not know. The payload then ends
before main(), without a log line or a notification, so a build made with an
outdated SDK looks fine until it is started on a console. This finds that switch
in the finished ELF and walks its machine code once per firmware. Following the
code, rather than searching for constants, keeps it independent of how the
compiler lays the switch out (compare tree, range subtraction, jump table) and of
other code that happens to compare firmware versions.

Without versions the REQUIRED list is checked. Exit status: 0 supported,
1 at least one firmware is missing, 2 the file could not be checked.
"""
import re, struct, sys

# What a release must start on: every 14.xx the pinned SDK knows, plus samples
# from each older generation so that a broken switch is noticed too.
REQUIRED = ("3.00 4.03 4.51 5.50 6.50 7.61 8.60 9.00 9.60 10.01 10.60 11.60 12.00 12.70 13.00 13.20 13.42 13.60 "
            "14.00 14.10 14.20 14.22 14.23 14.40 14.42").split()
# Versions that do not exist: all of them must end up in the switch's default.
UNKNOWN = (0x00010000, 0x00990000, 0x0fff0000, 0x13370000, 0x99990000)
ENOSYS = -78 & 0xffffffff
MAX_STEPS = 400


class Unusable(Exception):
    """The file cannot be checked."""


class Image:
    """Loadable segments of a 64-bit x86 ELF."""

    def __init__(self, data):
        if data[:6] != b"\x7fELF\x02\x01" or len(data) < 64:
            raise Unusable("not a 64-bit little-endian ELF file")
        if struct.unpack_from("<H", data, 18)[0] != 62:
            raise Unusable("not an x86-64 ELF file")
        phoff, phsize, phnum = struct.unpack_from("<Q", data, 32)[0], *struct.unpack_from("<HH", data, 54)
        self.segments = []
        for i in range(phnum):
            if phsize < 56 or phoff + (i + 1) * phsize > len(data):
                raise Unusable("truncated program headers")
            kind, flags, offset, vaddr, _, filesz = struct.unpack_from("<IIQQQQ", data, phoff + i * phsize)
            if kind == 1:
                if offset + filesz > len(data):
                    raise Unusable("truncated segment")
                self.segments.append((vaddr, data[offset:offset + filesz], flags & 1))

    def read(self, addr, size):
        for vaddr, data, _ in self.segments:
            if vaddr <= addr and addr + size <= vaddr + len(data):
                return data[addr - vaddr:addr - vaddr + size]
        return None


class Stop(Exception):
    """An instruction the walk does not follow: the dispatch is over."""


def signed(value, bits):
    return value - (1 << bits) if value >> (bits - 1) & 1 else value


class Walk:
    """Executes the few register instructions compilers use to dispatch a switch.

    Registers hold a number or None (unknown). Anything else (stores, calls,
    loads from memory that is not in the file, returns) ends the walk. `target`
    is then the first instruction after the last branch, which identifies the
    case the value was sent to."""

    def __init__(self, image, start, reg, value):
        self.image, self.pc, self.target = image, start, start
        self.regs = [None] * 16
        self.regs[reg] = value
        self.flags = None
        try:
            for _ in range(MAX_STEPS):
                self.step()
        except Stop:
            return
        raise Unusable("the firmware switch does not end")

    def fetch(self, size, sign=False):
        data = self.image.read(self.pc, size)
        if data is None:
            raise Stop
        self.pc += size
        return int.from_bytes(data, "little", signed=sign)

    def jump(self, addr):
        self.pc = self.target = addr & (1 << 64) - 1

    def modrm(self, rex, imm_size=0):
        """-> (reg field, register number or None, address or None)."""
        byte = self.fetch(1)
        mod, reg, rm = byte >> 6, byte >> 3 & 7 | (rex & 4) << 1, byte & 7
        if mod == 3:
            return reg, rm | (rex & 1) << 3, None
        parts, relative = [], False
        if rm == 4:
            sib = self.fetch(1)
            index, base = sib >> 3 & 7 | (rex & 2) << 2, sib & 7
            if index != 4:
                parts.append((self.regs[index], 1 << (sib >> 6)))
            if base == 5 and mod == 0:
                disp = self.fetch(4, True)
            else:
                parts.append((self.regs[base | (rex & 1) << 3], 1))
                disp = self.fetch(mod if mod == 1 else 4, True) if mod else 0
        elif rm == 5 and mod == 0:
            disp, relative = self.fetch(4, True), True
        else:
            parts.append((self.regs[rm | (rex & 1) << 3], 1))
            disp = self.fetch(1 if mod == 1 else 4, True) if mod else 0
        if any(value is None for value, _ in parts):
            return reg, None, None
        if relative:
            disp += self.pc + imm_size
        return reg, None, (sum(value * scale for value, scale in parts) + disp) & (1 << 64) - 1

    def value(self, reg, addr, bits):
        """Operand of a decoded r/m; None when unknown."""
        if reg is not None:
            known = self.regs[reg]
            return None if known is None else known & (1 << bits) - 1
        data = self.image.read(addr, bits // 8) if addr is not None else None
        if data is None:
            raise Stop
        return int.from_bytes(data, "little")

    def alu(self, op, a, b, bits):
        """x86 group 1 operation; sets flags. -> result, None when unknown."""
        if a is None or b is None or op in (2, 3):
            self.flags = None
            return None
        mask = (1 << bits) - 1
        b &= mask
        if op == 0:
            result, carry = a + b & mask, a + b > mask
            overflow = signed(a, bits) + signed(b, bits) != signed(result, bits)
        elif op in (5, 7):
            result, carry = a - b & mask, a < b
            overflow = signed(a, bits) - signed(b, bits) != signed(result, bits)
        else:
            result, carry, overflow = {1: a | b, 4: a & b, 6: a ^ b}[op], False, False
        self.flags = (carry, result == 0, bool(result >> (bits - 1)), overflow)
        return result

    def condition(self, code):
        if self.flags is None or code >> 1 == 5:
            raise Stop
        carry, zero, sign, overflow = self.flags
        if None in (zero, sign, overflow) and code >> 1 != 1:   # after bt only the carry is known
            raise Stop
        met = (overflow, carry, zero, carry or zero, sign, None, sign != overflow, zero or sign != overflow)[code >> 1]
        return met != bool(code & 1)

    def step(self):
        rex, narrow = 0, False
        op = self.fetch(1)
        while op in (0x2e, 0x3e, 0x66, 0x67):
            narrow |= op == 0x66
            op = self.fetch(1)
        if op >> 4 == 4:
            rex, op = op & 15, self.fetch(1)
        bits = 64 if rex & 8 else 32
        if op == 0x90:
            return
        if op == 0x0f:
            op = 0x0f00 | self.fetch(1)
            # nop with an operand, or a case's constants loaded early into an SSE register
            if op in (0x0f1f, 0x0f10, 0x0f28, 0x0f6f):
                self.modrm(rex)
                return
        if narrow:                                              # 16-bit: compares with a constant only
            if op == 0x3d:
                self.alu(7, self.value(0, None, 16), self.fetch(2, True), 16)
            elif op in (0x81, 0x83):
                size = 2 if op == 0x81 else 1
                field, reg, addr = self.modrm(rex, size)
                if field & 7 != 7:
                    raise Stop
                self.alu(7, self.value(reg, addr, 16), self.fetch(size, True), 16)
            else:
                raise Stop
            return
        if op >> 4 == 7 or op >> 4 == 0x0f8:                    # jcc
            offset = self.fetch(1 if op < 256 else 4, True)
            self.jump(self.pc + offset if self.condition(op & 15) else self.pc)
        elif op in (0xeb, 0xe9):                                # jmp
            offset = self.fetch(1 if op == 0xeb else 4, True)
            self.jump(self.pc + offset)
        elif op == 0xff:                                        # jmp through a register or table
            kind, reg, addr = self.modrm(rex)
            target = self.value(reg, addr, 64) if kind & 7 == 4 else None
            if target is None:
                raise Stop
            self.jump(target)
        elif op < 0x40 and op & 7 == 5:                         # op eax, imm32
            self.write(0, self.alu(op >> 3, self.value(0, None, bits), self.fetch(4, True), bits), op >> 3 != 7)
        elif op < 0x40 and op & 7 in (1, 3):                    # op r/m, r and op r, r/m
            field, reg, addr = self.modrm(rex)
            left, right = self.value(reg, addr, bits), self.value(field, None, bits)
            into = reg
            if op & 2:
                left, right, into = right, left, field
            same = op >> 3 in (5, 6) and reg == field           # xor/sub reg,reg is zero whatever it held
            self.write(into, self.alu(op >> 3, 0 if same else left, 0 if same else right, bits), op >> 3 != 7)
        elif op in (0x81, 0x83):                                # op r/m, imm
            size = 4 if op == 0x81 else 1
            field, reg, addr = self.modrm(rex, size)
            result = self.alu(field & 7, self.value(reg, addr, bits), self.fetch(size, True), bits)
            self.write(reg, result, field & 7 != 7)
        elif op == 0x85:                                        # test
            field, reg, addr = self.modrm(rex)
            self.alu(4, self.value(reg, addr, bits), self.value(field, None, bits), bits)
        elif op == 0x89:                                        # mov r/m, r
            field, reg, addr = self.modrm(rex)
            self.write(reg, self.value(field, None, bits))
        elif op == 0x8b:                                        # mov r, r/m
            field, reg, addr = self.modrm(rex)
            self.write(field, self.value(reg, addr, bits))
        elif op == 0x8d:                                        # lea
            field, reg, addr = self.modrm(rex)
            self.write(field, None if addr is None else addr & (1 << bits) - 1)
        elif op == 0x63 and bits == 64:                         # movslq
            field, reg, addr = self.modrm(rex)
            value = self.value(reg, addr, 32)
            self.write(field, None if value is None else signed(value, 32) & (1 << 64) - 1)
        elif op in (0x0fb6, 0x0fb7) and (op == 0x0fb7 or rex):  # movzx; without REX a byte may be ah..bh
            field, reg, addr = self.modrm(rex)
            self.write(field, self.value(reg, addr, 8 if op == 0x0fb6 else 16))
        elif op >> 3 == 0x17:                                   # mov r, imm
            self.write(op & 7 | (rex & 1) << 3, self.fetch(bits // 8))
        elif op == 0xc7:                                        # mov r/m, imm
            field, reg, addr = self.modrm(rex, 4)
            self.write(reg, self.fetch(4, True) & (1 << bits) - 1)
        elif op in (0xc1, 0xd1):                                # rotate and shift by a constant
            size = int(op == 0xc1)
            field, reg, addr = self.modrm(rex, size)
            count = (self.fetch(1) if size else 1) & bits - 1
            self.write(reg, self.shift(field & 7, self.value(reg, addr, bits), count, bits))
        elif op in (0x0fa3, 0x0fba):                            # bt
            field, reg, addr = self.modrm(rex, int(op == 0x0fba))
            if op == 0x0fba and field & 7 != 4 or reg is None:
                raise Stop
            index = self.fetch(1) if op == 0x0fba else self.value(field, None, bits)
            value = self.value(reg, None, bits)
            known = index is not None and value is not None
            self.flags = (bool(value >> index % bits & 1), None, None, None) if known else None
        else:
            raise Stop

    def shift(self, op, a, count, bits):
        self.flags = None
        if a is None or op not in (0, 1, 4, 5, 7):
            return None
        mask = (1 << bits) - 1
        if op == 1:                                             # ror is rol the other way round
            op, count = 0, -count % bits
        if op == 0:
            return (a << count | a >> (bits - count)) & mask
        return {4: a << count, 5: a >> count, 7: signed(a, bits) >> count}[op] & mask

    def write(self, reg, value, keep=True):
        if not keep:
            return
        if reg is None:                                         # a store: the case has begun
            raise Stop
        self.regs[reg] = value


def find_switches(image):
    """[(start address, register holding the version, default target)] of each __kernel_init().

    Looks at every `and reg, 0xffff0000`, and at every `mov reg, -ENOSYS` in case the
    compiler folded that mask into the load. Without the mask there is less to go by,
    so then a firmware every SDK knows must also be told apart from the default."""
    found = {}

    def consider(start, reg, need_known):
        walks = [Walk(image, start, reg, value) for value in UNKNOWN]
        default = walks[0].target
        if default == start or any(walk.target != default for walk in walks):
            return
        if not all(any(value is not None and value & 0xffffffff == ENOSYS for value in walk.regs) for walk in walks):
            return
        if not need_known or Walk(image, start, reg, 0x09000000).target != default:
            found.setdefault(default, (start, reg, default))

    for vaddr, data, executable in image.segments:
        if not executable:
            continue
        for match in re.finditer(rb"(?=(\x25|\x41?\x81[\xe0-\xe7])\x00\x00\xff\xff)", data):
            code = match.group(1)
            if code[0] == 0x81 and data[match.start() - 1:match.start()] == b"\x41":
                continue                                        # matched with its prefix already
            consider(vaddr + match.start(), 0 if code[0] == 0x25 else code[-1] & 7 | (8 if code[0] == 0x41 else 0), False)
        for match in re.finditer(rb"\x41?[\xb8-\xbf]" + struct.pack("<I", ENOSYS), data):
            for reg in range(16):
                consider(vaddr + match.start(), reg, True)
    return list(found.values())


def parse_version(text):
    if not re.fullmatch(r"\d{1,2}\.\d\d", text):
        raise Unusable(f"{text!r} is not a firmware version such as 14.23")
    return int(text.replace(".", ""), 16) << 16


def check(data, versions):
    """-> (missing versions, all versions the ELF starts on)."""
    wanted = {version: parse_version(version) for version in versions}
    image = Image(data)
    switches = find_switches(image)
    if not switches:
        raise Unusable("no PS5 Payload SDK startup code found (or this check no longer understands it)")

    def known(value):
        return all(Walk(image, start, reg, value).target != default for start, reg, default in switches)

    every = [f"{major}.{minor:02d}" for major in range(1, 21) for minor in range(100)]
    return [v for v in versions if not known(wanted[v])], [v for v in every if known(parse_version(v))]


def main(argv):
    if len(argv) < 2 or argv[1].startswith("-"):
        print(__doc__.strip(), file=sys.stderr)
        return 2
    path, versions = argv[1], argv[2:] or REQUIRED
    try:
        with open(path, "rb") as file:
            missing, supported = check(file.read(), versions)
    except (OSError, Unusable) as error:
        print(f"{path}: {error}", file=sys.stderr)
        return 2
    print(f"{path}: starts on firmware {' '.join(supported) or '(none)'}", flush=True)
    if missing:
        print(f"{path}: does NOT start on required firmware {' '.join(missing)}.\n"
              "Build it with a PS5 Payload SDK that supports them (PS5_PAYLOAD_SDK_COMMIT in Dockerfile.sdk).", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
