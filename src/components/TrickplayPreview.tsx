import { useEffect, useState } from "react";
import type { TrickplaySheet } from "../api/types.ts";
import { fetchMediaAsset, readAssetBytes } from "../player/mediaAssets.ts";

export function previewTile(sheet: TrickplaySheet, time: number) {
  const { intervalSeconds, tileWidth, tileHeight, columns, rows, spriteUrls } =
    sheet;
  if (
    ![intervalSeconds, tileWidth, tileHeight, columns, rows].every(
      (n) => Number.isInteger(n) && n > 0,
    ) ||
    tileWidth * columns > 8192 ||
    tileHeight * rows > 8192 ||
    tileWidth * tileHeight > 2_000_000
  )
    return;
  const frame = Math.floor(time / intervalSeconds);
  const offset = frame % (columns * rows);
  const url = spriteUrls?.[Math.floor(frame / (columns * rows))];
  if (url)
    return {
      url,
      x: (offset % columns) * tileWidth,
      y: Math.floor(offset / columns) * tileHeight,
      width: tileWidth,
      height: tileHeight,
    };
}

interface Props {
  sheet: TrickplaySheet;
  time: number;
}

// Only show a preview after a real image has been decoded. Keep the sprite in
// memory for adjacent tiles without exposing its signed URL as a DOM attribute.
export function TrickplayPreview({ sheet, time }: Props) {
  const tile = previewTile(sheet, time);
  const url = tile?.url;
  const [image, setImage] = useState<{ url: string; bitmap: ImageBitmap }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const { signal } = controller;
    let bitmap: ImageBitmap | undefined;
    async function load(src: string) {
      const res = await fetchMediaAsset(src, signal, undefined, 5);
      const bytes = await readAssetBytes(res, 16 * 1024 * 1024);
      const decoded = await createImageBitmap(new Blob([bytes]));
      if (signal.aborted) return decoded.close();
      bitmap = decoded;
      setImage({ url: src, bitmap });
    }
    void load(url).catch(() => {});
    return () => {
      controller.abort();
      bitmap?.close();
      setImage(undefined);
    };
  }, [url]);

  if (
    !image ||
    image.url !== url ||
    !tile ||
    image.bitmap.width < tile.x + tile.width ||
    image.bitmap.height < tile.y + tile.height
  )
    return null;
  return (
    <canvas
      data-testid="trickplay-preview"
      aria-label="Frame preview"
      role="img"
      width={tile.width}
      height={tile.height}
      ref={(canvas) => {
        canvas
          ?.getContext("2d")
          ?.drawImage(
            image.bitmap,
            tile.x,
            tile.y,
            tile.width,
            tile.height,
            0,
            0,
            tile.width,
            tile.height,
          );
      }}
    />
  );
}
