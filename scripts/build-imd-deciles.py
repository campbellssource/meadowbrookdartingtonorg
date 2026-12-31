#!/usr/bin/env python3
"""Build src/data/imd2025-deciles.json: LSOA (2021) code -> IMD 2025 decile.

Source: MHCLG, English indices of deprivation 2025, "File 1: Index of Multiple
Deprivation" (xlsx), https://www.gov.uk/government/statistics/english-indices-of-deprivation-2025

    pip install openpyxl
    python3 scripts/build-imd-deciles.py File_1_IoD2025_Index_of_Multiple_Deprivation.xlsx

Used by the community survey (src/lib/pool-survey/area.ts). Re-run when the
indices are next published.
"""
import json
import sys

import openpyxl

wb = openpyxl.load_workbook(sys.argv[1], read_only=True)
ws = wb['IMD25']
header = next(ws.iter_rows(max_row=1, values_only=True))
assert header[0].startswith('LSOA code (2021)') and 'Decile' in header[5], header
deciles = {r[0]: int(r[5]) for r in ws.iter_rows(min_row=2, values_only=True) if r[0]}
assert len(deciles) > 33000, len(deciles)
with open('src/data/imd2025-deciles.json', 'w') as f:
    json.dump(deciles, f, separators=(',', ':'))
print(f'{len(deciles)} LSOAs written')
