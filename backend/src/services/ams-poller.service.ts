/**
 * Long-polls the Marketing Stream SQS queues and hands records to BullMQ (ams-ingest).
 *
 * SQS is only a mailbox Amazon can write to; all real work happens in ams-ingest.worker.ts.
 * A message is deleted from SQS only after its records are safely in Redis, so a crash between
 * the two re-delivers it (harmless — ingest is an upsert). A message that keeps failing is moved
 * to the queue's dead-letter queue by SQS after maxReceiveCount.
 *
 * Runs inside the backend process. Several replicas may poll the same queue: SQS hands each
 * message to one consumer at a time.
 */
import {
  SQSClient, ReceiveMessageCommand, DeleteMessageBatchCommand, type Message,
} from '@aws-sdk/client-sqs';
import { amsIngestQueue } from '../lib/queue.js';
import {
  AMS_DATASETS, getAmsCredentials, getAmsDestinations, isAmsEnabled,
  type AmsDataset, type AmsDestination,
} from '../config/ams.config.js';
import { parseAmsMessage, type AmsRecord } from '../utils/ams-message.util.js';
import { logger } from '../utils/logger.js';

interface QueueTarget extends AmsDestination { dataset: AmsDataset; label: string }

const clients = new Map<string, SQSClient>();
function clientFor(awsRegion: string): SQSClient {
  let c = clients.get(awsRegion);
  if (!c) {
    c = new SQSClient({ region: awsRegion, credentials: getAmsCredentials() });
    clients.set(awsRegion, c);
  }
  return c;
}

function listTargets(): QueueTarget[] {
  const out: QueueTarget[] = [];
  for (const [region, byDataset] of Object.entries(getAmsDestinations())) {
    for (const dataset of AMS_DATASETS) {
      const d = byDataset?.[dataset];
      if (d) out.push({ ...d, dataset, label: `${region}/${dataset}` });
    }
  }
  return out;
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const t = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

async function confirmSubscription(url: string): Promise<void> {
  const resp = await fetch(url, { method: 'GET' });
  if (!resp.ok) throw new Error(`SubscribeURL returned HTTP ${resp.status}`);
}

/** Processes one receive batch; returns the messages that may be deleted from SQS. */
async function handleBatch(target: QueueTarget, messages: Message[]): Promise<Message[]> {
  const done: Message[] = [];
  const records: AmsRecord[] = [];
  const carriers: Message[] = [];

  for (const m of messages) {
    const parsed = parseAmsMessage(m.Body);
    if (parsed.kind === 'confirmation') {
      try {
        await confirmSubscription(parsed.subscribeUrl);
        logger.info(`ams-poller: confirmed SNS subscription on ${target.label} topic=${parsed.topicArn ?? '?'}`);
        done.push(m);
      } catch (err) {
        logger.warn(`ams-poller: confirmation failed on ${target.label}: ${(err as Error).message}`);
      }
    } else if (parsed.kind === 'records') {
      if (parsed.records.length) {
        records.push(...parsed.records);
        carriers.push(m);
      } else {
        done.push(m);
      }
    } else {
      // Left in the queue: SQS retries it and eventually parks it in the DLQ for inspection.
      logger.warn(`ams-poller: unparseable message on ${target.label} id=${m.MessageId}: ${parsed.reason}`);
    }
  }

  if (records.length) {
    await amsIngestQueue.add('ingest', { queueDataset: target.dataset, records });
    done.push(...carriers);
  }
  return done;
}

async function pollLoop(target: QueueTarget, signal: AbortSignal): Promise<void> {
  const sqs = clientFor(target.awsRegion);
  let backoffMs = 0;
  let lastErrLog = 0;

  while (!signal.aborted) {
    try {
      const resp = await sqs.send(
        new ReceiveMessageCommand({
          QueueUrl: target.queueUrl,
          MaxNumberOfMessages: 10,
          WaitTimeSeconds: 20,
        }),
        { abortSignal: signal },
      );
      const messages = resp.Messages ?? [];
      if (messages.length) {
        const done = await handleBatch(target, messages);
        if (done.length) {
          await sqs.send(new DeleteMessageBatchCommand({
            QueueUrl: target.queueUrl,
            Entries: done.map((m, i) => ({ Id: String(i), ReceiptHandle: m.ReceiptHandle! })),
          }));
        }
      }
      backoffMs = 0;
    } catch (err) {
      if (signal.aborted) break;
      backoffMs = Math.min(backoffMs ? backoffMs * 2 : 5_000, 60_000);
      if (Date.now() - lastErrLog > 30_000) {
        lastErrLog = Date.now();
        logger.error(`ams-poller: ${target.label} poll failed (retry in ${backoffMs / 1000}s): ${(err as Error).message}`);
      }
      await sleep(backoffMs, signal);
    }
  }
}

let controller: AbortController | null = null;
let loops: Promise<void>[] = [];

export const amsPollerService = {
  start(): void {
    if (controller || !isAmsEnabled()) return;
    const targets = listTargets();
    if (!targets.length) {
      logger.warn('ams-poller: AMS_ENABLED but no AMS_DESTINATIONS configured, not polling');
      return;
    }
    controller = new AbortController();
    // A loop that dies before its own try (e.g. the SQS client cannot be built) must be
    // logged now, not left as a rejected promise nobody looks at until stop().
    loops = targets.map((t) =>
      pollLoop(t, controller!.signal).catch((err: unknown) => {
        logger.error(`ams-poller: ${t.label} loop stopped: ${err instanceof Error ? err.message : String(err)}`);
      }),
    );
    logger.info(`ams-poller: polling ${targets.length} queue(s): ${targets.map((t) => t.label).join(', ')}`);
  },

  async stop(): Promise<void> {
    if (!controller) return;
    controller.abort();
    await Promise.allSettled(loops);
    controller = null;
    loops = [];
  },
};
