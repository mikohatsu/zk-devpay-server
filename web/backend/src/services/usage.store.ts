// Volatile token-usage store for live "working" dashboards.
//
// Heartbeats arrive every ~30 s per active job and are overwrite-only, so
// they go to Redis (TTL 24 h) instead of Firestore. A periodic flusher copies
// the latest value to web_jobs.lastUsageSync for coarse durability — the
// authoritative token count is finalized by the core API at settle time.
//
// Local development: REDIS_URL unset -> in-memory Map (single instance only).
import Redis from 'ioredis';
import { Timestamp } from '@google-cloud/firestore';
import { config } from '../config';
import { jobsCol } from './firestore';
import { errorFields, logger } from '../utils/logger';

export interface UsageSnapshot {
  totalTokens: number;
  syncedAt: number; // epoch ms
}

interface UsageStore {
  set(jobId: string, totalTokens: number): Promise<void>;
  get(jobId: string): Promise<UsageSnapshot | null>;
  /** Jobs touched since the last flush. */
  drainDirty(): string[];
}

const USAGE_TTL_SECONDS = 24 * 3600;

class MemoryUsageStore implements UsageStore {
  private map = new Map<string, UsageSnapshot>();
  private dirty = new Set<string>();

  async set(jobId: string, totalTokens: number): Promise<void> {
    this.map.set(jobId, { totalTokens, syncedAt: Date.now() });
    this.dirty.add(jobId);
  }

  async get(jobId: string): Promise<UsageSnapshot | null> {
    const snap = this.map.get(jobId);
    if (!snap || Date.now() - snap.syncedAt > USAGE_TTL_SECONDS * 1000) {
      return null;
    }
    return snap;
  }

  drainDirty(): string[] {
    const ids = [...this.dirty];
    this.dirty.clear();
    return ids;
  }
}

class RedisUsageStore implements UsageStore {
  private redis: Redis;
  private dirty = new Set<string>();

  constructor(url: string) {
    this.redis = new Redis(url, { maxRetriesPerRequest: 2 });
    this.redis.on('error', (error) => {
      logger.error('usage.redis_error', errorFields(error));
    });
  }

  async set(jobId: string, totalTokens: number): Promise<void> {
    const key = `usage:${jobId}`;
    await this.redis
      .multi()
      .hset(key, { totalTokens: String(totalTokens), syncedAt: String(Date.now()) })
      .expire(key, USAGE_TTL_SECONDS)
      .exec();
    this.dirty.add(jobId);
  }

  async get(jobId: string): Promise<UsageSnapshot | null> {
    const data = await this.redis.hgetall(`usage:${jobId}`);
    if (!data.totalTokens) {
      return null;
    }
    return { totalTokens: Number(data.totalTokens), syncedAt: Number(data.syncedAt) };
  }

  drainDirty(): string[] {
    const ids = [...this.dirty];
    this.dirty.clear();
    return ids;
  }
}

export const usageStore: UsageStore = config.redisUrl
  ? new RedisUsageStore(config.redisUrl)
  : new MemoryUsageStore();

const FLUSH_INTERVAL_MS = 5 * 60_000;

/** Copies the freshest usage of recently-active jobs into Firestore. */
export function startUsageFlusher(): void {
  logger.info('usage.flusher_started', {
    backend: config.redisUrl ? 'redis' : 'memory',
    intervalMs: FLUSH_INTERVAL_MS,
  });

  const timer = setInterval(async () => {
    for (const jobId of usageStore.drainDirty()) {
      try {
        const snap = await usageStore.get(jobId);
        if (!snap) {
          continue;
        }
        await jobsCol.doc(jobId).update({
          lastUsageSync: {
            totalTokens: snap.totalTokens,
            syncedAt: Timestamp.fromMillis(snap.syncedAt),
          },
          updatedAt: Timestamp.now(),
        });
      } catch (error) {
        logger.error('usage.flush_failed', { jobId, ...errorFields(error) });
      }
    }
  }, FLUSH_INTERVAL_MS);

  timer.unref();
}
