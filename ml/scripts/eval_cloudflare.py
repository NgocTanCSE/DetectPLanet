#!/usr/bin/env python3
"""Evaluate the current Cloudflare Workers AI baseline on a manifest split.

This mirrors the DetectPLanet `/analyze` path (CF_VISION_PROMPT + crop hint Lúa)
so the new local model can be compared against the baseline on the SAME locked
images. Requires env vars:
  CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN
Optional:
  CLOUDFLARE_VISION_MODEL (default @cf/meta/llama-4-scout-17b-16e-instruct)

WARNING: this sends images to Cloudflare and consumes quota. Use --max-images
for a quick smoke run; for the final report run on the full split.

Example:
    python ml/scripts/eval_cloudflare.py \
        --config ml/configs/rice.yaml \
        --manifest ml/data/manifests/rice.csv \
        --split-json ml/data/splits/external.json \
        --out ml/outputs/metrics/cloudflare_external.json \
        --predictions-csv ml/outputs/metrics/cloudflare_external.csv
"""
from __future__ import annotations

import argparse
import base64
import csv
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.metrics import classification_report, confusion_matrix

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import load_config, load_json, read_manifest, write_json  # noqa: E402
from dataset import rows_for_split  # noqa: E402

CF_VISION_PROMPT = (
    'Bạn là chuyên gia bệnh học thực vật. Hãy phân tích ảnh lá cây và CHỈ xuất một object JSON, '
    'không markdown, không lời dẫn, không giải thích. Schema (các giá trị dưới đây chỉ là KIỂU dữ liệu — hãy thay bằng kết quả thật): '
    '{"crop":"tên khoa học của cây","crop_label":"tên cây tiếng Việt","disease":"tên bệnh tiếng Anh, hoặc None nếu lá khỏe",'
    '"disease_label":"tên bệnh tiếng Việt, hoặc Không phát hiện bệnh nếu lá khỏe","pathogen":"tác nhân gây bệnh, để trống nếu không rõ",'
    '"severity":"healthy|warning|danger","confidence":<số 0-100>,"recommendation":"lời khuyên xử lý ngắn gọn bằng tiếng Việt",'
    '"regions":[{"top":"<phần trăm>","left":"<phần trăm>","confidence":<số 0-100>,"severity":"healthy|warning|danger"}],'
    '"topk":[{"label":"tên bệnh","display_label":"tên tiếng Việt","score":<số 0-100>}]}. '
    'Quy tắc: "regions" là vị trí ƯỚC TÍNH của vùng bất thường trên lá — nếu lá khỏe hoặc không thấy rõ thì "regions":[] và KHÔNG bịa vị trí. '
    'Lá khỏe: confidence=100, severity="healthy", disease="None", disease_label="Không phát hiện bệnh", regions=[]. '
    'Chỉ nhận diện loài cây THỰC SỰ thấy trong ảnh — không mặc định là cà chua; nếu ảnh không rõ loài, '
    'dùng crop="unknown" và crop_label="Chưa xác định". '
    'Trả lời bằng JSON thuần, bắt đầu bằng { và kết thúc bằng }.'
)
CROP_HINT = (
    ' NGƯỜI DÙNG ĐÃ XÁC NHẬN ảnh này là lá Lúa (Oryza sativa). '
    'Hãy chẩn đoán bệnh trên ĐÚNG loại cây này: đặt "crop":"rice", "crop_label":"Lúa", '
    'và chỉ nêu các bệnh phổ biến trên cây này. Tuyệt đối không đổi sang loài cây khác.'
)


def extract_first_json(text: str) -> dict[str, Any] | None:
    if not isinstance(text, str):
        return None
    start = text.find("{")
    if start < 0:
        return None
    depth = 0
    in_string = False
    escaped = False
    for i in range(start, len(text)):
        c = text[i]
        if in_string:
            if escaped:
                escaped = False
            elif c == "\\":
                escaped = True
            elif c == '"':
                in_string = False
            continue
        if c == '"':
            in_string = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                try:
                    data = json.loads(text[start : i + 1])
                except json.JSONDecodeError:
                    return None
                return data if isinstance(data, dict) else None
    return None


def parse_llm_json(text: str) -> dict[str, Any] | None:
    if not isinstance(text, str) or not text.strip():
        return None
    data = extract_first_json(text)
    if data is not None:
        return data
    try:
        decoded = json.loads(text)
        return decoded if isinstance(decoded, dict) else None
    except json.JSONDecodeError:
        return None


def canonical_label(parsed: dict[str, Any]) -> str:
    disease = str(parsed.get("disease", "")).strip().lower()
    vi = str(parsed.get("disease_label", "")).strip().lower()
    severity = str(parsed.get("severity", "")).strip().lower()
    combined = f"{disease} {vi}"
    if severity == "healthy" or disease in {"none", "healthy", "không phát hiện bệnh"} or "không phát hiện bệnh" in vi:
        return "healthy"
    if "bacterial" in combined or "bạc lá" in combined or "blight" in combined and "bacterial" in combined:
        return "bacterial_blight"
    if "blast" in combined or "đạo ôn" in combined:
        return "blast"
    if "brown" in combined or "đốm nâu" in combined:
        return "brown_spot"
    if "tungro" in combined or "vàng lùn" in combined:
        return "tungro"
    return "other"


def call_cloudflare(
    account_id: str,
    token: str,
    model: str,
    image_path: str,
    timeout: int = 90,
) -> dict[str, Any]:
    raw = Path(image_path).read_bytes()
    suffix = Path(image_path).suffix.lower().lstrip(".")
    mime = "image/png" if suffix == "png" else "image/webp" if suffix == "webp" else "image/jpeg"
    data_url = f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"
    payload = {
        "prompt": CF_VISION_PROMPT + CROP_HINT,
        "image": data_url,
        "max_tokens": 2048,
        "temperature": 0.3,
    }
    url = (
        "https://api.cloudflare.com/client/v4/accounts/"
        f"{account_id}/ai/run/{model}"
    )
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {token}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        return {"ok": False, "error": str(exc)}
    if not body.get("success"):
        errors = body.get("errors") or []
        message = errors[0].get("message") if errors and isinstance(errors[0], dict) else "unknown"
        return {"ok": False, "error": str(message)}
    output = (body.get("result") or {}).get("response", "")
    parsed = output if isinstance(output, dict) else parse_llm_json(str(output))
    if not parsed:
        return {"ok": False, "error": "unparsable model output", "raw": str(output)[:300]}
    return {"ok": True, "parsed": parsed}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--split-json", required=True)
    parser.add_argument("--key", default="test")
    parser.add_argument("--out", required=True)
    parser.add_argument("--predictions-csv", default=None)
    parser.add_argument("--max-images", type=int, default=0)
    parser.add_argument("--delay", type=float, default=0.5)
    parser.add_argument("--retries", type=int, default=2)
    parser.add_argument("--model", default=os.getenv(
        "CLOUDFLARE_VISION_MODEL", "@cf/meta/llama-4-scout-17b-16e-instruct"
    ))
    parser.add_argument("--account-id", default=os.getenv("CLOUDFLARE_ACCOUNT_ID", ""))
    parser.add_argument("--token", default=os.getenv("CLOUDFLARE_API_TOKEN", ""))
    args = parser.parse_args()

    if not args.account_id or not args.token:
        raise SystemExit("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN env vars.")

    config = load_config(args.config)
    classes = list(config["classes"])
    manifest_rows = read_manifest(args.manifest)
    split_payload = load_json(args.split_json)
    rows = rows_for_split(manifest_rows, split_payload, args.key)
    if args.max_images and args.max_images > 0:
        rows = rows[: args.max_images]
    if not rows:
        raise SystemExit("empty split")

    records: list[dict[str, Any]] = []
    for i, row in enumerate(rows, 1):
        last: dict[str, Any] = {}
        for attempt in range(1, max(1, args.retries) + 1):
            started = time.time()
            last = call_cloudflare(
                args.account_id, args.token, args.model, row["path"]
            )
            if last.get("ok"):
                parsed = last["parsed"]
                confidence = parsed.get("confidence", 0)
                try:
                    confidence = float(confidence)
                    if confidence <= 1.0:
                        confidence *= 100.0
                except (TypeError, ValueError):
                    confidence = 0.0
                records.append(
                    {
                        "path": row["path"],
                        "true_label": row["label"],
                        "pred_label": canonical_label(parsed),
                        "confidence": round(min(100.0, max(0.0, confidence)), 1),
                        "latency_ms": int((time.time() - started) * 1000),
                        "error": "",
                        "raw_disease": parsed.get("disease"),
                        "raw_disease_label": parsed.get("disease_label"),
                    }
                )
                break
            last["error"] = str(last.get("error", "unknown"))
            time.sleep(attempt)
        else:
            records.append(
                {
                    "path": row["path"],
                    "true_label": row["label"],
                    "pred_label": "error",
                    "confidence": 0.0,
                    "latency_ms": 0,
                    "error": last.get("error", "failed"),
                    "raw_disease": None,
                    "raw_disease_label": None,
                }
            )
        if i % 10 == 0 or i == len(rows):
            print(f"  {i}/{len(rows)} done")
        if i < len(rows):
            time.sleep(max(0.0, args.delay))

    y_true_names = [r["true_label"] for r in records]
    y_pred_names = [r["pred_label"] for r in records]
    label_names = classes + ["other", "error"]
    idx = {name: i for i, name in enumerate(label_names)}
    y_true = np.asarray([idx.get(n, idx["other"]) for n in y_true_names], dtype=np.int64)
    y_pred = np.asarray([idx.get(n, idx["other"]) for n in y_pred_names], dtype=np.int64)
    report_dict = classification_report(
        y_true,
        y_pred,
        labels=list(range(len(label_names))),
        target_names=label_names,
        output_dict=True,
        zero_division=0,
    )
    n = len(records)
    correct = int((y_true == y_pred).sum())
    errors = int(sum(1 for r in records if r["error"]))
    metrics = {
        "model": args.model,
        "split_json": args.split_json,
        "n": n,
        "n_errors": errors,
        "accuracy": float(correct / n) if n else 0.0,
        "macro_f1": float(report_dict["macro avg"]["f1-score"]),
        "balanced_accuracy": float(report_dict["macro avg"]["recall"]),
        "per_class": report_dict,
        "confusion_matrix": confusion_matrix(
            y_true, y_pred, labels=list(range(len(label_names)))
        ).tolist(),
        "label_order": label_names,
        "mean_confidence": float(np.mean([r["confidence"] for r in records])) if records else None,
        "mean_latency_ms": float(np.mean([r["latency_ms"] for r in records])) if records else None,
    }
    write_json(args.out, metrics)
    write_json(Path(args.out).with_suffix(".predictions.json"), records)

    if args.predictions_csv:
        csv_path = Path(args.predictions_csv)
        csv_path.parent.mkdir(parents=True, exist_ok=True)
        with open(csv_path, "w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(
                f,
                fieldnames=[
                    "path",
                    "true_label",
                    "pred_label",
                    "confidence",
                    "latency_ms",
                    "error",
                    "raw_disease",
                    "raw_disease_label",
                ],
            )
            writer.writeheader()
            writer.writerows(records)

    print(
        f"Cloudflare baseline n={n} errors={errors} acc={metrics['accuracy']:.4f} "
        f"macroF1={metrics['macro_f1']:.4f} mean_conf={metrics['mean_confidence']}"
    )
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
