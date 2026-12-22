"""Model construction / checkpoint loading helpers (timm)."""
from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import torch
from torch.utils.data import DataLoader


def create_model(
    arch: str,
    num_classes: int,
    image_size: int = 224,
    pretrained: bool = False,
):
    import timm

    try:
        return timm.create_model(
            arch,
            pretrained=pretrained,
            num_classes=num_classes,
            img_size=image_size,
        )
    except TypeError:
        return timm.create_model(
            arch,
            pretrained=pretrained,
            num_classes=num_classes,
        )


def load_checkpoint(path: str | Path, device: torch.device | str = "cpu"):
    ckpt = torch.load(path, map_location="cpu", weights_only=False)
    arch = ckpt["arch"]
    classes = list(ckpt["classes"])
    image_size = int(ckpt.get("image_size", 224))
    model = create_model(arch, len(classes), image_size, pretrained=False)
    model.load_state_dict(ckpt["state_dict"])
    model.to(device)
    model.eval()
    return model, ckpt


def collect_outputs(
    model: torch.nn.Module,
    loader: DataLoader,
    device: torch.device,
    use_amp: bool = False,
) -> tuple[np.ndarray, np.ndarray, list[str]]:
    """Run model in eval mode and return (logits, labels, paths)."""
    model.eval()
    logits_list: list[np.ndarray] = []
    labels_list: list[int] = []
    paths: list[str] = []
    device_type = "cuda" if device.type == "cuda" else "cpu"
    with torch.no_grad():
        for images, labels, batch_paths in loader:
            images = images.to(device, non_blocking=True)
            with torch.amp.autocast(device_type, enabled=use_amp):
                logits = model(images)
            logits_list.append(logits.float().cpu().numpy())
            labels_list.extend(int(v) for v in labels.tolist())
            paths.extend(list(batch_paths))
    if not logits_list:
        return np.zeros((0, 0), dtype=np.float32), np.asarray(labels_list), paths
    return np.concatenate(logits_list, axis=0), np.asarray(labels_list, dtype=np.int64), paths
