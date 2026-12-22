#!/usr/bin/env python3
"""Export a trained checkpoint to ONNX and verify numerical parity.

Outputs in --out-dir:
  model.onnx
  model_meta.json     classes, image_size, mean/std, temperature, threshold, metrics
  onnx_parity.json    max abs diff between torch softmax and onnxruntime softmax

Example:
    python ml/scripts/export_onnx.py \
        --checkpoint ml/outputs/runs/dinov2_linear_probe/best.pt \
        --out-dir ml/outputs/export/dinov2_linear_probe
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import softmax_np, write_json  # noqa: E402
from modeling import load_checkpoint  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--opset", type=int, default=17)
    parser.add_argument("--no-verify", action="store_true")
    args = parser.parse_args()

    device = torch.device("cpu")
    model, ckpt = load_checkpoint(args.checkpoint, device=device)
    model.eval()
    image_size = int(ckpt.get("image_size", 224))
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    onnx_path = out_dir / "model.onnx"

    dummy = torch.randn(1, 3, image_size, image_size, dtype=torch.float32)
    export_kwargs = dict(
        export_params=True,
        opset_version=args.opset,
        do_constant_folding=True,
        input_names=["input"],
        output_names=["logits"],
        dynamic_axes={"input": {0: "batch"}, "logits": {0: "batch"}},
    )
    try:
        torch.onnx.export(model, dummy, str(onnx_path), dynamo=False, **export_kwargs)
    except TypeError:
        # Older torch versions do not have the `dynamo` keyword.
        torch.onnx.export(model, dummy, str(onnx_path), **export_kwargs)

    meta = {
        "arch": ckpt.get("arch"),
        "classes": ckpt.get("classes"),
        "image_size": image_size,
        "mean": ckpt.get("mean", [0.485, 0.456, 0.406]),
        "std": ckpt.get("std", [0.229, 0.224, 0.225]),
        "temperature": ckpt.get("temperature", 1.0),
        "threshold": ckpt.get("threshold", 0.9),
        "mode": ckpt.get("mode"),
        "trained_at": ckpt.get("trained_at"),
        "metrics": ckpt.get("metrics", {}),
        "onnx_input": "float32 [batch, 3, H, W], RGB normalized",
        "onnx_output": "float32 [batch, num_classes] raw logits",
        "calibration": "apply softmax(logits / temperature) in serving",
        "abstention": "if max(softmax) < threshold return uncertain / fallback",
    }
    write_json(out_dir / "model_meta.json", meta)

    parity = {"verified": False, "reason": "skipped"}
    if not args.no_verify:
        try:
            import onnxruntime as ort

            session = ort.InferenceSession(
                str(onnx_path), providers=["CPUExecutionProvider"]
            )
            batch = torch.randn(4, 3, image_size, image_size)
            with torch.no_grad():
                torch_logits = model(batch).cpu().numpy()
            onnx_logits = session.run(["logits"], {"input": batch.numpy()})[0]
            temperature = float(ckpt.get("temperature", 1.0))
            torch_probs = softmax_np(torch_logits, temperature)
            onnx_probs = softmax_np(onnx_logits, temperature)
            max_prob_diff = float(np.max(np.abs(torch_probs - onnx_probs)))
            top1_agree = float((torch_probs.argmax(1) == onnx_probs.argmax(1)).mean())
            parity = {
                "verified": True,
                "max_abs_prob_diff": max_prob_diff,
                "top1_agreement": top1_agree,
                "batch": 4,
            }
            print(
                f"ONNX parity: max_abs_prob_diff={max_prob_diff:.2e} "
                f"top1_agreement={top1_agree:.2f}"
            )
        except Exception as exc:  # noqa: BLE001
            parity = {"verified": False, "reason": f"{type(exc).__name__}: {exc}"}
            print(f"[warn] ONNX verification skipped/failed: {exc}")

    write_json(out_dir / "onnx_parity.json", parity)
    print(f"wrote {onnx_path} ({onnx_path.stat().st_size / 1e6:.1f} MB)")
    print(f"wrote {out_dir / 'model_meta.json'}")


if __name__ == "__main__":
    main()
