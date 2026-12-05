"""Prepare a provider-compatible alpha mask and retain the parent's unedited pixels."""

from pathlib import Path

from PIL import Image, ImageOps


def prepare_mask(path: Path, coordinates: tuple[int, int, int, int], directory: Path) -> tuple[Path, Path]:
    original, mask_path = directory / "edit-original.png", directory / "edit-mask.png"
    with Image.open(path) as loaded:
        image = ImageOps.exif_transpose(loaded).convert("RGBA")
        width, height = image.size
        left, top, right, bottom = coordinates
        box = (
            width * left // 10000,
            height * top // 10000,
            (width * right + 9999) // 10000,
            (height * bottom + 9999) // 10000,
        )
        mask = Image.new("RGBA", image.size, (255, 255, 255, 255))
        mask.paste((255, 255, 255, 0), box)
        image.save(original)
        mask.save(mask_path)
    return original, mask_path


def composite_region(directory: Path, generated: Path) -> Path:
    output = directory / "edited-region.png"
    with (
        Image.open(directory / "edit-original.png") as original,
        Image.open(directory / "edit-mask.png") as mask,
        Image.open(generated) as proposal,
    ):
        aligned = ImageOps.fit(proposal.convert("RGBA"), original.size, method=Image.Resampling.LANCZOS)
        Image.composite(original, aligned, mask.getchannel("A")).save(output)
    return output
