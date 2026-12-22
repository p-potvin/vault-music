#!/usr/bin/env bash
set -euo pipefail

# Package the unsigned VaultMusic.app into an IPA (Payload/VaultMusic.app, zipped), for Sideloadly / AltStore.
# Usage: ./package-unsigned-ipa.sh [build_dir] [output_ipa]

BUILD_DIR="${1:-build/Release-iphoneos}"
OUTPUT_IPA="${2:-build/VaultMusic-unsigned.ipa}"

APP_PATH="${BUILD_DIR}/VaultMusic.app"

if [ ! -d "${APP_PATH}" ]; then
  echo "Error: ${APP_PATH} not found. Run xcodebuild first."
  exit 1
fi

WORK_DIR="$(mktemp -d)"
PAYLOAD_DIR="${WORK_DIR}/Payload"
mkdir -p "${PAYLOAD_DIR}"

echo "Copying ${APP_PATH} into Payload..."
cp -R "${APP_PATH}" "${PAYLOAD_DIR}/"

mkdir -p "$(dirname "${OUTPUT_IPA}")"
OUTPUT_PATH="$(cd "$(dirname "${OUTPUT_IPA}")" && pwd)/$(basename "${OUTPUT_IPA}")"
rm -f "${OUTPUT_PATH}"

echo "Creating unsigned IPA archive at ${OUTPUT_PATH}..."
(cd "${WORK_DIR}" && zip -qr -9 "${OUTPUT_PATH}" Payload)

rm -rf "${WORK_DIR}"

echo "Successfully packaged: ${OUTPUT_PATH}"
