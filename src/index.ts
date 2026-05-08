import { Redis } from 'ioredis';
import { loadConfig, loadEnvConfig } from './config/index.js';
import { MailboxStore } from './mailbox/MailboxStore.js';
import { AgentManager } from './agents/AgentManager.js';
import { SlackController } from './controller/SlackController.js';
import { logInfo, logError } from './utils/logger.js';

async function main() {
  logInfo('Starting pi-slack-agents');

  // Load config from file or env
  const configPath = process.argv.find(arg => arg.startsWith('--config='))?.split('=')[1];
  const config = configPath 
    ? loadConfig(configPath) 
    : loadEnvConfig();

  logInfo('Loaded config', { config: { agents: config.agents, sessionsDir: config.sessionsDir } });

  // Check required env vars
  if (!config.slack.appToken || !config.slack.botToken) {
    logError('SLACK_APP_TOKEN and SLACK_BOT_TOKEN must be set');
    process.exit(1);
  }

  // Initialize Redis for mailbox
  const redisUrl = config.mailbox?.redisUrl ?? 'redis://localhost:6379';
  logInfo('Connecting to Redis', { redisUrl });
  
  const redis = new Redis(redisUrl, {
    maxRetriesPerRequest: 3,
  });

  redis.on('error', (error: Error) => {
    logError('Redis error', { error: String(error) });
  });

  redis.on('connect', () => {
    logInfo('Redis connected');
  });

  // Initialize mailbox store
  const mailbox = new MailboxStore(redis);

  // Initialize agent manager
  const agentManager = new AgentManager(mailbox);

  // Register configured agents
  const agentEntries = Object.entries(config.agents);
  
  if (agentEntries.length === 0) {
    logInfo('No agents configured, using defaults');
    await agentManager.registerAgent({
      name: 'default',
      description: 'Default agent',
      sessionDir: `${config.sessionsDir}/default`,
    });
  } else {
    for (const [name, agentConfig] of agentEntries) {
      logInfo(`Registering agent: ${name}`);
      await agentManager.registerAgent({
        name,
        description: agentConfig.description ?? name,
        systemPrompt: agentConfig.systemPrompt,
        tools: agentConfig.tools,
        sessionDir: `${config.sessionsDir}/${name}`,
      });
    }
  }

  // Initialize and start Slack controller
  const slackController = new SlackController({
    appToken: config.slack.appToken,
    botToken: config.slack.botToken,
    agentManager,
    ackReaction: config.slack.ackReaction,
  });

  // Handle shutdown
  const shutdown = async (signal: string) => {
    logInfo(`Received ${signal}, shutting down...`);
    
    await slackController.stop();
    await agentManager.shutdown();
    redis.disconnect();
    
    logInfo('Shutdown complete');
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // Start Slack connection
  try {
    await slackController.start();
    logInfo('pi-slack-agents is running');
  } catch (error) {
    logError('Failed to start Slack controller', { error: String(error) });
    process.exit(1);
  }
}

main().catch((error) => {
  logError('Fatal error', { error: String(error) });
  process.exit(1);
});