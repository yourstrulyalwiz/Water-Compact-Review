import { Storage } from '@google-cloud/storage';
import { createHash } from 'node:crypto';

export function storage() {
  const privateDir = process.env.PRIVATE_OBJECT_DIR;
  if (!privateDir?.startsWith('/')) throw Error('Private App Storage is not configured');
  const [bucket, ...prefix] = privateDir.slice(1).split('/');
  const client = new Storage({
    credentials: {
      audience: 'replit',
      subject_token_type: 'access_token',
      type: 'external_account',
      token_url: 'http://127.0.0.1:1106/token',
      credential_source: {
        url: 'http://127.0.0.1:1106/credential',
        format: { type: 'json', subject_token_field_name: 'access_token' },
      },
      universe_domain: 'googleapis.com',
    },
    projectId: '',
  });
  return { bucket: client.bucket(bucket!), prefix: `${prefix.join('/')}/compact-append` };
}

// Only immutable, checksummed PDFs can be read through the document route.
// No object names or bucket identifiers come from the browser.
export async function archivedPdf(fingerprint: string, country: string, expected: string) {
  if (!/^[a-f0-9]{64}$/.test(fingerprint) || !/^[A-Z]{3}$/.test(country))
    throw Error('Invalid archived PDF reference');
  const { bucket, prefix } = storage();
  const [bytes] = await bucket.file(prefix + '/' + fingerprint + '/pdfs/' + country + '.pdf').download();
  if (createHash('sha256').update(bytes).digest('hex') !== expected)
    throw Error('Archived PDF verification failed');
  return bytes;
}
