import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import JSZip from 'jszip';
import { validateUpload } from './upload.js';

async function refuse(zip: JSZip, message: RegExp) {
  const dir = await mkdtemp(path.join(tmpdir(), 'upload-test-'));
  try {
    await writeFile(
      path.join(dir, 'upload'),
      await zip.generateAsync({ type: 'nodebuffer', platform: 'UNIX' }),
    );
    await assert.rejects(validateUpload(dir), message);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('only a checked, root-level staging package can reach the validator', async () => {
  await refuse(new JSZip().file('readme.md', 'wrong zip'), /staging ZIP/);
  await refuse(new JSZip().file('append-manifest.json', '{}').file('SHA256SUMS.json', '{}'), /v5.1/);
  const manifest = JSON.stringify({ package_format: 'water-compact-append-handoff-v2', countries: [] });
  await refuse(
    new JSZip()
      .file('append-manifest.json', manifest)
      .file('SHA256SUMS.json', '{"files":[]}')
      .file('extra.pdf', 'unexpected'),
    /checksum manifest/,
  );
});

test('rejects links, traversal, duplicate names, excess entries and disguised workbooks', async () => {
  await refuse(new JSZip().file('link.pdf', 'target', { unixPermissions: 0o120777 }), /links/);
  await refuse(new JSZip().file('../outside.json', 'x', { createFolders: false }), /path/i);
  await refuse(new JSZip().file('a.pdf', 'x').file('A.pdf', 'y'), /duplicate/);
  const zip = new JSZip();
  for (let i = 0; i < 501; ++i) zip.file(i + '.json', '{}');
  await refuse(zip, /entry count/);
  await refuse(new JSZip().file('fake.xlsx', 'hello'), /zip|signature|central directory|end of file/i);
});
