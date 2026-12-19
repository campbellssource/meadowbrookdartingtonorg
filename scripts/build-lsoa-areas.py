#!/usr/bin/env python3
"""Build public/data/lsoa-south-devon.geojson: approximate LSOA (2021) shapes for
the area around Meadowbrook, for the community survey's results map.

ONS publishes LSOA boundaries, but this is built from the postcode file we
already use, so it needs no extra download and stays small: every live
postcode is given the land nearest to it (a Voronoi cell, capped at 1.5 km so
moor and sea are left empty), and the cells are merged by LSOA. Edges are
approximate (good to a street or field at town scale), which is plenty for
shading areas by response count.

Input: an extract of the ONS National Statistics Postcode Lookup with columns
pcds,doterm,lat,long,lsoa21cd (made from the full NSPL CSV with, e.g.
  awk -F, 'NR==1 || $3 ~ /^(TQ|PL|EX)/ {print $3","$5","$29","$30","$22}' NSPL.csv > extract.csv
).
Each feature carries c = LSOA code and d = IMD 2025 decile (from
src/data/imd2025-deciles.json).

    pip install shapely scipy
    python3 scripts/build-lsoa-areas.py extract.csv
"""
import csv
import json
import math
import sys

import numpy as np
from scipy.spatial import Voronoi
from shapely.geometry import Point, Polygon, box, mapping
from shapely.ops import unary_union

CENTRE = (50.4449, -3.7091)   # Meadowbrook
KEEP_KM = 30                  # LSOAs with a postcode within this distance
WORK_KM = 42                  # postcodes used for the cells (wider, so edges are right)
CAP_M = 1500                  # largest distance a postcode "owns" land
SIMPLIFY_M = 25

KX = 111320 * math.cos(math.radians(CENTRE[0]))
KY = 110540
to_xy = lambda lat, lng: ((lng - CENTRE[1]) * KX, (lat - CENTRE[0]) * KY)
to_ll = lambda x, y: (round(CENTRE[1] + x / KX, 5), round(CENTRE[0] + y / KY, 5))

deciles = json.load(open('src/data/imd2025-deciles.json'))
pts, codes = [], []
for r in csv.DictReader(open(sys.argv[1], encoding='utf-8-sig')):
    if r.get('doterm') or not r.get('lat') or not r['lsoa21cd'].startswith('E01'):
        continue
    x, y = to_xy(float(r['lat']), float(r['long']))
    if math.hypot(x, y) <= WORK_KM * 1000:
        pts.append((x, y))
        codes.append(r['lsoa21cd'])
pts = np.array(pts) + np.random.default_rng(1).normal(0, 0.5, (len(pts), 2))  # split shared points
keep = {c for (x, y), c in zip(pts, codes) if math.hypot(x, y) <= KEEP_KM * 1000}

far = WORK_KM * 4000
vor = Voronoi(np.vstack([pts, [[-far, -far], [-far, far], [far, -far], [far, far]]]))
clip = box(-WORK_KM * 1000, -WORK_KM * 1000, WORK_KM * 1000, WORK_KM * 1000)
cells = {}
for i, code in enumerate(codes):
    if code not in keep:
        continue
    region = vor.regions[vor.point_region[i]]
    cell = Point(pts[i]).buffer(50) if (-1 in region or not region) else \
        Polygon(vor.vertices[region]).intersection(clip).intersection(Point(pts[i]).buffer(CAP_M))
    cells.setdefault(code, []).append(cell)

features = []
for code in sorted(cells):
    shape = unary_union(cells[code]).buffer(1).buffer(-1).simplify(SIMPLIFY_M)
    geo = mapping(shape)

    def conv(ring):
        return [list(to_ll(x, y)) for x, y in ring]
    if geo['type'] == 'Polygon':
        coords = [conv(r) for r in geo['coordinates']]
    else:
        coords = [[conv(r) for r in poly] for poly in geo['coordinates']]
    features.append({'type': 'Feature', 'properties': {'c': code, 'd': deciles.get(code)},
                     'geometry': {'type': geo['type'], 'coordinates': coords}})

with open('public/data/lsoa-south-devon.geojson', 'w') as f:
    json.dump({'type': 'FeatureCollection', 'features': features}, f, separators=(',', ':'))
print(f'{len(features)} LSOAs written')
