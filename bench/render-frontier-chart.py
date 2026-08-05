#!/usr/bin/env python3
"""Render assets/frontier.svg from bench/results/frontier.json.

Left: Bradley-Terry ability per frontier point per judged dimension, with
bootstrap 95% intervals - does the dial move what the blinded judges see?
Right: measured movement vs lambda - semantic loss (how far the rewrite
travels in embedding space) and fixed-ruler flagged terms (how much
audience-illegible vocabulary survives). Dark theme matching the repo.
"""

import json
import pathlib

import vl_convert

ROOT = pathlib.Path(__file__).resolve().parent
results = json.loads((ROOT / "results" / "frontier.json").read_text())

points = [p["name"] for p in results["points"]]
lambdas = {p["name"]: p["lambda"] for p in results["points"]}

ability_rows = []
for dim in ("fidelity", "legibility"):
    fit = results["bt"][dim]
    for p in points:
        ci = fit["ci"][p]
        ability_rows.append(
            {
                "point": p,
                "dimension": dim,
                "ability": fit["abilities"][p],
                "lo": ci["lo"],
                "hi": ci["hi"],
            }
        )

movement_rows = []
for p in points:
    pp = results["perPoint"][p]
    movement_rows.append(
        {"point": p, "lambda": pp["lambda"], "metric": "semantic loss (embedding)", "value": pp["semanticLoss"]}
    )
    movement_rows.append(
        {"point": p, "lambda": pp["lambda"], "metric": "flagged terms (fixed ruler)", "value": pp["flagged"]}
    )
    movement_rows.append(
        {"point": p, "lambda": pp["lambda"], "metric": "non-native rate % (fixed ruler)", "value": pp["nonNativeRate"] * 100}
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
                "text": "Judged ability across the frontier",
                "subtitle": "Bradley-Terry, blinded pairwise, both orders; bars = bootstrap 95%",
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
                "width": 360,
                "height": 120,
                "layer": [
                    {
                        "mark": {"type": "rule", "strokeWidth": 2},
                        "encoding": {
                            "y": {
                                "field": "point",
                                "type": "nominal",
                                "sort": points,
                                "title": None,
                                "axis": {"labelFontSize": 13},
                            },
                            "x": {
                                "field": "lo",
                                "type": "quantitative",
                                "title": "ability (higher = preferred by the blinded judge)",
                                "scale": {"zero": False},
                            },
                            "x2": {"field": "hi"},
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
                    },
                    {
                        "mark": {"type": "point", "filled": True, "size": 110},
                        "encoding": {
                            "y": {"field": "point", "type": "nominal", "sort": points, "title": None},
                            "x": {"field": "ability", "type": "quantitative"},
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
                    },
                ],
            },
        },
        {
            "title": {
                "text": "Measured movement vs lambda",
                "subtitle": "all outputs re-measured with the same balanced-frontier ruler",
            },
            "data": {"values": movement_rows},
            "facet": {
                "row": {
                    "field": "metric",
                    "type": "nominal",
                    "title": None,
                    "header": {
                        "labelColor": ZINC100,
                        "labelFontSize": 12,
                        "labelAngle": 0,
                        "labelAlign": "left",
                    },
                }
            },
            "resolve": {"scale": {"y": "independent"}},
            "spec": {
                "width": 280,
                "height": 78,
                "layer": [
                    {
                        "mark": {"type": "line", "point": True, "stroke": AMBER},
                        "encoding": {
                            "x": {
                                "field": "lambda",
                                "type": "quantitative",
                                "title": "lambda (0 = verbatim, 1 = immersive)",
                                "scale": {"domain": [0, 1]},
                            },
                            "y": {
                                "field": "value",
                                "type": "quantitative",
                                "title": None,
                                "scale": {"zero": True},
                            },
                        },
                    }
                ],
            },
        },
    ],
}

svg = vl_convert.vegalite_to_svg(json.dumps(spec))
out = ROOT.parent / "assets" / "frontier.svg"
out.write_text(svg)
print(f"wrote {out}")
