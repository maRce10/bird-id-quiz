#!/usr/bin/env bash
# Builds the installable packages into dist/:
#   bird_id_quiz-<version>.zip  (Chrome / Edge / Brave: unzip, then Load unpacked)
#   bird_id_quiz-<version>.xpi  (Firefox, Android Firefox Nightly)
# Needs Node.js (npx). The version comes from manifest.json.
set -euo pipefail
cd "$(dirname "$0")"
v=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
npx --yes web-ext@8.3.0 build --source-dir . --artifacts-dir dist --overwrite-dest \
  --ignore-files README.md build.sh "dist/**" dist
cp "dist/bird_id_quiz-$v.zip" "dist/bird_id_quiz-$v.xpi"
echo "Built dist/bird_id_quiz-$v.zip and .xpi"
