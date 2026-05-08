/**
 * Pi extension for the call_agent tool
 * 
 * This extension registers a tool that allows agents to send
 * messages to other agents via the mailbox system.
 * 
 * Usage: Place this file in ~/.pi/agent/extensions/ or use with --extension flag
 */

// Environment-based mailbox configuration
const MAILBOX_REDIS_URL = process.env.MAILBOX_REDIS_URL ?? 'redis://localhost:6379';
const DEFAULT_TIMEOUT_MS = parseInt(process.env.MAILBOX_TIMEOUT_MS ?? '30000', 10);
const CALL_AGENT_TOOL_NAME = process.env.PI_CALL_AGENT_TOOL_NAME ?? 'call_agent';

interface ToolParams {
  targetAgent: string;
  message: string;
  timeout?: number;
}

interface ToolContext {
  agentId: string;
  ui: {
    notify: (message: string, type?: string) => void;
  };
}

// Dynamic import for ioredis (ESM)
let mailboxStore: {
  enqueue: (params: { from: string; to: string; message: string; correlationId?: string; ttlMs?: number }) => Promise<string>;
  waitForReply: (agentName: string, correlationId: string, timeoutMs?: number) => Promise<{ correlationId: string; from: string; content: string; timestamp: number } | null>;
} | null = null;

async function getMailboxStore() {
  if (!mailboxStore) {
    // Dynamic import for ioredis (ESM)
    const { Redis } = await import('ioredis');
    const redis = new Redis(MAILBOX_REDIS_URL);
    mailboxStore = {
      async enqueue(params) {
        const msgId = crypto.randomUUID();
        const now = Date.now();
        
        const msg = {
          id: msgId,
          ...params,
          timestamp: now,
          replyTo: null,
          expiresAt: now + (params.ttlMs ?? DEFAULT_TIMEOUT_MS),
        };

        const inboxKey = `mailbox:${params.to}:inbox`;
        const pendingKey = `mailbox:${params.to}:pending`;
        
        await redis.zadd(inboxKey, now, JSON.stringify(msg));
        
        if (params.correlationId) {
          await redis.hset(pendingKey, params.correlationId, JSON.stringify({ msgId, ...msg }));
          await redis.expire(pendingKey, Math.ceil((params.ttlMs ?? DEFAULT_TIMEOUT_MS) / 1000));
        }

        return msgId;
      },
      
      async waitForReply(agentName, correlationId, timeoutMs = DEFAULT_TIMEOUT_MS) {
        const start = Date.now();
        const pollInterval = 100;
        const replyKey = `mailbox:${agentName}:replies:${correlationId}`;
        
        while (Date.now() - start < timeoutMs) {
          const replyStr = await redis.get(replyKey);
          if (replyStr) {
            await redis.del(replyKey);
            return JSON.parse(replyStr);
          }
          await new Promise(resolve => setTimeout(resolve, pollInterval));
        }
        
        return null;
      },
    };
  }
  return mailboxStore;
}

// Export for pi extension system
export default async function callAgentExtension(pi: {
  on: (event: string, handler: () => void) => void;
  registerTool: (tool: {
    name: string;
    label: string;
    description: string;
    parameters: { Object: (fields: Record<string, unknown>) => unknown };
    execute: (
      toolCallId: string,
      params: ToolParams,
      signal: unknown,
      onUpdate: unknown,
      ctx: ToolContext
    ) => Promise<{ content: { type: string; text: string }[]; details: Record<string, unknown> }>;
  }) => void;
  registerCommand: (name: string, options: { description: string; handler: (args: string, ctx: ToolContext) => Promise<void> }) => void;
}) {
  const agentName = process.env.PI_AGENT_NAME ?? 'unknown';

  pi.on('session_start', async () => {
    console.log(`[call_agent] Extension loaded for agent: ${agentName}`);
  });

  pi.registerTool({
    name: CALL_AGENT_TOOL_NAME,
    label: 'Call Agent',
    description: 'Send a message to another agent and get their response. Use this when you need expertise from another agent (e.g., research, code review, data analysis).',
    parameters: {
      Object: (fields: Record<string, unknown>) => fields,
    },
    
    async execute(toolCallId: string, params: ToolParams, _signal: unknown, _onUpdate: unknown, _ctx: ToolContext) {
      const store = await getMailboxStore();
      const correlationId = `call_${toolCallId}`;
      
      console.log(`[call_agent] Calling ${params.targetAgent} from ${agentName}: ${params.message.substring(0, 100)}...`);

      try {
        // Enqueue message to target agent
        await store.enqueue({
          from: agentName,
          to: params.targetAgent,
          message: params.message,
          correlationId,
          ttlMs: params.timeout,
        });

        // Wait for reply
        const timeout = params.timeout ?? DEFAULT_TIMEOUT_MS;
        const reply = await store.waitForReply(agentName, correlationId, timeout);

        if (!reply) {
          return {
            content: [{ type: 'text', text: `Timeout: ${params.targetAgent} did not respond within ${timeout}ms` }],
            details: { isError: true },
          };
        }

        console.log(`[call_agent] Received reply from ${params.targetAgent}: ${reply.content.substring(0, 100)}...`);

        return {
          content: [{ type: 'text', text: reply.content }],
          details: {},
        };
      } catch (error) {
        console.error(`[call_agent] Error calling agent:`, error);
        return {
          content: [{ type: 'text', text: `Error calling agent ${params.targetAgent}: ${error}` }],
          details: { isError: true },
        };
      }
    },
  });

  pi.registerCommand('check-mailbox', {
    description: 'Check pending messages in this agent\'s mailbox',
    handler: async (_args: string, ctx: ToolContext) => {
      ctx.ui.notify('Mailbox check not yet implemented', 'info');
    },
  });
}