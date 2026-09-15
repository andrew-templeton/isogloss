#!/usr/bin/env python3
"""Render assets/definition-pivot.svg from bench/results/boundary-mapping.json.

The question this answers is not "is the definition pivot better on average" -
the arm chart already reports that. It is "where does it help", because the
answer turns out to be heterogeneous enough that the pooled number hides it.

Left: per register-pair block, top-1 retrieval with the source term as the query
versus with the concept's definition as the query, on the leakage-clean subset
(queries whose definition shares no content stem with the target term). Blocks
are ordered by how well the raw term already does, which is the whole point:
the gain is concentrated where the raw surface forms are least alike, and the
one block where raw retrieval is already strongest is the one block the pivot
makes worse.

Right: the pooled clean-subset deltas with bootstrap intervals, both statistics,
so the ceiling compression on top-3 is visible rather than argued.
"""

import json
import pathlib
import random

import vl_convert

ROOT = pathlib.Path(__file__).resolve().parent
results = json.loads((ROOT / "results" / "boundary-mapping.json").read_text())

rows = results["rows"]
clean = [r for r in rows if not r["defOverlapB"]]

BLOCK_LABELS = {
    "lawyer-scientist": "lawyer / scientist",
    "exec-mleng": "exec / ML engineer",
    "structeng-swarch": "structural eng / software architect",
    "clinician-statistician": "clinician / statistician",
}
RAW = "source term as query"
DEF = "definition as query"


def topk(rs, arm, k):
    return sum(1 for r in rs if r["ranks"][arm] <= k) / len(rs) if rs else 0.0


by_block = {}
for r in clean:
    by_block.setdefault(r["blockId"], []).append(r)

# Order by how well the raw term already retrieves: the finding is the slope's
# dependence on that starting point.
order = sorted(by_block, key=lambda b: topk(by_block[b], "rawNN", 1))
labels = [f"{BLOCK_LABELS[b]}  (n={len(by_block[b])})" for b in order]

slope, links = [], []
for b in order:
    arr = by_block[b]
    raw, dfn = topk(arr, "rawNN", 1), topk(arr, "definitionQuery", 1)
    label = f"{BLOCK_LABELS[b]}  (n={len(arr)})"
    slope += [
        {"block": label, "arm": RAW, "top1": raw, "n": len(arr)},
        {"block": label, "arm": DEF, "top1": dfn, "n": len(arr)},
    ]
    links.append({"block": label, "lo": min(raw, dfn), "hi": max(raw, dfn), "up": dfn > raw})

# Paired stratified bootstrap on both statistics. Seeded, so the asset is
# reproducible. The k=1 interval is POST-HOC - the pre-registered CI was on k=3,
# and k=1 was looked at only after k=3 turned out to be ceiling-compressed - so it
# is drawn dashed rather than quietly presented as the headline.
def delta_ci(k, seed, reps=20000):
    rand = random.Random(seed)
    stats = []
    groups = list(by_block.values())
    for _ in range(reps):
        s = []
        for arr in groups:
            s += [rand.choice(arr) for _ in arr]
        stats.append(topk(s, "definitionQuery", k) - topk(s, "rawNN", k))
    stats.sort()
    return stats[int(reps * 0.025)], stats[int(reps * 0.975)]


deltas = []
for k, seed, pre in ((1, 0xDEF123, False), (3, 0xDEF124, True)):
    lo, hi = delta_ci(k, seed)
    deltas.append(
        {
            "stat": f"top-{k} accuracy",
            "delta": topk(clean, "definitionQuery", k) - topk(clean, "rawNN", k),
            "lo": lo,
            "hi": hi,
            "preRegistered": pre,
            "headroom": 1.0 - topk(clean, "rawNN", k),
        }
    )

ZINC950, ZINC100, ZINC400, ZINC600 = "#09090b", "#f4f4f5", "#a1a1aa", "#52525b"
EMERALD, SKY, AMBER = "#34d399", "#38bdf8", "#fbbf24"

axis = {
    "labelColor": ZINC400,
    "titleColor": ZINC400,
    "gridColor": "#27272a",
    "domainColor": ZINC600,
    "tickColor": ZINC600,
    "labelFontSize": 12,
    "titleFontSize": 12,
    "labelLimit": 300,
}

left = {
    "title": {
        "text": "The gain is concentrated where the raw terms are least alike",
        "subtitle": "top-1 retrieval per register pair, leakage-clean queries only",
        "anchor": "start",
        "color": ZINC100,
        "fontSize": 14,
        "subtitleColor": ZINC400,
        "subtitleFontSize": 11,
    },
    "width": 300,
    "height": 190,
    "layer": [
        {
            "data": {"values": links},
            "mark": {"type": "rule", "strokeWidth": 2},
            "encoding": {
                "y": {"field": "block", "type": "nominal", "title": None, "scale": {"domain": labels}},
                "x": {
                    "field": "lo",
                    "type": "quantitative",
                    "title": "top-1 accuracy",
                    "scale": {"domain": [0, 1]},
                },
                "x2": {"field": "hi"},
                "color": {
                    "field": "up",
                    "type": "nominal",
                    "legend": None,
                    "scale": {"domain": [True, False], "range": [EMERALD, AMBER]},
                },
            },
        },
        {
            "data": {"values": slope},
            "mark": {"type": "point", "filled": True, "size": 130, "stroke": ZINC950, "strokeWidth": 1.5},
            "encoding": {
                "y": {"field": "block", "type": "nominal", "title": None, "scale": {"domain": labels}},
                "x": {"field": "top1", "type": "quantitative", "scale": {"domain": [0, 1]}},
                "shape": {
                    "field": "arm",
                    "type": "nominal",
                    "scale": {"domain": [RAW, DEF], "range": ["circle", "triangle-right"]},
                    "title": None,
                },
                "color": {"value": ZINC100},
                "tooltip": [
                    {"field": "block", "type": "nominal"},
                    {"field": "arm", "type": "nominal"},
                    {"field": "top1", "type": "quantitative", "format": ".3f"},
                    {"field": "n", "type": "quantitative", "title": "clean queries"},
                ],
            },
        },
    ],
}

right = {
    "title": {
        "text": "Pooled clean-subset delta",
        "subtitle": ["definition minus source term, 95% bootstrap.", "Solid = pre-registered statistic, dashed = chosen after the fact."],
        "anchor": "start",
        "color": ZINC100,
        "fontSize": 14,
        "subtitleColor": ZINC400,
        "subtitleFontSize": 11,
    },
    "width": 230,
    "height": 190,
    "layer": [
        {
            "data": {"values": [{"x": 0}]},
            "mark": {"type": "rule", "color": ZINC600, "strokeWidth": 1.5, "strokeDash": [4, 4]},
            "encoding": {"x": {"field": "x", "type": "quantitative"}},
        },
        {
            # Pre-registered statistic: solid.
            "data": {"values": [d for d in deltas if d["preRegistered"]]},
            "mark": {"type": "rule", "strokeWidth": 2.5, "color": SKY},
            "encoding": {
                "y": {"field": "stat", "type": "nominal", "title": None, "scale": {"domain": [d["stat"] for d in deltas]}},
                "x": {
                    "field": "lo",
                    "type": "quantitative",
                    "title": "change in accuracy",
                    "scale": {"domain": [-0.15, 0.4]},
                },
                "x2": {"field": "hi"},
            },
        },
        {
            # Post-hoc statistic: dashed, because top-1 was chosen after seeing
            # that top-3 is ceiling-compressed on this corpus. Same arithmetic,
            # weaker standing, and the reader should be able to see which is which.
            "data": {"values": [d for d in deltas if not d["preRegistered"]]},
            "mark": {"type": "rule", "strokeWidth": 2.5, "color": SKY, "strokeDash": [5, 3]},
            "encoding": {
                "y": {"field": "stat", "type": "nominal", "title": None, "scale": {"domain": [d["stat"] for d in deltas]}},
                "x": {"field": "lo", "type": "quantitative", "scale": {"domain": [-0.15, 0.4]}},
                "x2": {"field": "hi"},
            },
        },
        {
            "data": {"values": deltas},
            "mark": {"type": "point", "filled": True, "size": 130, "color": SKY, "stroke": ZINC950, "strokeWidth": 1.5},
            "encoding": {
                "y": {"field": "stat", "type": "nominal", "title": None},
                "x": {"field": "delta", "type": "quantitative"},
                "tooltip": [
                    {"field": "stat", "type": "nominal"},
                    {"field": "delta", "type": "quantitative", "format": "+.3f"},
                    {"field": "lo", "type": "quantitative", "format": "+.3f"},
                    {"field": "hi", "type": "quantitative", "format": "+.3f"},
                    {"field": "headroom", "type": "quantitative", "title": "room left above baseline", "format": ".3f"},
                ],
            },
        },
        {
            "data": {"values": [{"stat": d["stat"], "t": f"{d['headroom']:.0%} headroom"} for d in deltas]},
            "mark": {"type": "text", "align": "left", "dx": 6, "dy": -14, "fontSize": 11, "color": ZINC400},
            "encoding": {
                "y": {"field": "stat", "type": "nominal", "title": None},
                "x": {"datum": 0.4, "type": "quantitative"},
                "text": {"field": "t", "type": "nominal"},
            },
        },
    ],
}

spec = {
    "$schema": "https://vega.github.io/schema/vega-lite/v5.json",
    "background": ZINC950,
    "padding": 18,
    "title": {
        "text": "Definition-as-pivot: the kill did not fire, and the advance was not earned either",
        "subtitle": [
            f"{len(clean)} of {len(rows)} queries whose definition shares no content stem with the target term. Oracle definitions"
            " (written with both",
            "terms in view), so this is the pivot's ceiling, not the pivot. Verdict by the pre-registered rule: ambiguous.",
        ],
        "anchor": "start",
        "color": ZINC100,
        "fontSize": 16,
        "subtitleColor": ZINC400,
        "subtitleFontSize": 12,
        "offset": 14,
    },
    "config": {
        "axis": axis,
        "legend": {"labelColor": ZINC100, "titleColor": ZINC400, "labelFontSize": 12, "orient": "bottom"},
        "view": {"stroke": None},
    },
    "hconcat": [left, right],
}

svg = vl_convert.vegalite_to_svg(json.dumps(spec))
out = ROOT.parent / "assets" / "definition-pivot.svg"
out.write_text(svg)
print(f"wrote {out}")
for d in deltas:
    print(f"  {d['stat']}: {d['delta']:+.4f} [{d['lo']:+.4f}, {d['hi']:+.4f}] headroom {d['headroom']:.3f}")
for b in order:
    arr = by_block[b]
    print(f"  {b:26s} n={len(arr):2d} raw {topk(arr,'rawNN',1):.3f} -> def {topk(arr,'definitionQuery',1):.3f}")
