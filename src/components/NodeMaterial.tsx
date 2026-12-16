'use client';

import { useState } from 'react';
import { getMaterialSrc } from '@/lib/assetManifest';

type NodeMaterialProps = {
  alt: string;
  asset: string;
  size: number;
};

export function NodeMaterial({ alt, asset, size }: NodeMaterialProps) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return <span className="node-material node-material--fallback" style={{ width: size, height: size }} aria-label={`${alt}贴图加载失败`} />;
  }

  return (
    <span className="node-material" style={{ width: size, height: size }}>
      <img src={getMaterialSrc(asset)} alt={alt} draggable={false} onError={() => setFailed(true)} />
    </span>
  );
}
