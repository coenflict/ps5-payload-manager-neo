#!/usr/bin/env python3
"""Firmware range parsing, matching and sensitive-payload detection."""
import os, shlex, subprocess, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
flags = shlex.split(os.environ.get("HOST_CC", "clang")) + ["-std=c11", "-D_DEFAULT_SOURCE", "-g", "-O1", "-Wall", "-Wextra",
         "-Werror", "-Iinclude", "-fsanitize=address,undefined", "-fno-omit-frame-pointer"]
with tempfile.TemporaryDirectory(prefix="pldmgr-firmware-") as tmp:
    binary = Path(tmp) / "firmware_tests"
    subprocess.run(flags + ["src/firmware.c", "tests/firmware_driver.c", "-o", str(binary)], cwd=ROOT, check=True)
    subprocess.run([str(binary)], check=True)
