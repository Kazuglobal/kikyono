import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import sharp from 'sharp';

// Check the files that will actually be published. Never log the metadata itself.
export function checkImageMetadata(file, metadata) {
  for (const tag of ['exif', 'iptc', 'xmp', 'tifftagPhotoshop', 'comments']) {
    assert.ok(!metadata[tag]?.length, 'Remove embedded ' + tag + ' before publishing: ' + file);
  }
}

export async function verifyDistribution(root) {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  assert.ok(!/<style\b|\son\w+\s*=|<script(?![^>]*\b(?:src\s*=|type="application\/ld\+json"))/i.test(html),
    'Production HTML must work without inline scripts, styles or event handlers');

  const allowed = new Set(['index.html', 'apple-touch-icon.png', 'favicon.ico', 'robots.txt', 'sitemap.xml']);
  if (existsSync(join(root, '3rdpartylicenses.txt'))) allowed.add('3rdpartylicenses.txt');
  let publicCode = html;
  for (const [kind, attribute] of [['script', 'src'], ['link', 'href']]) {
    const tags = html.match(new RegExp('<' + kind + '\\b[^>]*\\b' + attribute + '="[^"]+"[^>]*>', 'gi')) || [];
    const resources = kind === 'link' ? tags.filter(tag => /\brel="stylesheet"/i.test(tag)) : tags;
    assert.ok(resources.length, 'Missing production ' + kind);
    for (const tag of resources) {
      const file = tag.match(new RegExp(attribute + '="([^"]+)"'))[1];
      assert.match(file, /^[\w-]+\.(js|css)$/, 'Unexpected external script or stylesheet');
      const bytes = readFileSync(join(root, file));
      const integrity = 'sha384-' + createHash('sha384').update(bytes).digest('base64');
      assert.ok(tag.includes('integrity="' + integrity + '"'), 'Missing or invalid integrity for ' + file);
      allowed.add(file);
      publicCode += '\n' + bytes.toString('utf8');
    }
  }

  assert.ok(!/script\.google\.com\/macros\/|@gmail\.com|CONTACT_(?:SIGNING_KEY|GAS_URL|RECIPIENT)|BEGIN [A-Z ]*PRIVATE KEY/i.test(publicCode),
    'Private deployment details found in production code');
  for (const ref of publicCode.matchAll(/assets\/(?:images|sounds)\/[\w./-]+\.(?:svg|png|jpg|webp|mp3)/g)) {
    allowed.add(ref[0]);
  }

  const files = new Set();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    assert.ok(!entry.isSymbolicLink(), 'Public files cannot be symlinks');
    if (!entry.isFile()) continue;
    const path = relative(root, join(entry.parentPath, entry.name)).split(sep).join('/');
    assert.ok(allowed.has(path), 'Unexpected public file: ' + path);
    if (/\.(?:jpe?g|png|webp|svg)$/i.test(path)) {
      checkImageMetadata(path, await sharp(join(root, path)).metadata());
    }
    files.add(path);
  }
  for (const path of allowed) assert.ok(files.has(path), 'Missing published file: ' + path);
  console.log('Verified integrity and public file list (' + files.size + ' files).');
}
