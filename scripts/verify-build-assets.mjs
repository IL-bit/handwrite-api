import { stat } from 'node:fs/promises';

const assets = [
  'dist/modules/compiler/handwriting/assets/inter.sff.json',
  'dist/modules/compiler/handwriting/assets/montserrat.sff.json',
];

for (const asset of assets) {
  const metadata = await stat(asset);
  if (!metadata.isFile() || metadata.size === 0) {
    throw new Error(`Missing compiler asset: ${asset}`);
  }
}
