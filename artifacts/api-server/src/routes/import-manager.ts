import { Router, raw, type IRouter } from 'express';
import { rateLimit } from 'express-rate-limit';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  liveApproval,
  liveTicket,
  matchesLiveTicket,
  productionTarget,
  type ProductionTarget,
} from '../lib/production-imports.js';

const router: IRouter = Router();
const execute = promisify(execFile);
const scripts = fileURLToPath(
  new URL(import.meta.url.endsWith('.mjs') ? '../../../scripts/' : '../../../../scripts/', import.meta.url),
);
const hash = (s: string | Buffer) => createHash('sha256').update(s).digest();
const env = process.env;
const previews = new Map<string, { binding: string; expires: number }>();
let running = false;
const commands = ['preview-compact', 'apply-compact', 'preview-dates', 'apply-dates', 'template', 'history'];

// Development and deployment use separate access and write policies.
function production() {
  return env.NODE_ENV === 'production' && env.REPLIT_DEPLOYMENT === '1';
}
function enabled() {
  return (
    env.NODE_ENV === 'development' &&
    !env.REPLIT_DEPLOYMENT &&
    env.COMPACT_APPEND_TARGET_ENV !== 'production' &&
    /^[!-~]{32,256}$/.test(env.COMPACT_IMPORT_ADMIN_KEY || '')
  );
}

function settings() {
  const url = env.COMPACT_V51_DEVELOPMENT_URL;
  const database = env.COMPACT_IMPORT_DATABASE;
  const dataset = env.COMPACT_IMPORT_DATASET;
  const operator = env.COMPACT_IMPORT_OPERATOR?.trim();
  let connected = false;
  // A separate, explicitly pinned URL is required. Never fall back to the
  // reviewer's connection or accept a database address from a request.
  if (url && url === env.DATABASE_URL && database && dataset) {
    try {
      const endpoint = (value: string) => {
        const parsed = new URL(value);
        if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw Error();
        return [parsed.hostname, parsed.port || '5432', parsed.pathname].join('/');
      };
      connected =
        !!endpoint(url) &&
        (!env.PRODUCTION_DATABASE_URL || endpoint(url) !== endpoint(env.PRODUCTION_DATABASE_URL));
    } catch {
      connected = false;
    }
  }
  const writes = connected && !!operator && env.COMPACT_IMPORT_WRITES === 'development';
  return {
    connected,
    dataset: connected ? dataset : null,
    writes,
    archive: !!env.PRIVATE_OBJECT_DIR,
    operator: writes ? operator : null,
  };
}

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!production() && !enabled()) {
    res.sendStatus(404);
    return;
  }
  next();
});
router.get('/status', (_req, res) => {
  res.json({ available: true });
});

router.use(
  rateLimit({
    windowMs: 60_000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many failed attempts. Retry in a minute.' },
  }),
);
router.use(async (req, res, next) => {
  const header = req.get('Authorization') || '';
  if (production()) {
    try {
      const target = await productionTarget(header);
      if (!target) {
        res.status(403).json({ error: 'Select Billy to open Imports.' });
        return;
      }
      res.locals.target = target;
      next();
    } catch {
      res.status(503).json({ error: 'Unable to check the active reviewer and dataset.' });
    }
    return;
  }
  if (!timingSafeEqual(hash(header), hash('Bearer ' + env.COMPACT_IMPORT_ADMIN_KEY))) {
    res.status(401).json({ error: 'Enter a valid administrator key.' });
    return;
  }
  next();
});

router.get('/access', (_req, res) => {
  const target: ProductionTarget | undefined = res.locals.target;
  res.json(
    target
      ? {
          connected: !!target.dataset,
          dataset: target.dataset,
          writes: false,
          archive: !!env.PRIVATE_OBJECT_DIR,
          operator: null,
        }
      : settings(),
  );
});

router.post(
  '/:operation',
  (req, res, next) => {
    const op = req.params.operation;
    if (!commands.includes(op)) {
      res.sendStatus(404);
      return;
    }
    if (running) {
      res.status(409).json({ error: 'An import check is running. Try again shortly.' });
      return;
    }
    if (!op.includes('-')) {
      next();
      return;
    }
    if (!req.is('application/octet-stream')) {
      res.status(415).json({ error: 'Upload a single staging ZIP or date template.' });
      return;
    }
    raw({ type: 'application/octet-stream', limit: op.endsWith('compact') ? '50mb' : '5mb', inflate: false })(
      req,
      res,
      (error) => {
        if (error) {
          res
            .status(413)
            .json({ error: 'Check the file size. The limits are 50 MB for ZIP and 5 MB for JSON.' });
          return;
        }
        next();
      },
    );
  },
  async (req, res): Promise<void> => {
    const op = String(req.params.operation);
    const target: ProductionTarget | undefined = res.locals.target;
    const config = target
      ? {
          connected: !!target.dataset,
          dataset: target.dataset,
          writes: false,
          archive: !!env.PRIVATE_OBJECT_DIR,
          operator: 'Billy (reviewer selection)',
        }
      : settings();
    const apply = op.startsWith('apply-');
    const compact = op.endsWith('-compact');
    const scope = String(req.query.scope ?? 'finalized');
    const country = String(req.query.country ?? '');
    if (!['finalized', 'global-consensus'].includes(scope) || (country && !/^[A-Z]{3}$/.test(country))) {
      res.status(400).json({ error: 'Choose a valid acceptance scope and three-letter country code.' });
      return;
    }
    if (op !== 'preview-compact' && !config.connected) {
      res.status(409).json({ error: 'An active dataset and matching database are required.' });
      return;
    }
    if (running) {
      res.status(409).json({ error: 'An import check is running. Try again shortly.' });
      return;
    }
    const bytes: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (op.includes('-') && !bytes.length) {
      res.status(400).json({ error: 'The file is empty.' });
      return;
    }
    const digest = hash(bytes).toString('hex');
    const live = target && liveApproval(target, compact ? 'compact' : 'dates', scope, country, digest);
    const writable = (live ? live.enabled : config.writes) && (!compact || config.archive);
    const session = req.get('Authorization') || '';
    const binding = hash(
      JSON.stringify([
        compact,
        scope,
        country,
        digest,
        config,
        env.COMPACT_V51_DEVELOPMENT_URL,
        env.PRIVATE_OBJECT_DIR,
        env.COMPACT_IMPORT_ADMIN_KEY,
      ]),
    ).toString('hex');
    for (const [key, preview] of previews) if (preview.expires <= Date.now()) previews.delete(key);
    let reason = '';
    if (apply) {
      if (!writable) {
        res.status(403).json({ error: 'This file is not approved for import.' });
        return;
      }
      const ticket = req.get('X-Compact-Preview') || '';
      try {
        reason = decodeURIComponent(req.get('X-Compact-Reason') || '').trim();
      } catch {
        /* rejected below */
      }
      if (
        (live
          ? !matchesLiveTicket(ticket, live.approvalId, session)
          : previews.get(ticket)?.binding !== binding) ||
        req.get('X-Compact-Confirm') !== (live ? 'IMPORT LIVE' : 'APPLY') ||
        !reason ||
        reason.length > 500 ||
        /[\x00-\x1F]/.test(reason)
      ) {
        res.status(409).json({ error: 'Preview the same file again, give a reason and confirm the change.' });
        return;
      }
      previews.delete(ticket);
    }
    running = true;
    let stdout: string;
    let folder: string | undefined;
    try {
      folder = await mkdtemp(path.join(tmpdir(), 'compact-import-'));
      if (bytes.length) await writeFile(path.join(folder, 'upload'), bytes, { flag: 'wx', mode: 0o600 });
      ({ stdout } = await execute(
        process.execPath,
        [
          '--max-old-space-size=1024',
          ...(target ? ['dist/import-manager.mjs'] : ['--import', 'tsx', 'src/import-manager.ts']),
          op,
          folder,
          scope,
          country,
        ],
        {
          cwd: scripts,
          timeout: apply ? 300000 : 120000,
          maxBuffer: 12 * 1024 * 1024,
          env: {
            NODE_ENV: target ? 'production' : 'development',
            PATH: env.PATH,
            NODE_EXTRA_CA_CERTS: env.NODE_EXTRA_CA_CERTS,
            ...(config.connected && {
              ...(target
                ? { REPLIT_DEPLOYMENT: '1', DATABASE_URL: env.DATABASE_URL }
                : { COMPACT_V51_DEVELOPMENT_URL: env.COMPACT_V51_DEVELOPMENT_URL }),
              COMPACT_IMPORT_DATABASE: target?.db ?? env.COMPACT_IMPORT_DATABASE,
              COMPACT_IMPORT_DATASET: config.dataset!,
            }),
            ...(apply && {
              COMPACT_IMPORT_WRITES: target ? 'production' : 'development',
              ...(live && { COMPACT_APPROVED_DIGEST: digest, COMPACT_APPROVAL_ID: live.approvalId }),
              COMPACT_IMPORT_OPERATOR: config.operator!,
              COMPACT_IMPORT_REASON: reason,
              PRIVATE_OBJECT_DIR: compact ? env.PRIVATE_OBJECT_DIR : undefined,
            }),
          },
        },
      ));
    } catch {
      stdout = '';
    } finally {
      if (folder) await rm(folder, { recursive: true, force: true }).catch(() => undefined);
      running = false;
    }
    try {
      const line = stdout.trimEnd().split('\n').at(-1);
      if (!line?.startsWith('COMPACT_RESULT ')) throw Error();
      const result = JSON.parse(line.slice('COMPACT_RESULT '.length));
      if (result.error) {
        res.status(422).json({ error: result.error });
        return;
      }
      if (!apply && live && result.state === 'ready') {
        if (writable) {
          result.ticket = liveTicket(live.approvalId, session);
        } else if ((!compact || config.archive) && live.issue) {
          result.approvalValue = live.approvalValue;
          result.approvalIssue = live.issue;
        }
      } else if (!apply && writable && result.state === 'ready') {
        result.ticket = randomUUID();
        if (previews.size >= 20) previews.delete(previews.keys().next().value!);
        previews.set(result.ticket, { binding, expires: Date.now() + 15 * 60_000 });
      }
      res.json(result);
    } catch {
      res.status(500).json({
        error: apply
          ? 'The result is uncertain. Check import history and preview again before retrying.'
          : 'The import check could not finish. Check the upload service and file size.',
      });
    }
  },
);

export default router;
