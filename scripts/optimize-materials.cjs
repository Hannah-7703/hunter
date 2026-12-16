// Run manually with the project's existing sharp installation; no build-time conversion.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const root = path.resolve(__dirname, '..');

async function main() {
  const sources = ['nodes', 'holding'].flatMap(folder => {
    const directory = path.join(root, 'public/assets', folder);
    return fs.readdirSync(directory, { recursive: true }).filter(file => file.endsWith('.png'))
      .map(file => '/assets/' + folder + '/' + file.replaceAll('\\', '/'));
  }).sort();
  const mapping = {}, report = [];
  const outputs = [];
  for (const source of sources) {
    const input = path.join(root, 'public', source.slice(1));
    const buffer = await sharp(input).webp({ lossless: true, alphaQuality: 100, effort: 6 }).toBuffer();
    const before = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const after = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual(after.info, before.info, 'Dimensions and decoded format must match: ' + source);
    for (let i = 0; i < before.data.length; i += 4) {
      assert.equal(after.data[i + 3], before.data[i + 3], 'Alpha mismatch: ' + source);
      if (before.data[i + 3] !== 0) for (let c = 0; c < 3; c++) {
        assert.equal(after.data[i + c], before.data[i + c], 'Visible RGB mismatch: ' + source);
      }
    }
    const originalBytes = fs.statSync(input).size;
    const smaller = buffer.length < originalBytes;
    const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    const output = smaller ? source.replace('.png', '.' + hash + '.webp') : source;
    mapping[source] = output;
    if (smaller) outputs.push({ output, buffer });
    report.push({ source, output, width: before.info.width, height: before.info.height,
      originalBytes, servedBytes: smaller ? buffer.length : originalBytes, visiblePixelsAndAlphaEqual: true });
  }
  // Write only after every source passes pixel verification. Preserve original PNGs.
  for (const { output, buffer } of outputs) fs.writeFileSync(path.join(root, 'public', output.slice(1)), buffer);
  fs.writeFileSync(path.join(root, 'src/lib/optimizedMaterialAssets.json'), JSON.stringify(mapping, null, 2) + '\n');
  fs.writeFileSync(path.join(root, 'devlog/material-optimization-20261216.json'), JSON.stringify(report, null, 2) + '\n');
  const originalBytes = report.reduce((sum, row) => sum + row.originalBytes, 0);
  const servedBytes = report.reduce((sum, row) => sum + row.servedBytes, 0);
  console.log(JSON.stringify({ images: report.length, converted: outputs.length, originalBytes, servedBytes,
    reductionPercent: Number(((1 - servedBytes / originalBytes) * 100).toFixed(1)), allVisiblePixelsAndAlphaEqual: true }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
