import pino from 'pino';

const isDev = process.env.NODE_ENV !== 'production';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (isDev ? 'debug' : 'info'),
  transport: isDev
    ? { target: 'pino-pretty', options: { colorize: true } }
    : undefined,
  base: {
    service: 'pi-slack-agents',
  },
});

// Helper for structured logging
export function logInfo(message: string, data?: Record<string, unknown>) {
  if (data) {
    logger.info(data, message);
  } else {
    logger.info(message);
  }
}

export function logError(message: string, data?: Record<string, unknown>) {
  if (data) {
    logger.error(data, message);
  } else {
    logger.error(message);
  }
}

export function logDebug(message: string, data?: Record<string, unknown>) {
  if (data) {
    logger.debug(data, message);
  } else {
    logger.debug(message);
  }
}

export function logWarn(message: string, data?: Record<string, unknown>) {
  if (data) {
    logger.warn(data, message);
  } else {
    logger.warn(message);
  }
}