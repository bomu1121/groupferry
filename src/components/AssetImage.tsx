import { useEffect, useState } from "react";
import { api } from "../api";
import type { Asset } from "../types";

/** Lists already carry a 480px thumb; the modal upgrades to full bytes. */
export function useFullAssetUrl(asset?: Asset | null): string {
  const [src, setSrc] = useState(asset?.url ?? "");
  useEffect(() => {
    setSrc(asset?.url ?? "");
    if (!asset?.id) return;
    let alive = true;
    void api
      .assetUrl(asset.id, "full")
      .then((url) => {
        if (alive) setSrc(url);
      })
      .catch(() => {
        // The thumb stays visible when the original file is gone.
      });
    return () => {
      alive = false;
    };
  }, [asset?.id, asset?.url]);
  return src;
}

export function AssetImage({
  asset,
  alt,
  className,
  draggable = false
}: {
  asset?: Asset | null;
  alt: string;
  className?: string;
  draggable?: boolean;
}) {
  const src = useFullAssetUrl(asset);
  if (!src) return null;
  return <img className={className} src={src} alt={alt} draggable={draggable} />;
}
