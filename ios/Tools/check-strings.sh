#!/bin/bash
# Every string the app shows must be in Versant/Localizable.xcstrings with a French translation.
# Run after ./Tools/dev.sh build: it reads the strings the compiler extracted from the last build.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
python3 - "$(./Tools/dev.sh derived)" "${VS_CONFIG:-Debug}" <<'PY'
import glob, json, sys
found = set()
# The configuration dev.sh just built: an older build of the other one still holds the strings it had.
for path in glob.glob(f"{sys.argv[1]}/Build/Intermediates.noindex/Versant.build/{sys.argv[2]}-iphonesimulator/**/*.stringsdata", recursive=True):
    for table, entries in json.load(open(path)).get('tables', {}).items():
        if table == 'Localizable': found.update(e['key'] for e in entries)  # InfoPlist has its own catalog
catalog = json.load(open('Versant/Localizable.xcstrings'))['strings']
missing = sorted(k for k in found if 'fr' not in catalog.get(k, {}).get('localizations', {}))
unused = sorted(k for k in catalog if k not in found)
for k in missing: print('missing in French:', repr(k))
for k in unused: print('no longer in the code:', repr(k))
if not found: sys.exit('no extracted strings: run ./Tools/dev.sh build first')
print(f'{len(found)} strings, {len(missing)} missing, {len(unused)} unused')
sys.exit(1 if missing else 0)
PY
