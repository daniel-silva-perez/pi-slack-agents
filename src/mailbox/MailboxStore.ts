import { Redis } from 'ioredis';
import { v4 as uuid } from 'uuid';
import type { MailboxMessage, MailboxReply } from '../types/index.js';
import { logDebug, logInfo, logWarn } from '../utils/logger.js';

export class MailboxStore {
  private redis: Redis;
  
  constructor(redis: Redis) {
    this.redis = redis;
  }

  /**
   * Enqueue a message to an agent's inbox
   */
  async enqueue(params: {
    from: string;
    to: string;
    message: string;
    correlationId?: string;
    ttlMs?: number;
  }): Promise<string> {
    const { from, to, message, correlationId, ttlMs = 60000 } = params;
    
    const msgId = uuid();
    const now = Date.now();
    
    const msg: MailboxMessage = {
      id: msgId,
      from,
      to,
      message,
      correlationId: correlationId ?? null,
      timestamp: now,
      replyTo: null,
      expiresAt: now + ttlMs,
    };

    const inboxKey = `mailbox:${to}:inbox`;
    const pendingKey = `mailbox:${to}:pending`;
    
    // Add to inbox sorted set (score = timestamp for ordering)
    await this.redis.zadd(inboxKey, now, JSON.stringify(msg));
    
    // If has correlationId, track for reply matching
    if (correlationId) {
      await this.redis.hset(pendingKey, correlationId, JSON.stringify({ msgId, ...msg }));
      // Set expiry on pending entry
      await this.redis.expire(pendingKey, Math.ceil(ttlMs / 1000));
    }

    logDebug(`Enqueued message to ${to}`, { msgId, from, correlationId });
    return msgId;
  }

  /**
   * Dequeue next message for an agent (blocking)
   */
  async dequeue(agentName: string, timeoutMs: number = 5000): Promise<MailboxMessage | null> {
    const inboxKey = `mailbox:${agentName}:inbox`;
    
    // Use BZPOPMIN for blocking pop (returns soonest message)
    const result = await this.redis.bzpopmin(inboxKey, timeoutMs / 1000);
    
    if (!result) return null;
    
    const [, msgStr] = result;
    const msg: MailboxMessage = JSON.parse(msgStr);
    
    // Check if expired
    if (msg.expiresAt < Date.now()) {
      logDebug(`Dropped expired message`, { msgId: msg.id });
      return this.dequeue(agentName, timeoutMs); // Try next
    }

    return msg;
  }

  /**
   * Peek at inbox without consuming
   */
  async peek(agentName: string, count: number = 10): Promise<MailboxMessage[]> {
    const inboxKey = `mailbox:${agentName}:inbox`;
    const raw = await this.redis.zrange(inboxKey, 0, count - 1);
    return raw.map((r: string) => JSON.parse(r) as MailboxMessage);
  }

  /**
   * Send a reply to a correlation ID
   */
  async reply(params: {
    correlationId: string;
    from: string;
    content: string;
  }): Promise<boolean> {
    const { correlationId, from, content } = params;
    const pendingKey = `mailbox:${from}:pending`;
    
    // Get the original pending message
    const pendingStr = await this.redis.hget(pendingKey, correlationId);
    
    if (!pendingStr) {
      logWarn(`No pending message found for correlationId`, { correlationId });
      return false;
    }

    const reply: MailboxReply = {
      correlationId,
      from,
      content,
      timestamp: Date.now(),
    };

    // Store reply with TTL
    const replyKey = `mailbox:${from}:replies:${correlationId}`;
    await this.redis.setex(replyKey, 300, JSON.stringify(reply));
    
    // Remove from pending
    await this.redis.hdel(pendingKey, correlationId);
    
    logDebug(`Replied to correlationId`, { correlationId });
    return true;
  }

  /**
   * Wait for a reply (poll-based)
   */
  async waitForReply(
    agentName: string,
    correlationId: string,
    timeoutMs: number = 30000
  ): Promise<MailboxReply | null> {
    const start = Date.now();
    const pollInterval = 100;

    while (Date.now() - start < timeoutMs) {
      const replyKey = `mailbox:${agentName}:replies:${correlationId}`;
      const replyStr = await this.redis.get(replyKey);
      
      if (replyStr) {
        // Delete to prevent double-reading
        await this.redis.del(replyKey);
        return JSON.parse(replyStr) as MailboxReply;
      }

      await new Promise(resolve => setTimeout(resolve, pollInterval));
    }

    logWarn(`Timeout waiting for reply`, { agentName, correlationId, timeoutMs });
    return null;
  }

  /**
   * Get inbox size
   */
  async size(agentName: string): Promise<number> {
    const inboxKey = `mailbox:${agentName}:inbox`;
    return this.redis.zcard(inboxKey);
  }

  /**
   * Clear agent's inbox
   */
  async clear(agentName: string): Promise<void> {
    const inboxKey = `mailbox:${agentName}:inbox`;
    const pendingKey = `mailbox:${agentName}:pending`;
    await this.redis.del(inboxKey, pendingKey);
    logInfo(`Cleared mailbox for ${agentName}`);
  }

  /**
   * Get mailboxes status
   */
  async status(): Promise<Record<string, number>> {
    const keys = await this.redis.keys('mailbox:*:inbox');
    const status: Record<string, number> = {};
    
    for (const key of keys) {
      const match = key.match(/^mailbox:(.+):inbox$/);
      if (match) {
        status[match[1]] = await this.redis.zcard(key);
      }
    }
    
    return status;
  }
}