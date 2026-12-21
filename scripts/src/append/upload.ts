import { createWriteStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Writable, type Readable } from 'node:stream';
import { open, type Entry, type ZipFile } from 'yauzl';
import { V51_FORMAT } from './columns.js';
import { requireThat, validatePackage } from './package.js';

const MB = 1024 * 1024;

// The staging ZIP has a root manifest. No nested directory guessing, shared
// extraction paths, overwrites or executable archive entries.
async function unpack(filename: string, dest?: string) {
  const zip = await new Promise<ZipFile>((resolve, reject) =>
    open(filename, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (err, z) =>
      err ? reject(err) : resolve(z),
    ),
  );
  const names = new Set<string>();
  let expanded = 0;
  async function extract(entry: Entry) {
    const name = entry.fileName;
    const isDir = name.endsWith('/');
    const parts = (isDir ? name.slice(0, -1) : name).split('/');
    const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
    requireThat(
      !entry.isEncrypted() &&
        (!mode || mode === (isDir ? 0o040000 : 0o100000)) &&
        [0, 8].includes(entry.compressionMethod),
      'Encrypted files, links and special entries are unsupported',
    );
    requireThat(
      parts.length <= 10 &&
        name.length <= 240 &&
        !parts.some((p) => !p || p === '.' || p === '..' || /[\\:\x00-\x1f]/.test(p)) &&
        !names.has(name.toLowerCase()),
      'Unsafe or duplicate archive path',
    );
    names.add(name.toLowerCase());
    if (isDir) return;
    expanded += entry.uncompressedSize;
    requireThat(
      entry.uncompressedSize <= 64 * MB && expanded <= (dest ? 256 : 48) * MB,
      'The expanded archive exceeds the size limit',
    );
    if (dest) requireThat(/^[\w./-]+\.(jsonl?|xlsx|csv|pdf|md)$/.test(name), 'Unexpected staging file');
    const stream = await new Promise<Readable>((resolve, reject) =>
      zip.openReadStream(entry, (err, data) => (err ? reject(err) : resolve(data))),
    );
    if (dest) {
      const file = path.join(dest, ...parts);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await pipeline(stream, createWriteStream(file, { flags: 'wx', mode: 0o600 }));
      // Bound the inner workbook expansion before handing it to ExcelJS.
      if (name.endsWith('.xlsx')) await unpack(file);
    } else {
      await pipeline(
        stream,
        new Writable({
          write(_data, _encoding, done) {
            done();
          },
        }),
      );
    }
  }
  try {
    requireThat(
      zip.entryCount > 0 && zip.entryCount <= (dest ? 500 : 1500),
      'Unexpected archive entry count',
    );
    await new Promise<void>((resolve, reject) => {
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', (e: Entry) => {
        void extract(e).then(() => zip.readEntry(), reject);
      });
      zip.readEntry();
    });
    return [...names].filter((s) => !s.endsWith('/'));
  } finally {
    zip.close();
  }
}

export async function validateUpload(folder: string) {
  const root = path.join(folder, 'staging');
  const names = await unpack(path.join(folder, 'upload'), root);
  requireThat(
    names.includes('append-manifest.json') && names.includes('sha256sums.json'),
    'Choose a Phase 3 staging ZIP with append-manifest.json and SHA256SUMS.json at the root',
  );
  const read = async (file: string) => JSON.parse(await readFile(path.join(root, file), 'utf8'));
  const manifest = await read('append-manifest.json');
  requireThat(
    manifest.package_format === V51_FORMAT &&
      Array.isArray(manifest.countries) &&
      manifest.countries.length <= 50 &&
      manifest.countries.every(
        (c: any) =>
          typeof c.workbook_path === 'string' &&
          c.workbook_path.endsWith('.xlsx') &&
          typeof c.pdf_path === 'string' &&
          c.pdf_path.endsWith('.pdf') &&
          /^[A-Z]{3}-DOC-\d{4}-\d{3}$/.test(c.document_id),
      ),
    'Expected a v5.1 staging package',
  );
  const listed = (await read('SHA256SUMS.json')).files;
  requireThat(
    Array.isArray(listed) &&
      listed.length + 1 === names.length &&
      listed.every(
        (f) =>
          typeof f.path === 'string' && f.path !== 'SHA256SUMS.json' && names.includes(f.path.toLowerCase()),
      ),
    'The ZIP contents differ from the checksum manifest',
  );
  return validatePackage(path.join(root, 'append-manifest.json'));
}
