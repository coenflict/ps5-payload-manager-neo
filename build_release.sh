#!/bin/bash
# Payload Manager - Versioned Build Script

# 1. Extract version from include/pldmgr.h
VERSION=$(grep '#define MENU_VERSION' include/pldmgr.h | awk '{print $3}' | tr -d '"' | tr -d '\r')

if [ -z "$VERSION" ]; then
    echo "Error: Could not find MENU_VERSION in include/pldmgr.h"
    exit 1
fi

OUTPUT_ELF="pldmgr_v${VERSION}.elf"
IMAGE_NAME="${SDK_IMAGE:-ps5-payload-sdk-pldmgr}"

# Runs a build step quietly, but shows the end of its output when it fails.
BUILD_LOG=$(mktemp "${TMPDIR:-/tmp}/pldmgr-build.XXXXXX")
trap 'rm -f "$BUILD_LOG"' EXIT
quiet() {
    "$@" > "$BUILD_LOG" 2>&1 || { tail -n 40 "$BUILD_LOG"; return 1; }
}

echo "--- Building Payload Manager Neo v$VERSION (update channel: ${PLDMGR_UPDATE_REPO:-default}) ---"

# 2. Build React Frontend (on Host)
echo "[1/3] Building React Frontend..."
quiet make frontend-build
if [ $? -ne 0 ]; then
    echo "      !!! Frontend build FAILED!"
    exit 1
fi
echo "      Frontend build successful."

# 2b. Build the SDK image. Always, because an existing image may hold an older
# SDK than Dockerfile.sdk asks for; nothing is rebuilt when it is up to date.
# Set PS5_PAYLOAD_SDK_COMMIT to try another SDK commit.
echo "      Building or reusing Docker image $IMAGE_NAME... (the first time takes several minutes)"
quiet docker build --build-arg PS5_PAYLOAD_SDK_COMMIT -t "$IMAGE_NAME" -f Dockerfile.sdk .
if [ $? -ne 0 ]; then
    echo "      !!! Docker image build FAILED!"
    exit 1
fi

# 3. Build native ELF via Docker
echo "[2/3] Building native ELF via Docker..."
# PLDMGR_UPDATE_REPO (owner/repo) selects the self-update channel; empty keeps
# the default from include/pldmgr.h.
# The build ends with tools/check_firmware_support.py.
quiet docker run --rm -v "$(pwd)":/src -w /src "$IMAGE_NAME" make clean all PLDMGR_UPDATE_REPO="${PLDMGR_UPDATE_REPO:-}"

if [ $? -ne 0 ]; then
    echo "      !!! ELF build FAILED!"
    exit 1
fi
echo "      ELF build successful."

# 4. Rename output
if [ -f "pldmgr.elf" ]; then
    mv pldmgr.elf "$OUTPUT_ELF"
    echo "[3/3] Created versioned binary: $OUTPUT_ELF"
    echo "--- Build Complete! ---"
else
    echo "      !!! pldmgr.elf not found after build!"
    exit 1
fi
