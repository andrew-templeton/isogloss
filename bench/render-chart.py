#!/usr/bin/env python3
"""Render assets/tournament.svg from bench/results/tournament.json.

Left panel: Bradley-Terry ability per method per dimension, with bootstrap
2.5/97.5 percentile intervals. Right panel: producer-side token cost per
document (the isogloss bar includes its fidelity-gate calls; the shared
pairwise-judging cost is the tournament's own overhead, not a method's).
Vega-Lite spec, dark theme matching the repo diagrams.
"""

import json
import pathlib

import vl_convert

ROOT = pathlib.Path(__file__).resolve().parent
results = json.loads((ROOT / "results" / "tournament.json").read_text())

methods = list(results["methods"])
passages = results["passages"]

ability_rows = []
for dim in ("fidelity", "legibility"):
    fit = results["bt"][dim]
    for m in methods:
        ci = fit["ci"][m]
        ability_rows.append(
            {
                "method": m,
                "dimension": dim,
                "ability": fit["abilities"][m],
                "lo": ci["lo"],
                "hi": ci["hi"],
            }
        )

cost_rows = []
for m in methods:
    u = results["usage"][m]
    cost_rows.append(
        {
            "method": m,
            "kind": "input tokens",
            "tokens_per_doc": u["inputTokens"] / passages,
        }
    )
    cost_rows.append(
        {
            "method": m,
            "kind": "output tokens",
            "tokens_per_doc": u["outputTokens"] / passages,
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
    "resolve": {"scale": {"color": "independent"}},
    "hconcat": [
        {
            "title": {
                "text": "Bradley-Terry ability (log scale, zero-centered)",
                "subtitle": "bars = bootstrap 95% interval, 500 resamples",
            },
            "data": {"values": ability_rows},
            "facet": {
                "row": {
                    "field": "dimension",
                    "type": "nominal",
                    "title": None,
                    "header": {
                        "labelColor": ZINC100,
                        "labelFontSize": 13,
                        "labelAngle": 0,
                        "labelAlign": "left",
                    },
                }
            },
            "spec": {
                "width": 400,
                "height": 100,
                "encoding": {
                    "y": {
                        "field": "method",
                        "type": "nominal",
                        "sort": methods,
                        "title": None,
                        "axis": {"labelFontSize": 13},
                    },
                    "color": {
                        "field": "dimension",
                        "type": "nominal",
                        "legend": None,
                        "scale": {
                            "domain": ["fidelity", "legibility"],
                            "range": [EMERALD, SKY],
                        },
                    },
                },
                "layer": [
                    {
                        "mark": {"type": "rule", "strokeWidth": 2},
                        "encoding": {
                            "x": {
                                "field": "lo",
                                "type": "quantitative",
                                "title": "ability (higher = preferred by the blinded judge)",
                                "scale": {"zero": False},
                            },
                            "x2": {"field": "hi"},
                        },
                    },
                    {
                        "mark": {"type": "point", "filled": True, "size": 110},
                        "encoding": {"x": {"field": "ability", "type": "quantitative"}},
                    },
                ],
            },
        },
        {
            "title": {
                "text": "Producer-side cost per document",
                "subtitle": "isogloss includes its own fidelity-gate calls",
            },
            "width": 260,
            "height": 220,
            "data": {"values": cost_rows},
            "mark": {"type": "bar"},
            "encoding": {
                "y": {
                    "field": "method",
                    "type": "nominal",
                    "sort": methods,
                    "title": None,
                    "axis": {"labelFontSize": 13},
                },
                "x": {
                    "field": "tokens_per_doc",
                    "type": "quantitative",
                    "title": "tokens per document",
                },
                "color": {
                    "field": "kind",
                    "type": "nominal",
                    "title": None,
                    "scale": {
                        "domain": ["input tokens", "output tokens"],
                        "range": [ZINC600, AMBER],
                    },
                },
            },
        },
    ],
}

svg = vl_convert.vegalite_to_svg(json.dumps(spec))
out = ROOT.parent / "assets" / "tournament.svg"
out.write_text(svg)
print(f"wrote {out}")
