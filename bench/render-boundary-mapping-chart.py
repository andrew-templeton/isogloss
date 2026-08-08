#!/usr/bin/env python3
"""Render assets/boundary-mapping.svg from bench/results/boundary-mapping.json.

Top-3 retrieval accuracy per arm with stratified bootstrap 95% intervals
(filled points) and top-1 accuracy (open diamonds). The dotted line is the
top-3 chance rate for the mean candidate-pool size. rawNN is the falsifier
baseline; prefixedSource is the shipped mapAcrossBoundary.
"""

import json
import pathlib

import vl_convert

ROOT = pathlib.Path(__file__).resolve().parent
results = json.loads((ROOT / "results" / "boundary-mapping.json").read_text())

ARM_LABELS = {
    "rawNN": "raw nearest-neighbor (baseline)",
    "prefixedSource": "prefixed source (shipped)",
    "prefixedBoth": "prefixed both sides",
    "residual": "residual-to-residual",
    "definitionQuery": "definition as query (exploratory)",
}
ORDER = list(ARM_LABELS.values())
# Exploratory arms are drawn amber, not emerald: the corpus was already spent by
# the four arms above when this one was added, so its interval is not doing the
# same evidential work even though it is computed identically.
EXPLORATORY = {"definitionQuery"}

pool_sizes = list(results["candidatesPerBlock"].values())
chance_top3 = 3 / (sum(pool_sizes) / len(pool_sizes))

rows = []
for arm, p in results["perArm"].items():
    rows.append(
        {
            "arm": ARM_LABELS[arm],
            "top3": p["top3"],
            "lo": p["top3Ci"]["lo"],
            "hi": p["top3Ci"]["hi"],
            "top1": p["top1"],
            "class": "baseline" if arm == "rawNN" else ("exploratory" if arm in EXPLORATORY else "measured"),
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
    "titleFontSize": 13,
    "labelLimit": 260,
}

spec = {
    "$schema": "https://vega.github.io/schema/vega-lite/v5.json",
    "background": ZINC950,
    "config": {
        "axis": axis,
        "legend": {"labelColor": ZINC100, "titleColor": ZINC400, "labelFontSize": 12},
        "title": {"color": ZINC100, "fontSize": 16, "subtitleColor": ZINC400},
        "view": {"stroke": None},
    },
    "title": {
        "text": "Does register-aware geometry retrieve the true cross-register equivalent?",
        "subtitle": [
            f"{results['queries']} queries over frozen term-pair blocks (true equivalents + hard negatives);",
            "filled = top-3 accuracy with stratified bootstrap 95% interval, open diamond = top-1. Dotted = top-3 chance.",
            "Amber = added after the corpus was spent by the four arms above it, so it is exploratory, not confirmatory.",
        ],
    },
    "width": 480,
    "height": 210,
    "data": {"values": rows},
    "layer": [
        {
            "mark": {"type": "rule", "strokeDash": [4, 4], "stroke": ZINC600, "strokeWidth": 1.5},
            "encoding": {"x": {"datum": chance_top3, "type": "quantitative"}},
        },
        {
            "mark": {"type": "rule", "strokeWidth": 2},
            "encoding": {
                "y": {"field": "arm", "type": "nominal", "sort": ORDER, "title": None, "axis": {"labelFontSize": 13}},
                "x": {
                    "field": "lo",
                    "type": "quantitative",
                    "title": "retrieval accuracy",
                    "scale": {"domain": [0, 1], "zero": True},
                },
                "x2": {"field": "hi"},
                "color": {
                    "field": "class",
                    "type": "nominal",
                    "legend": None,
                    "scale": {
                        "domain": ["measured", "baseline", "exploratory"],
                        "range": [EMERALD, ZINC600, AMBER],
                    },
                },
            },
        },
        {
            "mark": {"type": "point", "filled": True, "size": 110},
            "encoding": {
                "y": {"field": "arm", "type": "nominal", "sort": ORDER, "title": None},
                "x": {"field": "top3", "type": "quantitative", "scale": {"domain": [0, 1], "zero": True}},
                "color": {
                    "field": "class",
                    "type": "nominal",
                    "legend": None,
                    "scale": {
                        "domain": ["measured", "baseline", "exploratory"],
                        "range": [EMERALD, ZINC600, AMBER],
                    },
                },
            },
        },
        {
            "mark": {"type": "point", "filled": False, "shape": "diamond", "size": 90, "strokeWidth": 1.5},
            "encoding": {
                "y": {"field": "arm", "type": "nominal", "sort": ORDER, "title": None},
                "x": {"field": "top1", "type": "quantitative", "scale": {"domain": [0, 1], "zero": True}},
                "color": {"value": SKY},
            },
        },
    ],
}

svg = vl_convert.vegalite_to_svg(json.dumps(spec))
out = ROOT.parent / "assets" / "boundary-mapping.svg"
out.write_text(svg)
print(f"wrote {out}")
