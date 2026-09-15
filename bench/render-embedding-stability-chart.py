#!/usr/bin/env python3
"""Render assets/embedding-stability.svg from bench/results/embedding-stability.json.

Three panels answering one question in order.

Left: why only one arm fails to reproduce. Every arm carries the same
provider-side score noise; what differs is the gap between the true target and
whichever candidates flank it in the ordering, because that is the smallest
perturbation that moves the reported rank. The noise band is drawn across all
five arms because it is common to all of them - the arms are separated by their
margins, not by their noise.

Right, top: the quantizer sweep. Rank disagreements across the four embedding
conditions at each score-quantizer step, with a positional tie-break. If
quantization were the fix, every row would fall monotonically to zero.

Right, bottom: what each step costs in ranking accuracy, on the same axes.

The two right panels are heatmaps rather than five-series line charts on
purpose. Five categorical hues cannot be separated on a near-black surface: the
best five-way set drawn from the ramps this repo uses tops out at colorblind
separation dE 7.6, inside the floor band where a categorical palette is only
legal with secondary encoding, and it needs muddy deep steps to get there. A
matrix puts arm identity in the row label, which frees color to carry the one
thing it is good at here - magnitude (sequential, one hue) and the sign of a
change (diverging, two hues around a neutral midpoint).
"""

import json
import pathlib

import vl_convert

ROOT = pathlib.Path(__file__).resolve().parent
r = json.loads((ROOT / "results" / "embedding-stability.json").read_text())

ARM_LABELS = {
    "definitionQuery": "definition as query",
    "rawNN": "raw nearest-neighbor",
    "prefixedBoth": "prefixed both sides",
    "prefixedSource": "prefixed source",
    "residual": "residual-to-residual",
}
# Punchline last: the arm that fails sits at the bottom of every panel.
ARM_ORDER = ["rawNN", "prefixedSource", "prefixedBoth", "definitionQuery", "residual"]

ZINC950, ZINC100, ZINC400, ZINC600, ZINC800 = "#09090b", "#f4f4f5", "#a1a1aa", "#52525b", "#27272a"
EMERALD, ROSE = "#34d399", "#fb7185"
# Sequential: one hue, dark (= surface, nothing wrong) to light (= many flips),
# because on a near-black surface "more" has to mean brighter.
ROSE_RAMP = ["#1c0d13", "#4c1d2b", "#9f1239", "#e11d48", "#fb7185", "#fecdd3"]
# Diverging: two hues with a neutral gray midpoint, never a hue at the middle.
DIVERGING = [ROSE, "#7f1d3a", ZINC600, "#0f5132", EMERALD]

axis = {
    "labelColor": ZINC400,
    "titleColor": ZINC400,
    "gridColor": ZINC800,
    "domainColor": ZINC600,
    "tickColor": ZINC600,
    "labelFontSize": 11,
    "titleFontSize": 11,
    "labelLimit": 220,
}

# --- panel 1: rank margin against the common noise floor ---------------------
noise_values = [v["maxScoreDelta"] for v in r["noiseByArm"].values()]
noise_lo, noise_hi = min(noise_values), max(noise_values)

margins = []
for arm, m in r["rankMarginByArm"].items():
    margins.append(
        {
            "arm": ARM_LABELS[arm],
            "margin": m["medianRankMargin"],
            "p10": m["p10RankMargin"],
            "ratio": m["marginToNoiseRatio"],
            "rank": m["medianTargetRank"],
            "under": m["fractionUnderNoise"],
            "fails": m["marginToNoiseRatio"] < 1,
            "label": f"{m['marginToNoiseRatio']:.1f}x noise  ·  target at rank {int(m['medianTargetRank'])}",
        }
    )
margins.sort(key=lambda d: -d["margin"])
margin_order = [d["arm"] for d in margins]

# Low end covers the smallest p10 margin (3.5e-4, residual) so no rule is
# clipped at the axis and drawn back over its own row label.
XDOM = [2e-4, 4e-1]
Y_MARGIN = {
    "field": "arm",
    "type": "nominal",
    "title": None,
    "scale": {"domain": margin_order, "padding": 0.6},
}
left = {
    "title": {
        "text": "One arm's target sits inside the noise",
        "subtitle": [
            "gap from the true target to its rank-neighbours: the smallest",
            "perturbation that moves the reported rank. Log scale.",
        ],
        "anchor": "start",
        "color": ZINC100,
        "fontSize": 13,
        "subtitleColor": ZINC400,
        "subtitleFontSize": 10,
    },
    "width": 300,
    "height": 250,
    "layer": [
        {
            "data": {"values": [{"lo": noise_lo, "hi": noise_hi}]},
            "mark": {"type": "rect", "color": ROSE, "opacity": 0.20},
            "encoding": {
                "x": {"field": "lo", "type": "quantitative", "scale": {"type": "log", "domain": XDOM}},
                "x2": {"field": "hi"},
            },
        },
        {
            "data": {"values": margins},
            "mark": {"type": "rule", "strokeWidth": 2, "color": ZINC600},
            "encoding": {
                "y": Y_MARGIN,
                "x": {
                    "field": "p10",
                    "type": "quantitative",
                    "title": "score gap to the target's rank-neighbours",
                    "scale": {"type": "log", "domain": XDOM},
                    "axis": {"values": [1e-3, 1e-2, 1e-1], "format": ".0e"},
                },
                "x2": {"field": "margin"},
            },
        },
        {
            "data": {"values": margins},
            "mark": {"type": "point", "filled": True, "size": 140, "stroke": ZINC950, "strokeWidth": 2},
            "encoding": {
                "y": Y_MARGIN,
                "x": {"field": "margin", "type": "quantitative", "scale": {"type": "log", "domain": XDOM}},
                "color": {
                    "field": "fails",
                    "type": "nominal",
                    "legend": None,
                    "scale": {"domain": [False, True], "range": [EMERALD, ROSE]},
                },
                "tooltip": [
                    {"field": "arm", "type": "nominal"},
                    {"field": "margin", "type": "quantitative", "title": "median margin", "format": ".3e"},
                    {"field": "ratio", "type": "quantitative", "title": "margin / noise", "format": ".2f"},
                    {"field": "rank", "type": "quantitative", "title": "median target rank"},
                    {"field": "under", "type": "quantitative", "title": "share inside the noise", "format": ".1%"},
                ],
            },
        },
        {
            "data": {"values": margins},
            "mark": {"type": "text", "align": "left", "dx": 11, "dy": -14, "fontSize": 10, "color": ZINC400},
            "encoding": {
                "y": Y_MARGIN,
                "x": {"field": "margin", "type": "quantitative", "scale": {"type": "log", "domain": XDOM}},
                "text": {"field": "label", "type": "nominal"},
            },
        },
        {
            # Anchored to the failing row so the label sits beside the band it
            # names rather than floating above the plot.
            "data": {"values": [{"x": noise_hi, "arm": margin_order[-1], "t": "observed score noise"}]},
            "mark": {
                "type": "text",
                "align": "left",
                "dx": 7,
                "dy": 20,
                "fontSize": 10,
                "color": ROSE,
                "fontWeight": "bold",
            },
            "encoding": {
                "y": Y_MARGIN,
                "x": {"field": "x", "type": "quantitative", "scale": {"type": "log", "domain": XDOM}},
                "text": {"field": "t", "type": "nominal"},
            },
        },
    ],
}

# --- panels 2 and 3: the quantizer sweep, as matrices ------------------------
STEP_LABEL = {0: "none"}


def step_label(step: float) -> str:
    return STEP_LABEL.get(step, f"{step:.0e}".replace("e-0", "e-"))


step_order = [step_label(s["step"]) for s in r["quantizerSweep"]]
base_top1 = {arm: r["firstStable"][arm]["top1Unquantized"] for arm in ARM_ORDER}

dis_rows, acc_rows = [], []
for s in r["quantizerSweep"]:
    label = step_label(s["step"])
    for arm in ARM_ORDER:
        p = s["perArm"][arm]
        dis_rows.append(
            {
                "step": label,
                "arm": ARM_LABELS[arm],
                "dis": p["rankDisagreements"],
                "text": str(p["rankDisagreements"]) if p["rankDisagreements"] else "",
            }
        )
        d = p["top1"] - base_top1[arm]
        acc_rows.append(
            {
                "step": label,
                "arm": ARM_LABELS[arm],
                "delta": d,
                "top1": p["top1"],
                "text": f"{d:+.2f}".replace("+0.", "+.").replace("-0.", "-.") if abs(d) > 0.005 else "",
            }
        )

arm_domain = [ARM_LABELS[a] for a in ARM_ORDER]
X_STEP = {"field": "step", "type": "ordinal", "scale": {"domain": step_order}, "axis": {"labelAngle": -45}}
Y_ARM = {"field": "arm", "type": "nominal", "title": None, "scale": {"domain": arm_domain}}
CELL = {"type": "rect", "stroke": ZINC950, "strokeWidth": 2, "cornerRadius": 2}
CELL_TEXT = {"type": "text", "fontSize": 9, "fontWeight": "bold", "color": ZINC950}


def matrix(title, subtitle, rows, color_enc, x_title, tooltip):
    return {
        "title": {
            "text": title,
            "subtitle": subtitle,
            "anchor": "start",
            "color": ZINC100,
            "fontSize": 13,
            "subtitleColor": ZINC400,
            "subtitleFontSize": 10,
        },
        "width": 300,
        "height": 105,
        "data": {"values": rows},
        "layer": [
            {"mark": CELL, "encoding": {"x": dict(X_STEP, title=x_title), "y": Y_ARM, "color": color_enc, "tooltip": tooltip}},
            {
                "mark": CELL_TEXT,
                "encoding": {"x": dict(X_STEP, title=x_title), "y": Y_ARM, "text": {"field": "text", "type": "nominal"}},
            },
        ],
    }


top = matrix(
    "Quantizing does not fix it - it adds failures first",
    "queries whose rank moved across the four embedding conditions",
    dis_rows,
    {
        "field": "dis",
        "type": "quantitative",
        "scale": {"type": "linear", "range": ROSE_RAMP, "domainMin": 0},
        "legend": {"title": "queries that moved", "gradientLength": 110},
    },
    None,
    [
        {"field": "arm", "type": "nominal"},
        {"field": "step", "type": "ordinal", "title": "quantizer step"},
        {"field": "dis", "type": "quantitative", "title": "queries that moved"},
    ],
)
bottom = matrix(
    "...and the steps that quiet it move the ranking",
    "change in top-1 accuracy against the unquantized score",
    acc_rows,
    {
        "field": "delta",
        "type": "quantitative",
        "scale": {"range": DIVERGING, "domainMid": 0},
        "legend": {"title": "change in top-1", "gradientLength": 110, "format": "+.2f"},
    },
    "score quantizer step",
    [
        {"field": "arm", "type": "nominal"},
        {"field": "step", "type": "ordinal", "title": "quantizer step"},
        {"field": "top1", "type": "quantitative", "title": "top-1", "format": ".3f"},
        {"field": "delta", "type": "quantitative", "title": "vs unquantized", "format": "+.3f"},
    ],
)

worst = max(r["componentDiffs"], key=lambda d: d["maxAbs"])
spec = {
    "$schema": "https://vega.github.io/schema/vega-lite/v5.json",
    "background": ZINC950,
    "padding": 18,
    "title": {
        "text": "The embeddings are not reproducible, and no quantizer fixes the arm that notices",
        "subtitle": [
            f"Same text, same model: vector components move by up to {worst['maxAbs']:.1e} between calls. Float32 rounding at"
            " these magnitudes would be ~6e-10, so this",
            "is provider-side nondeterminism, not arithmetic. Every arm sees the same noise; only the arm whose target sits"
            " mid-list is close enough to a rival to change rank.",
        ],
        "anchor": "start",
        "color": ZINC100,
        "fontSize": 15,
        "subtitleColor": ZINC400,
        "subtitleFontSize": 11,
        "offset": 14,
    },
    "config": {
        "axis": axis,
        "legend": {
            "labelColor": ZINC100,
            "titleColor": ZINC400,
            "labelFontSize": 10,
            "titleFontSize": 10,
            "orient": "right",
        },
        "view": {"stroke": None},
    },
    # The color resolve has to be declared on the INNER vconcat as well. Without
    # it the two matrices share one scale, the count ramp swallows the diverging
    # one, and the legend title reads as both encodings concatenated.
    "hconcat": [
        left,
        {"vconcat": [top, bottom], "spacing": 34, "resolve": {"scale": {"color": "independent"}}},
    ],
    "spacing": 44,
    "resolve": {"scale": {"color": "independent"}},
}

svg = vl_convert.vegalite_to_svg(json.dumps(spec))
out = ROOT.parent / "assets" / "embedding-stability.svg"
out.write_text(svg)
print(f"wrote {out}")
print(f"noise band {noise_lo:.2e} - {noise_hi:.2e}, worst component drift {worst['maxAbs']:.3e} ({worst['pair']} {worst['blockId']})")
for d in margins:
    print(
        f"  {d['arm']:24s} margin {d['margin']:.3e}  {d['ratio']:5.1f}x noise"
        f"  target rank {int(d['rank'])}  inside noise {d['under']:.1%}"
    )
for arm in ARM_ORDER:
    fs = r["firstStable"][arm]
    print(f"  {ARM_LABELS[arm]:24s} smallest stable step {fs['smallestStableStep']}  top-1 unquantized {fs['top1Unquantized']:.4f}")
