from __future__ import annotations

from typing import Any

import numpy as np


def find_image_bubbles(
    image,
    *,
    min_size: int = 60,
    exclude_right: float = 0.78,
    cell: int = 8,
    fill: float = 0.58,
) -> list[dict[str, Any]]:
    """Find large picture-like rectangles in a WeChat message pane.

    WeChat 4.x renders no accessible UI tree, so the only stable signal is the
    picture itself: one solid block with content all the way to its edges.
    Text bubbles, avatars, timestamps and the input box are far smaller than
    ``min_size`` or have a uniform ring, so they fall out of the filter.
    """
    rgb = image.convert("RGB")
    array = np.asarray(rgb, dtype=np.int16)
    height, width = array.shape[:2]
    if height < min_size or width < min_size:
        return []

    # The pane background is one flat colour; take the most common 8-level bin.
    quantized = (array // 8).astype(np.int32)
    codes = quantized[..., 0] * 1024 + quantized[..., 1] * 32 + quantized[..., 2]
    counts = np.bincount(codes.ravel(), minlength=32768)
    background_code = int(counts.argmax())
    background = np.array(
        [
            (background_code // 1024) * 8 + 4,
            ((background_code // 32) % 32) * 8 + 4,
            (background_code % 32) * 8 + 4,
        ],
        dtype=np.int16,
    )
    mask = np.abs(array - background).max(axis=2) > 7

    grid_height = height // cell
    grid_width = width // cell
    if grid_height < 4 or grid_width < 4:
        return []
    grid = mask[: grid_height * cell, : grid_width * cell].reshape(
        grid_height, cell, grid_width, cell
    ).mean(axis=(1, 3))
    filled = grid >= fill

    visited = np.zeros_like(filled, dtype=bool)
    boxes: list[dict[str, Any]] = []
    for start_y, start_x in np.argwhere(filled):
        if visited[start_y, start_x]:
            continue
        stack = [(int(start_y), int(start_x))]
        visited[start_y, start_x] = True
        cells: list[tuple[int, int]] = []
        while stack:
            y, x = stack.pop()
            cells.append((y, x))
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < grid_height and 0 <= nx < grid_width:
                    if filled[ny, nx] and not visited[ny, nx]:
                        visited[ny, nx] = True
                        stack.append((ny, nx))
        ys = [item[0] for item in cells]
        xs = [item[1] for item in cells]
        gx1, gx2 = min(xs), max(xs)
        gy1, gy2 = min(ys), max(ys)
        box_width = (gx2 - gx1 + 1) * cell
        box_height = (gy2 - gy1 + 1) * cell
        if box_width < min_size or box_height < min_size:
            continue
        if box_width > width * 0.94 or box_height > height * 0.94:
            continue
        bbox_cells = (gx2 - gx1 + 1) * (gy2 - gy1 + 1)
        if len(cells) / max(1, bbox_cells) < 0.52:
            continue
        x1, y1 = gx1 * cell, gy1 * cell
        x2, y2 = min(width, (gx2 + 1) * cell), min(height, (gy2 + 1) * cell)
        center_x = (x1 + x2) / 2
        # Our own messages sit on the far right; collecting them would loop.
        if center_x > width * exclude_right:
            continue
        crop = array[y1:y2, x1:x2]
        spread = float(crop.reshape(-1, 3).std(axis=0).mean())
        saturation = float((crop.max(axis=2) - crop.min(axis=2)).mean())
        if spread < 6.0 and saturation < 8.0:
            continue
        boxes.append(
            {
                "x1": int(x1),
                "y1": int(y1),
                "x2": int(x2),
                "y2": int(y2),
                "width": int(box_width),
                "height": int(box_height),
                "spread": round(spread, 1),
                "saturation": round(saturation, 1),
            }
        )
    boxes.sort(key=lambda item: (item["y1"], item["x1"]))
    return boxes