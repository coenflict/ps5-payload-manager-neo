#!/usr/bin/env python3
"""tools/check_firmware_support.py against hand-made and compiler-made firmware switches."""
import os, platform, shlex, struct, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
sys.dont_write_bytecode = True
import check_firmware_support as tool

BASE = 0x4000


def elf(code, vaddr=BASE):
    """Smallest ELF the tool accepts: one executable segment."""
    header = b"\x7fELF\x02\x01\x01" + bytes(9) + struct.pack("<HHIQQQIHHHHHH", 3, 62, 1, vaddr, 64, 0, 0, 64, 56, 1, 0, 0, 0)
    return header + struct.pack("<IIQQQQQQ", 1, 7, 120, vaddr, vaddr, len(code), len(code), 0x4000) + code


def i32(value):
    return struct.pack("<I", value & 0xffffffff)


def unusable(data, versions=("14.23",)):
    try:
        tool.check(data, versions)
    except tool.Unusable:
        return True
    return False


AND_R14, ENOSYS_EBX = b"\x41\x81\xe6" + i32(0xffff0000), b"\xbb" + i32(-78)
STORE, RET = b"\x48\x89\x0a", b"\xc3"


def compare_chain(versions, enosys=ENOSYS_EBX):
    """and r14d,mask; mov ebx,-78; { cmp r14d,version; je case }...; ret; case: store; ret"""
    code = AND_R14 + enosys
    for i, version in enumerate(versions):
        code += b"\x41\x81\xfe" + i32(tool.parse_version(version)) + b"\x0f\x84" + i32((len(versions) - i - 1) * 13 + 1)
    return code + RET + STORE + RET


# A plain compare chain, and an unrelated compare that must not count as support.
missing, supported = tool.check(elf(compare_chain(["9.00", "14.23"])), ["9.00", "14.23", "14.40"])
assert missing == ["14.40"] and supported == ["9.00", "14.23"], (missing, supported)
decoy = b"\x41\x81\xfe" + i32(0x14400000) + b"\x74\x01" + RET + RET
assert tool.check(elf(decoy + compare_chain(["14.23"]) + decoy), ["14.40"])[0] == ["14.40"]
# With two copies of the startup code both have to know the version.
assert tool.check(elf(compare_chain(["14.23", "14.40"]) + compare_chain(["14.23"])), ["14.23", "14.40"])[0] == ["14.40"]
# The default must return -ENOSYS; another switch on a masked value is not the startup code.
assert unusable(elf(compare_chain(["14.23"], b"\xbb" + i32(-1))))

# Range subtraction with a jump table: 14.00-14.03, of which 14.02 goes to the default.
prefix = AND_R14 + ENOSYS_EBX + b"\x41\x81\xc6" + i32(-0x14000000) + b"\x41\xc1\xee\x10" + b"\x41\x83\xfe\x03"
# ja default; lea rax,[rip+table]; movslq rcx,[rax+r14*4]; add rcx,rax; jmp rcx; default: ret; case: store; ret
tail = b"\x77\x10" + b"\x48\x8d\x05" + i32(9 + 5) + b"\x4a\x63\x0c\xb0" + b"\x48\x01\xc1" + b"\xff\xe1" + RET + STORE + RET
body = prefix + tail
table, default, case = len(body), len(body) - 5, len(body) - 4
body += b"".join(i32((default if i == 2 else case) - table) for i in range(4))
missing, supported = tool.check(elf(body), ["14.00", "14.02", "14.03", "14.04"])
assert missing == ["14.02", "14.04"] and supported == ["14.00", "14.01", "14.03"], (missing, supported)

# Anything that cannot be judged is an error, never a pass.
good = elf(compare_chain(["14.23"]))
for bad in (b"", b"hello", good[:40], good[:100], good[:-1], elf(b""), elf(RET * 64), elf(AND_R14), elf(AND_R14 + ENOSYS_EBX + b"\xeb\xfe"),
            good[:18] + struct.pack("<H", 183) + good[20:]):
    assert unusable(bad), bad[:80]
for bad in ("14", "14.2", "x", "14.230", "-1.00"):
    assert unusable(good, [bad]), bad

# What the actual compiler makes of the SDK's code, sparse as it is there and dense
# enough for a jump table.
SOURCE = """
int out[2]; extern int syscall_stub(unsigned int **param);
static unsigned int version(void) {      /* 0 or a value from memory, like kernel_get_fw_version() */
  unsigned int *param = 0;
  if(syscall_stub(&param)) return 0;
  if(!param) return 0;
  return param[5];
}
int kernel_init(void) {
  unsigned int raw = version(), firmware;
  if(OPAQUE_VERSION) __asm__("" : "+r"(raw));
  firmware = raw & 0xffff0000;
  if(OPAQUE_MASKED) __asm__("" : "+r"(firmware));
  switch(firmware) {
  %s out[0] = 0x1234; out[1] = 0x99; break;
  %s out[0] = 0x4321; out[1] = 0x77; break;
  %s out[0] = 0x5678; out[1] = 0x55; break;
  default: return -78;
  }
  out[1] += 3;
  return 0;
}
"""
groups = [["1.00", "1.01", "3.00", "4.03"], ["7.61", "9.00", "13.60"], ["14.00", "14.10", "14.23", "14.42"]]
dense = [[f"14.{minor:02d}" for minor in range(first, 40, 3)] for first in range(3)]
# As the SDK compiles today (separate `and`), with the mask folded into the load, and
# a dense one. In the last the mask could be folded into the range subtraction, after
# which the tool finds nothing and fails the build; keep it, to test the table itself.
VARIANTS = (("masked", groups, 1, 0), ("folded", groups, 0, 0), ("dense", dense, 1, 1))
compiler = shlex.split(os.environ.get("HOST_CC", "clang"))      # the SDK only builds with clang
clang = b"clang" in subprocess.run(compiler + ["--version"], capture_output=True).stdout
if clang and sys.platform.startswith("linux") and platform.machine() == "x86_64":
    with tempfile.TemporaryDirectory(prefix="pldmgr-firmware-support-") as tmp:
        for name, cases, opaque_version, opaque_masked in VARIANTS:
            source, output = Path(tmp) / f"{name}.c", Path(tmp) / f"{name}.elf"
            source.write_text(SOURCE % tuple(" ".join(f"case {tool.parse_version(v):#x}:" for v in g) for g in cases))
            expected = sorted((v for g in cases for v in g), key=tool.parse_version)
            for level in ("-O1", "-Os", "-O2"):
                subprocess.run(compiler + [level, f"-DOPAQUE_VERSION={opaque_version}", f"-DOPAQUE_MASKED={opaque_masked}", "-ffreestanding",
                                           "-fPIC", "-fno-stack-protector", "-fvisibility=hidden", "-nostdlib", "-shared",
                                           str(source), "-o", str(output)], check=True)
                missing, supported = tool.check(output.read_bytes(), expected + ["14.99"])
                assert missing == ["14.99"] and supported == expected, (name, level, missing, supported)
        # Command line, exit codes included.
        command = [sys.executable, str(ROOT / "tools/check_firmware_support.py"), str(output)]
        for arguments, status in ((expected, 0), (["14.99"], 1), (["nonsense"], 2), ([], 1)):
            run = subprocess.run(command + arguments, capture_output=True, text=True)
            assert run.returncode == status, (arguments, run)
else:
    print("firmware support: compiler cases need clang on x86-64 Linux, skipped")
print("Firmware support check: all scenarios passed")
