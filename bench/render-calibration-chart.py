#!/usr/bin/env python3
"""Render assets/calibration.svg from bench/results/calibration-blocks.json.

Pooled within-block AUC per statistic, per probe style, with stratified
bootstrap 95% intervals and the chance line at 0.5. The matched-block design
scores both classes under the same register pair, so these AUCs measure term
behavior, not pair distance. Vega-Lite spec, dark theme matching the repo.
"""

import json
import pathlib

import vl_convert

ROOT = pathlib.Path(__file__).resolve().parent
results = json.loads((ROOT / "results" / "calibration-blocks.json").read_text())

STAT_LABELS = {
    "crossRegister": "cross-register distance",
    "zCrossRegister": "cross-register (z)",
    "didDistance": "diff-in-diff",
    "zDid": "diff-in-diff (z)",
    "firstOrderAsymmetry": "first-order asymmetry",
    "firstOrderMax": "first-order max bend",
}
ORDER = list(STAT_LABELS.values())

rows = []
for style, payload in results["styles"].items():
    for stat, p in payload["pooled"].items():
        rows.append(
            {
                "statistic": STAT_LABELS[stat],
                "style": style,
                "auc": p["auc"],
                "lo": p["ci"]["lo"],
                "hi": p["ci"]["hi"],
                "alive": p["excludesChance"],
            }
        )

ZINC950, ZINC100, ZINC400, ZINC600 = "#09090b", "#f4f4f5", "#a1a1aa", "#52525b"
EMERALD, SKY = "#34d399", "#38bdf8"

axis = {
    "labelColor": ZINC400,
    "titleColor": ZINC400,
    "gridColor": "#27272a",
    "domainColor": ZINC600,
    "tickColor": ZINC600,
    "labelFontSize": 12,
    "titleFontSize": 13,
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
        "text": "Which geometry statistic separates collisions from stable terms?",
        "subtitle": [
            f"matched-block design, n={results['n']} terms across {len(results['blocks'])} register pairs;",
            "pooled within-block AUC, stratified bootstrap 95% interval. Dotted line = chance.",
        ],
    },
    "data": {"values": rows},
    "facet": {
        "row": {
            "field": "style",
            "type": "nominal",
            "title": None,
            "header": {
                "labelColor": ZINC100,
                "labelFontSize": 13,
                "labelAngle": 0,
                "labelAlign": "left",
                "labelExpr": "'probe: ' + datum.value",
            },
        }
    },
    "spec": {
        "width": 460,
        "height": 150,
        "layer": [
            {
                "mark": {"type": "rule", "strokeDash": [4, 4], "stroke": ZINC600, "strokeWidth": 1.5},
                "encoding": {"x": {"datum": 0.5, "type": "quantitative"}},
            },
            {
                "mark": {"type": "rule", "strokeWidth": 2},
                "encoding": {
                    "y": {
                        "field": "statistic",
                        "type": "nominal",
                        "sort": ORDER,
                        "title": None,
                        "axis": {"labelFontSize": 13},
                    },
                    "x": {
                        "field": "lo",
                        "type": "quantitative",
                        "title": "AUC (collision above stable)",
                        "scale": {"domain": [0.2, 1.0], "zero": False},
                    },
                    "x2": {"field": "hi"},
                    "color": {
                        "field": "alive",
                        "type": "nominal",
                        "legend": None,
                        "scale": {"domain": [True, False], "range": [EMERALD, ZINC600]},
                    },
                },
            },
            {
                "mark": {"type": "point", "filled": True, "size": 110},
                "encoding": {
                    "y": {
                        "field": "statistic",
                        "type": "nominal",
                        "sort": ORDER,
                        "title": None,
                    },
                    "x": {
                        "field": "auc",
                        "type": "quantitative",
                        "scale": {"domain": [0.2, 1.0], "zero": False},
                    },
                    "color": {
                        "field": "alive",
                        "type": "nominal",
                        "legend": None,
                        "scale": {"domain": [True, False], "range": [EMERALD, ZINC600]},
                    },
                },
            },
        ],
    },
}

svg = vl_convert.vegalite_to_svg(json.dumps(spec))
out = ROOT.parent / "assets" / "calibration.svg"
out.write_text(svg)
print(f"wrote {out}")
