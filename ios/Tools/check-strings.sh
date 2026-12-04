#!/bin/bash
# Every string an app shows must be in its Localizable.xcstrings with a French translation: Versant/ for the iPhone
# app, Watch/ for the watch app. Run after ./Tools/dev.sh build (and ./Tools/dev.sh watch for the watch app): it reads
# the strings the compiler extracted from the last build.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
python3 - "$(./Tools/dev.sh derived)" "${VS_CONFIG:-Debug}" <<'PY'
import glob, json, sys
built, config = sys.argv[1], sys.argv[2]
failed = False
# Each app from the build dev.sh makes of it. The configuration dev.sh just built: an older build of the other one
# still holds the strings it had.
for target, platform, folder in (('Versant', 'iphonesimulator', 'Versant'), ('VersantWatch', 'watchsimulator', 'Watch')):
    found = set()
    for path in glob.glob(f"{built}/Build/Intermediates.noindex/Versant.build/{config}-{platform}/{target}.build/**/*.stringsdata", recursive=True):
        for table, entries in json.load(open(path)).get('tables', {}).items():
            if table == 'Localizable': found.update(e['key'] for e in entries)  # InfoPlist has its own catalog
    if not found:
        if target == 'Versant': sys.exit('no extracted strings: run ./Tools/dev.sh build first')
        print(f'{target}: not built (./Tools/dev.sh watch), not checked')
        continue
    catalog = json.load(open(f'{folder}/Localizable.xcstrings'))['strings']
    missing = sorted(k for k in found if 'fr' not in catalog.get(k, {}).get('localizations', {}))
    unused = sorted(k for k in catalog if k not in found)
    for k in missing: print(f'{target}: missing in French:', repr(k))
    for k in unused: print(f'{target}: no longer in the code:', repr(k))
    print(f'{target}: {len(found)} strings, {len(missing)} missing, {len(unused)} unused')
    failed = failed or bool(missing)
sys.exit(1 if failed else 0)
PY
