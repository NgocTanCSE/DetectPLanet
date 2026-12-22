"""Dataset + transforms shared by training and evaluation."""
from __future__ import annotations

import os
from typing import Any

from PIL import Image, ImageOps
from torch.utils.data import Dataset
from torchvision import transforms

IMAGENET_MEAN = (0.485, 0.456, 0.406)
IMAGENET_STD = (0.229, 0.224, 0.225)


def build_transform(
    image_size: int,
    train: bool,
    mean: tuple[float, ...] = IMAGENET_MEAN,
    std: tuple[float, ...] = IMAGENET_STD,
):
    if train:
        return transforms.Compose(
            [
                transforms.RandomResizedCrop(image_size, scale=(0.65, 1.0), ratio=(0.8, 1.25)),
                transforms.RandomHorizontalFlip(),
                transforms.RandomApply([transforms.RandomRotation(15)], p=0.5),
                transforms.ColorJitter(brightness=0.2, contrast=0.2, saturation=0.2, hue=0.02),
                transforms.ToTensor(),
                transforms.Normalize(mean, std),
            ]
        )
    return transforms.Compose(
        [
            transforms.Resize(image_size, interpolation=transforms.InterpolationMode.BICUBIC),
            transforms.CenterCrop(image_size),
            transforms.ToTensor(),
            transforms.Normalize(mean, std),
        ]
    )


class LeafDataset(Dataset):
    """Manifest rows -> (image tensor, label index, path)."""

    def __init__(
        self,
        rows: list[dict[str, Any]],
        class_to_idx: dict[str, int],
        image_size: int = 224,
        train: bool = False,
        mean: tuple[float, ...] = IMAGENET_MEAN,
        std: tuple[float, ...] = IMAGENET_STD,
    ) -> None:
        self.rows = rows
        self.class_to_idx = class_to_idx
        self.image_size = image_size
        self.train = train
        self.transform = build_transform(image_size, train, mean, std)

    def __len__(self) -> int:
        return len(self.rows)

    def __getitem__(self, index: int):
        row = self.rows[index]
        path = row["path"]
        if not os.path.isfile(path):
            raise FileNotFoundError(
                f"image not found: {path} — re-run build_manifest.py on this machine/Colab"
            )
        with Image.open(path) as img:
            img = ImageOps.exif_transpose(img).convert("RGB")
        tensor = self.transform(img)
        label = self.class_to_idx[row["label"]]
        return tensor, label, path


def rows_for_split(
    manifest_rows: list[dict[str, Any]],
    split_payload: dict[str, Any],
    key: str = "test",
) -> list[dict[str, Any]]:
    by_id = {row["image_id"]: row for row in manifest_rows}
    ids = split_payload.get(key, [])
    missing = [image_id for image_id in ids if image_id not in by_id]
    if missing:
        raise SystemExit(
            f"split references {len(missing)} images missing from manifest, e.g. {missing[0]}"
        )
    return [by_id[image_id] for image_id in ids]
