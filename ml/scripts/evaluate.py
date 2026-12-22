#!/usr/bin/env python3
"""Evaluate a trained checkpoint on any split (grouped test or locked external).

Example:
    python ml/scripts/evaluate.py \
        --checkpoint ml/outputs/runs/dinov2_linear_probe/best.pt \
        --manifest ml/data/manifests/rice.csv \
        --split-json ml/data/splits/grouped.json \
        --out ml/outputs/runs/dinov2_linear_probe/eval_grouped.json

    python ml/scripts/evaluate.py \
        --checkpoint ml/outputs/runs/dinov2_linear_probe/best.pt \
        --manifest ml/data/manifests/rice.csv \
        --split-json ml/data/splits/external.json \
        --out ml/outputs/runs/dinov2_linear_probe/eval_external.json
"""
from __future__ import annotations

import argparse
import csv
import sys
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import DataLoader

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (  # noqa: E402
    ece_score,
    load_json,
    per_class_metrics,
    read_manifest,
    selective_report,
    softmax_np,
    write_json,
)
from dataset import LeafDataset, rows_for_split  # noqa: E402
from modeling import collect_outputs, load_checkpoint  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--split-json", required=True)
    parser.add_argument("--key", default="test")
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--threshold", type=float, default=None)
    parser.add_argument("--no-calibration", action="store_true")
    parser.add_argument("--out", required=True)
    parser.add_argument("--predictions-csv", default=None)
    args = parser.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model, ckpt = load_checkpoint(args.checkpoint, device=device)
    classes = list(ckpt["classes"])
    class_to_idx = {c: i for i, c in enumerate(classes)}
    image_size = int(ckpt.get("image_size", 224))
    mean = tuple(ckpt.get("mean", [0.485, 0.456, 0.406]))
    std = tuple(ckpt.get("std", [0.229, 0.224, 0.225]))
    temperature = 1.0 if args.no_calibration else float(ckpt.get("temperature", 1.0))
    threshold = args.threshold if args.threshold is not None else float(ckpt.get("threshold", 0.9))

    manifest_rows = read_manifest(args.manifest)
    split_payload = load_json(args.split_json)
    rows = rows_for_split(manifest_rows, split_payload, args.key)
    if not rows:
        raise SystemExit(f"split {args.split_json} has no rows under key '{args.key}'")

    ds = LeafDataset(rows, class_to_idx, image_size, train=False, mean=mean, std=std)
    loader = DataLoader(
        ds,
        batch_size=args.batch_size,
        shuffle=False,
        num_workers=max(0, args.workers),
        pin_memory=torch.cuda.is_available(),
    )
    logits, y_true, paths = collect_outputs(model, loader, device, use_amp=device.type == "cuda")
    probs_uncal = softmax_np(logits, 1.0)
    probs = softmax_np(logits, temperature)
    pred = probs.argmax(axis=1)
    conf = probs.max(axis=1)
    abstain = conf < threshold

    metrics = per_class_metrics(y_true, probs, classes)
    report = {
        "checkpoint": args.checkpoint,
        "split_json": args.split_json,
        "key": args.key,
        "n": int(len(y_true)),
        "classes": classes,
        "temperature": temperature,
        "threshold": threshold,
        "metrics": metrics,
        "ece_before": ece_score(probs_uncal, y_true),
        "ece_after": ece_score(probs, y_true),
        "selective": selective_report(probs, y_true, threshold),
        "abstain_counts": {
            "total": int(len(abstain)),
            "abstain": int(abstain.sum()),
        },
        "files": paths,
    }
    write_json(args.out, report)

    if args.predictions_csv:
        csv_path = Path(args.predictions_csv)
        csv_path.parent.mkdir(parents=True, exist_ok=True)
        with open(csv_path, "w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            writer.writerow(
                [
                    "path",
                    "true_label",
                    "pred_label",
                    "confidence",
                    "abstain",
                    "top2_label",
                    "top2_confidence",
                ]
            )
            for path, true_i, pred_i, conf_i, abstain_i, prob_row in zip(
                paths, y_true.tolist(), pred.tolist(), conf.tolist(), abstain.tolist(), probs
            ):
                order = np.argsort(-prob_row)
                second = int(order[1]) if len(order) > 1 else int(pred_i)
                writer.writerow(
                    [
                        path,
                        classes[int(true_i)],
                        classes[int(pred_i)],
                        f"{float(conf_i):.6f}",
                        int(bool(abstain_i)),
                        classes[second],
                        f"{float(prob_row[second]):.6f}",
                    ]
                )

    print(
        f"n={report['n']} acc={metrics['accuracy']:.4f} "
        f"macroF1={metrics['macro_f1']:.4f} balancedAcc={metrics['balanced_accuracy']:.4f}"
    )
    print(
        f"ECE before={report['ece_before']:.4f} after={report['ece_after']:.4f} "
        f"threshold={threshold:.3f} selective={report['selective']}"
    )
    for c in classes:
        m = metrics["per_class"].get(c, {})
        print(
            f"  {c:18s} precision={m.get('precision', 0):.3f} "
            f"recall={m.get('recall', 0):.3f} f1={m.get('f1-score', 0):.3f} "
            f"support={int(m.get('support', 0))}"
        )


if __name__ == "__main__":
    main()
