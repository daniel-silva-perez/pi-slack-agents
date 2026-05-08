import { z } from 'zod';

export const AgentConfigSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  systemPrompt: z.string().optional(),
  tools: z.array(z.string()).optional(),
  model: z.object({
    provider: z.string(),
    modelId: z.string(),
  }).optional(),
});

export const SlackConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(['socket', 'http']).default('socket'),
  appToken: z.string().optional(),
  botToken: z.string().optional(),
  ackReaction: z.string().optional(),
  mentionPatterns: z.array(z.string()).optional(),
  replyToMode: z.enum(['off', 'first', 'all']).default('off'),
  textChunkLimit: z.number().default(4000),
});

export const MailboxConfigSchema = z.object({
  redisUrl: z.string().default('redis://localhost:6379'),
  defaultTimeoutMs: z.number().default(30000),
  maxRetries: z.number().default(3),
});

export const ConfigSchema = z.object({
  agents: z.record(z.string(), AgentConfigSchema),
  slack: SlackConfigSchema,
  mailbox: MailboxConfigSchema.optional(),
  sessionsDir: z.string().default('./sessions'),
});

export type Config = z.infer<typeof ConfigSchema>;
export type AgentConfigInput = z.infer<typeof AgentConfigSchema>;
export type SlackConfigInput = z.infer<typeof SlackConfigSchema>;
export type MailboxConfigInput = z.infer<typeof MailboxConfigSchema>;