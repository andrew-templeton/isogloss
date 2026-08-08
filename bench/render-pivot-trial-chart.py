#!/usr/bin/env python3
"""Render assets/definition-pivot-trial.svg from the trial's committed results.

Three panels, ordered by what the run actually settled rather than by what it
set out to test.

Left: per-arm top-1 on the fresh corpus with 95% intervals, against the
bare-term baseline. Two things are legible here at once - the oracle definition
is far ahead of the generated one, and both register-prefixed arms are far
BEHIND the bare term.

Top right: the contrasts, all in the same units (top-1 accuracy delta), so one
axis carries them. Solid is pre-registered; dashed is a replication of a
falsifier from an earlier run, which is not the same standing and is not drawn
as though it were.

Bottom right: the secondary hypothesis. Per-query rank improvement against how
alike the two registers' surface forms are. The sign is as predicted and the
interval does not exclude zero, so the panel is annotated with what it is: the
right shape, not enough of it.

Bootstraps here are seeded and stratified within block, matching the trial's own.
"""

import json
import pathlib
import random

import vl_convert

ROOT = pathlib.Path(__file__).resolve().parent
t = json.loads((ROOT / "results" / "definition-pivot-trial.json").read_text())
sens = json.loads((ROOT / "results" / "definition-pivot-sensitivity.json").read_text())

ARM_LABELS = {
    "oracleDefinition": "definition, author knew the answer",
    "generatedDefinition": "definition, generated from the term alone",
    "rawNN": "the bare source term",
    "prefixedBoth": "register prefix on both sides",
    "prefixedSource": "register prefix on the source",
}
BASELINE = "rawNN"
rows = t["rows"]
excluded_keys = {(e["blockId"], e["termA"]) for e in sens["excluded"]}

ZINC950, ZINC100, ZINC400, ZINC600, ZINC800 = "#09090b", "#f4f4f5", "#a1a1aa", "#52525b", "#27272a"
EMERALD, ROSE, SKY, AMBER = "#34d399", "#fb7185", "#38bdf8", "#fbbf24"

axis = {
    "labelColor": ZINC400,
    "titleColor": ZINC400,
    "gridColor": ZINC800,
    "domainColor": ZINC600,
    "tickColor": ZINC600,
    "labelFontSize": 11,
    "titleFontSize": 11,
    "labelLimit": 300,
}


def top1(sample, arm):
    return sum(1 for r in sample if r["ranks"][arm] <= 1) / len(sample) if sample else 0.0


by_block = {}
for r in rows:
    by_block.setdefault(r["blockId"], []).append(r)


def boot(stat, seed, level=0.95, reps=20000):
    rand = random.Random(seed)
    out = []
    groups = list(by_block.values())
    for _ in range(reps):
        s = []
        for arr in groups:
            s += [rand.choice(arr) for _ in arr]
        out.append(stat(s))
    out.sort()
    tail = (1 - level) / 2
    return out[int(reps * tail)], out[min(reps - 1, int(reps * (1 - tail)))]


# --- panel A: arms -----------------------------------------------------------
base = t["perArm"][BASELINE]["top1"]
arms = []
for arm, v in t["perArm"].items():
    arms.append(
        {
            "arm": ARM_LABELS[arm],
            "top1": v["top1"],
            "lo": v["top1Ci"]["lo"],
            "hi": v["top1Ci"]["hi"],
            "beatsBase": v["top1"] >= base,
            "isBase": arm == BASELINE,
            "label": f"{v['top1']:.3f}",
        }
    )
arms.sort(key=lambda d: -d["top1"])
arm_order = [d["arm"] for d in arms]
Y_ARM = {"field": "arm", "type": "nominal", "title": None, "scale": {"domain": arm_order, "padding": 0.65}}
XDOM_A = [0.2, 1.0]

left = {
    "title": {
        "text": "The ceiling is real. The version you could actually ship is not.",
        "subtitle": "top-1 retrieval, 46 pairs, 95% stratified bootstrap",
        "anchor": "start",
        "color": ZINC100,
        "fontSize": 13,
        "subtitleColor": ZINC400,
        "subtitleFontSize": 10,
    },
    "width": 330,
    "height": 250,
    "layer": [
        {
            "data": {"values": [{"x": base}]},
            "mark": {"type": "rule", "color": ZINC600, "strokeWidth": 1.5, "strokeDash": [4, 4]},
            "encoding": {"x": {"field": "x", "type": "quantitative", "scale": {"domain": XDOM_A}}},
        },
        {
            "data": {"values": arms},
            "mark": {"type": "rule", "strokeWidth": 2, "color": ZINC600},
            "encoding": {
                "y": Y_ARM,
                "x": {"field": "lo", "type": "quantitative", "title": "top-1 accuracy", "scale": {"domain": XDOM_A}},
                "x2": {"field": "hi"},
            },
        },
        {
            "data": {"values": arms},
            "mark": {"type": "point", "filled": True, "size": 140, "stroke": ZINC950, "strokeWidth": 2},
            "encoding": {
                "y": Y_ARM,
                "x": {"field": "top1", "type": "quantitative", "scale": {"domain": XDOM_A}},
                "color": {
                    "field": "beatsBase",
                    "type": "nominal",
                    "legend": None,
                    "scale": {"domain": [True, False], "range": [EMERALD, ROSE]},
                },
                "tooltip": [
                    {"field": "arm", "type": "nominal"},
                    {"field": "top1", "type": "quantitative", "format": ".3f"},
                    {"field": "lo", "type": "quantitative", "title": "95% lo", "format": ".3f"},
                    {"field": "hi", "type": "quantitative", "title": "95% hi", "format": ".3f"},
                ],
            },
        },
        {
            "data": {"values": arms},
            "mark": {"type": "text", "align": "center", "dy": -15, "fontSize": 10, "color": ZINC100, "fontWeight": "bold"},
            "encoding": {
                "y": Y_ARM,
                "x": {"field": "top1", "type": "quantitative", "scale": {"domain": XDOM_A}},
                "text": {"field": "label", "type": "nominal"},
            },
        },
        {
            "data": {"values": [{"x": base, "arm": arm_order[-1], "t": "baseline"}]},
            "mark": {"type": "text", "align": "center", "dy": 26, "fontSize": 10, "color": ZINC400},
            "encoding": {
                "y": Y_ARM,
                "x": {"field": "x", "type": "quantitative", "scale": {"domain": XDOM_A}},
                "text": {"field": "t", "type": "nominal"},
            },
        },
    ],
}

# --- panel B: the contrasts --------------------------------------------------
contrasts = []
pre_lo, pre_hi = t["primary"]["ci95"]["lo"], t["primary"]["ci95"]["hi"]
contrasts.append(
    {
        "name": "generated definition  -  bare term",
        "delta": t["primary"]["delta"],
        "lo": pre_lo,
        "hi": pre_hi,
        "pre": True,
        "note": "PRIMARY: ambiguous",
    }
)
contrasts.append(
    {
        "name": "knowing the answer  -  generating it",
        "delta": t["oraclePremium"]["delta"],
        "lo": t["oraclePremium"]["ci95"]["lo"],
        "hi": t["oraclePremium"]["ci95"]["hi"],
        "pre": True,
        "note": "excludes zero",
    }
)
lo, hi = boot(lambda s: top1(s, "prefixedSource") - top1(s, BASELINE), 0xFA15)
contrasts.append(
    {
        "name": "shipped register prefix  -  bare term",
        "delta": t["perArm"]["prefixedSource"]["top1"] - base,
        "lo": lo,
        "hi": hi,
        "pre": False,
        "note": "v0.4 falsifier, replicated",
    }
)
contrast_order = [c["name"] for c in contrasts]
Y_C = {"field": "name", "type": "nominal", "title": None, "scale": {"domain": contrast_order, "padding": 0.7}}
XDOM_B = [-0.45, 0.45]

top_right = {
    "title": {
        "text": "What the run settled, and what it did not",
        "subtitle": "top-1 deltas with 95% intervals. Solid = pre-registered here, dashed = replication of an earlier falsifier.",
        "anchor": "start",
        "color": ZINC100,
        "fontSize": 13,
        "subtitleColor": ZINC400,
        "subtitleFontSize": 10,
    },
    "width": 340,
    "height": 120,
    "layer": [
        {
            "data": {"values": [{"x": 0}]},
            "mark": {"type": "rule", "color": ZINC400, "strokeWidth": 1.5},
            "encoding": {"x": {"field": "x", "type": "quantitative", "scale": {"domain": XDOM_B}}},
        },
        {
            "data": {"values": [c for c in contrasts if c["pre"]]},
            "mark": {"type": "rule", "strokeWidth": 2.5, "color": SKY},
            "encoding": {
                "y": Y_C,
                "x": {"field": "lo", "type": "quantitative", "title": "change in top-1 accuracy", "scale": {"domain": XDOM_B}},
                "x2": {"field": "hi"},
            },
        },
        {
            "data": {"values": [c for c in contrasts if not c["pre"]]},
            "mark": {"type": "rule", "strokeWidth": 2.5, "color": SKY, "strokeDash": [5, 3]},
            "encoding": {
                "y": Y_C,
                "x": {"field": "lo", "type": "quantitative", "scale": {"domain": XDOM_B}},
                "x2": {"field": "hi"},
            },
        },
        {
            "data": {"values": contrasts},
            "mark": {"type": "point", "filled": True, "size": 130, "color": SKY, "stroke": ZINC950, "strokeWidth": 2},
            "encoding": {
                "y": Y_C,
                "x": {"field": "delta", "type": "quantitative", "scale": {"domain": XDOM_B}},
                "tooltip": [
                    {"field": "name", "type": "nominal"},
                    {"field": "delta", "type": "quantitative", "format": "+.3f"},
                    {"field": "lo", "type": "quantitative", "title": "95% lo", "format": "+.3f"},
                    {"field": "hi", "type": "quantitative", "title": "95% hi", "format": "+.3f"},
                    {"field": "note", "type": "nominal"},
                ],
            },
        },
        {
            "data": {"values": contrasts},
            "mark": {"type": "text", "align": "center", "dy": -15, "fontSize": 10, "color": ZINC400},
            "encoding": {
                "y": Y_C,
                "x": {"field": "delta", "type": "quantitative", "scale": {"domain": XDOM_B}},
                "text": {"field": "note", "type": "nominal"},
            },
        },
    ],
}

# --- panel C: the interaction ------------------------------------------------
scatter = [
    {
        "cos": r["surfaceSimilarity"],
        "imp": r["rankImprovement"],
        "pair": f"{r['termA']}  ->  {r['termB']}",
        "excluded": (r["blockId"], r["termA"]) in excluded_keys,
    }
    for r in rows
]
rho = t["interaction"]["rho"]
c975 = t["interaction"]["ci975Bonferroni"]

bottom_right = {
    "title": {
        "text": "The predicted shape, without enough of it to claim",
        "subtitle": (
            f"Spearman rho = {rho:.2f}, 97.5% interval [{c975['lo']:.2f}, {c975['hi']:.2f}] - the sign is as predicted,"
            " the interval includes zero."
        ),
        "anchor": "start",
        "color": ZINC100,
        "fontSize": 13,
        "subtitleColor": ZINC400,
        "subtitleFontSize": 10,
    },
    "width": 340,
    "height": 130,
    "layer": [
        {
            "data": {"values": [{"y": 0}]},
            "mark": {"type": "rule", "color": ZINC600, "strokeWidth": 1.5, "strokeDash": [4, 4]},
            "encoding": {"y": {"field": "y", "type": "quantitative"}},
        },
        {
            "data": {"values": scatter},
            "mark": {"type": "point", "filled": True, "size": 65, "opacity": 0.8, "stroke": ZINC950, "strokeWidth": 1},
            "encoding": {
                "x": {
                    "field": "cos",
                    "type": "quantitative",
                    "title": "how alike the two registers' terms already are  (cosine)",
                    "scale": {"domain": [0.2, 1.02]},
                },
                "y": {
                    "field": "imp",
                    "type": "quantitative",
                    "title": "ranks gained by the pivot",
                    "scale": {"domain": [-10, 4]},
                },
                "color": {
                    "field": "excluded",
                    "type": "nominal",
                    "legend": None,
                    "scale": {"domain": [False, True], "range": [SKY, ROSE]},
                },
                "tooltip": [
                    {"field": "pair", "type": "nominal"},
                    {"field": "cos", "type": "quantitative", "format": ".3f"},
                    {"field": "imp", "type": "quantitative", "title": "ranks gained"},
                ],
            },
        },
        {
            "data": {"values": scatter},
            "transform": [{"regression": "imp", "on": "cos"}],
            "mark": {"type": "line", "color": AMBER, "strokeWidth": 2, "strokeDash": [6, 3]},
            "encoding": {
                "x": {"field": "cos", "type": "quantitative", "scale": {"domain": [0.2, 1.02]}},
                "y": {"field": "imp", "type": "quantitative", "scale": {"domain": [-10, 4]}},
            },
        },
        {
            "data": {"values": [{"cos": 0.995, "imp": -2.2, "t": "same phrase both sides"}]},
            "mark": {"type": "text", "align": "right", "fontSize": 9, "color": ROSE, "dx": -6},
            "encoding": {
                "x": {"field": "cos", "type": "quantitative", "scale": {"domain": [0.2, 1.02]}},
                "y": {"field": "imp", "type": "quantitative", "scale": {"domain": [-10, 4]}},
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
        "text": "The definition pivot's whole advantage was that its author already knew the answer",
        "subtitle": [
            "Fresh corpus, four register pairs disjoint from the spent one, 46 pairs. The definition is either the corpus's own"
            " (written with both terms in view) or generated from",
            "the source term alone with the target withheld - the only way it could be produced in use. Criteria committed"
            " before the corpus existed.",
        ],
        "anchor": "start",
        "color": ZINC100,
        "fontSize": 15,
        "subtitleColor": ZINC400,
        "subtitleFontSize": 11,
        "offset": 14,
    },
    "config": {"axis": axis, "view": {"stroke": None}},
    "hconcat": [left, {"vconcat": [top_right, bottom_right], "spacing": 40}],
    "spacing": 46,
    "resolve": {"scale": {"color": "independent"}},
}

svg = vl_convert.vegalite_to_svg(json.dumps(spec))
out = ROOT.parent / "assets" / "definition-pivot-trial.svg"
out.write_text(svg)
print(f"wrote {out}")
for a in arms:
    print(f"  {a['arm']:44s} {a['top1']:.4f} [{a['lo']:.3f}, {a['hi']:.3f}]")
for c in contrasts:
    print(f"  {c['name']:40s} {c['delta']:+.4f} [{c['lo']:+.4f}, {c['hi']:+.4f}]  {c['note']}")
