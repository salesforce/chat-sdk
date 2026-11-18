#!/usr/bin/env node
import { parseMsFlag, parsePort, parseStreamingEnabled } from './cliOptions';
import { createMockServer } from './server';

/** Boots the mock server standalone: the `chat-sdk-mock-server` bin once installed, or
 * `yarn workspace @salesforce/chat-sdk-mock-server run start` inside this monorepo. */
async function main(): Promise<void> {
  const port = parsePort(process.env);
  const argv = process.argv.slice(2);
  const streamingEnabled = parseStreamingEnabled(argv);
  const { url, close } = await createMockServer({
    streaming: { enabled: streamingEnabled },
    conversation: {
      participantJoinDelayMs: parseMsFlag(argv, 'participant-join-delay-ms'),
    },
  }).listen(port);
  console.log(
    `Chat SDK mock server listening at ${url} (streaming ${streamingEnabled ? 'enabled' : 'disabled'})`,
  );

  const shutdown = async (): Promise<void> => {
    await close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
