"""Scatter of each Narrator's judged score against its time and its cost per turn, from `narrator-games report`."""

import json
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

LABELS = {
    "opus-low": "Opus 5.5 (low)",
    "gemini-flash-medium": "Gemini 3.8 Flash (medium)",
    "sonnet-low": "Sonnet 5.5 (low)",
    "sol-medium": "Sol (medium)",
    "terra-medium": "Terra (medium)",
    "tuned-fast-2b": "Tuned fast 2B (CPU)",
}


def main(report_path: str, out_path: str) -> None:
    rows = [row for row in json.load(open(report_path)) if row.get("turnScore") is not None]
    fig, axes = plt.subplots(1, 2, figsize=(13, 5.5), sharey=True)
    panels = [
        ("narratorSecP50", "Narrator time per turn, p50 (s)", False),
        ("narratorUsdPerTurn", "Narrator cost per turn (USD, log)", True),
    ]
    for ax, (key, label, log) in zip(axes, panels):
        for row in rows:
            x = row[key]
            if log:
                x = max(x, 1e-4)
            ax.errorbar(x, row["turnScore"], yerr=row.get("turnScoreSe") or 0, fmt="o", ms=8, capsize=4)
            ax.annotate(LABELS.get(row["arm"], row["arm"]), (x, row["turnScore"]), textcoords="offset points",
                        xytext=(7, 5), fontsize=9)
        if log:
            ax.set_xscale("log")
        ax.set_xlabel(label)
        ax.grid(alpha=0.3)
    axes[0].set_ylabel("Blind judge score per turn (/25, Astra + Fable)")
    fig.suptitle("Narrator finalists over long games: score vs time and cost (bars: ±1 SE across games)")
    fig.tight_layout()
    fig.savefig(out_path, dpi=150)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
