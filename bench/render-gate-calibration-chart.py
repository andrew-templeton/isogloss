#!/usr/bin/env python3
"""Render assets/gate-calibration.svg from bench/results/gate-calibration.json.

Left: Cohen's kappa per adjudication rubric against the frozen drift/faithful
labels, with label-stratified bootstrap 95% intervals; solid line = the
pre-registered unlock bar (0.8), dotted line = the falsifier bar (0.5).
Right: what each rubric trades - faithful-pass rate vs drift-catch rate.
"""

import json
import pathlib

import vl_convert

ROOT = pathlib.Path(__file__).resolve().parent
results = json.loads((ROOT / "results" / "gate-calibration.json").read_text())

ORDER = ["strict", "balanced", "lenient"]

kappa_rows = []
rate_rows = []
for rubric in ORDER:
    p = results["perStrictness"][rubric]
    kappa_rows.append(
        {
            "rubric": rubric,
            "kappa": p["kappa"],
            "lo": p["kappaCi"]["lo"],
            "hi": p["kappaCi"]["hi"],
            "best": rubric == results["preRegistered"]["bestRubric"],
        }
    )
    rate_rows.append({"rubric": rubric, "rate": p["faithfulPassRate"], "kind": "faithful rewrites passed"})
    rate_rows.append({"rubric": rubric, "rate": p["driftCatchRate"], "kind": "labeled drift caught"})

ZINC950, ZINC100, ZINC400, ZINC600 = "#09090b", "#f4f4f5", "#a1a1aa", "#52525b"
EMERALD, SKY, AMBER = "#34d399", "#38bdf8", "#f59e0b"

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
        "legend": {"labelColor": ZINC100, "titleColor": ZINC400, "labelFontSize": 12, "orient": "bottom"},
        "title": {"color": ZINC100, "fontSize": 16, "subtitleColor": ZINC400},
        "view": {"stroke": None},
    },
    "title": {
        "text": "Which adjudication rubric agrees with labeled drift?",
        "subtitle": [
            f"{results['items']} frozen rewrites ({results['labelBalance']['faithful']} faithful, "
            f"{results['labelBalance']['drift']} drift), one retell each, judged under three rubrics;",
            "left: Cohen's kappa vs labels (solid bar = pre-registered unlock 0.8, dotted = falsifier 0.5);",
            "right: the trade each rubric makes.",
        ],
    },
    "resolve": {"scale": {"color": "independent"}, "legend": {"color": "independent"}},
    "hconcat": [
        {
            "width": 300,
            "height": 150,
            "data": {"values": kappa_rows},
            "layer": [
                {
                    "mark": {"type": "rule", "stroke": ZINC400, "strokeWidth": 1.5},
                    "encoding": {"x": {"datum": 0.8, "type": "quantitative"}},
                },
                {
                    "mark": {"type": "rule", "strokeDash": [4, 4], "stroke": ZINC600, "strokeWidth": 1.5},
                    "encoding": {"x": {"datum": 0.5, "type": "quantitative"}},
                },
                {
                    "mark": {"type": "rule", "strokeWidth": 2},
                    "encoding": {
                        "y": {"field": "rubric", "type": "nominal", "sort": ORDER, "title": None, "axis": {"labelFontSize": 13}},
                        "x": {"field": "lo", "type": "quantitative", "title": "Cohen's kappa vs frozen labels", "scale": {"domain": [-0.35, 1.0]}},
                        "x2": {"field": "hi"},
                        "color": {
                            "field": "best",
                            "type": "nominal",
                            "legend": None,
                            "scale": {"domain": [True, False], "range": [EMERALD, ZINC600]},
                        },
                    },
                },
                {
                    "mark": {"type": "point", "filled": True, "size": 110},
                    "encoding": {
                        "y": {"field": "rubric", "type": "nominal", "sort": ORDER, "title": None},
                        "x": {"field": "kappa", "type": "quantitative", "scale": {"domain": [-0.35, 1.0]}},
                        "color": {
                            "field": "best",
                            "type": "nominal",
                            "legend": None,
                            "scale": {"domain": [True, False], "range": [EMERALD, ZINC600]},
                        },
                    },
                },
            ],
        },
        {
            "width": 300,
            "height": 150,
            "data": {"values": rate_rows},
            "mark": {"type": "point", "filled": True, "size": 110},
            "encoding": {
                "y": {"field": "rubric", "type": "nominal", "sort": ORDER, "title": None, "axis": {"labelFontSize": 13}},
                "x": {"field": "rate", "type": "quantitative", "title": "rate", "scale": {"domain": [0, 1]}},
                "color": {
                    "field": "kind",
                    "type": "nominal",
                    "title": None,
                    "scale": {"domain": ["faithful rewrites passed", "labeled drift caught"], "range": [SKY, AMBER]},
                },
            },
        },
    ],
}

svg = vl_convert.vegalite_to_svg(json.dumps(spec))
out = ROOT.parent / "assets" / "gate-calibration.svg"
out.write_text(svg)
print(f"wrote {out}")
