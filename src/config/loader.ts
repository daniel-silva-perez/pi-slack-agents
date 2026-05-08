import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigSchema, type Config } from './schema.js';
import { logWarn, logError } from '../utils/logger.js';

export function loadConfig(configPath?: string): Config {
  const path = configPath ?? process.env.CONFIG_PATH ?? './config.json';
  
  try {
    const content = readFileSync(resolve(path), 'utf-8');
    const raw = JSON.parse(content);
    return ConfigSchema.parse(raw);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      logWarn(`Config file not found at ${path}, using defaults`);
    } else {
      logError('Failed to load config', { error: String(error) });
    }
    
    // Return default config
    return {
      agents: {},
      slack: {
        enabled: true,
        mode: 'socket',
        replyToMode: 'off',
        textChunkLimit: 4000,
      },
      sessionsDir: './sessions',
    };
  }
}

interface AgentEntry {
  name: string;
  description?: string;
  systemPrompt?: string;
}

export function loadEnvConfig(): Config {
  const agents: Record<string, AgentEntry> = {};
  
  // Parse agent configs from env
  const agentNames = process.env.AGENT_NAMES?.split(',') ?? [];
  
  for (const name of agentNames) {
    const trimmed = name.trim();
    agents[trimmed] = {
      name: trimmed,
      description: process.env[`AGENT_${trimmed.toUpperCase()}_DESCRIPTION`] ?? undefined,
      systemPrompt: process.env[`AGENT_${trimmed.toUpperCase()}_SYSTEM_PROMPT`] ?? undefined,
    };
  }

  return {
    agents,
    slack: {
      enabled: true,
      mode: (process.env.SLACK_MODE as 'socket' | 'http') ?? 'socket',
      appToken: process.env.SLACK_APP_TOKEN,
      botToken: process.env.SLACK_BOT_TOKEN,
      ackReaction: process.env.SLACK_ACK_REACTION ?? 'eyes',
      replyToMode: 'off',
      textChunkLimit: 4000,
    },
    mailbox: {
      redisUrl: process.env.MAILBOX_REDIS_URL ?? 'redis://localhost:6379',
      defaultTimeoutMs: parseInt(process.env.MAILBOX_TIMEOUT_MS ?? '30000', 10),
      maxRetries: 3,
    },
    sessionsDir: process.env.SESSIONS_DIR ?? './sessions',
  };
}