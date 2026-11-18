import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { createDevAuthAdapter } from '@salesforce/chat-sdk-adapter-auth';
import { ChatClient } from '@salesforce/chat-sdk-core';
import { bold, dim, green, red } from './ansi';
import { loadConfig } from './config';
import { createStreamingRenderer } from './streamingRenderer';

/** Distinguishes "the readline interface closed" from any legitimate string the user could
 * type, without needing a string sentinel value that might collide with real input. */
const EOF_SENTINEL = Symbol('eof');

async function main(): Promise<void> {
  const config = loadConfig();

  const authAdapter = createDevAuthAdapter({
    mode: 'unauthenticated',
    scrtUrl: config.scrtUrl,
    orgId: config.orgId,
    esDeveloperName: config.esDeveloperName,
    // Required by the real access-token endpoint; the adapter does not default it.
    platform: 'Web',
    // The mock server (like the live service) only streams tokens for capabilitiesVersion 65.
    capabilitiesVersion: '65',
  });

  const client = new ChatClient({
    scrtUrl: config.scrtUrl,
    orgId: config.orgId,
    esDeveloperName: config.esDeveloperName,
    authAdapter,
  });

  const rl = createInterface({ input: process.stdin, output: process.stdout });

  // Deliberately *not* `readline/promises`' `rl.question()` — that API only starts listening for
  // a line once `question()` is actually called, so any input typed/piped in earlier (e.g. during
  // the `connect()`/`conversations.create()` await below) is silently dropped, not buffered.
  // Registering a `'line'` listener immediately at interface creation, and queueing lines the
  // REPL loop hasn't consumed yet, avoids losing input that arrives before the prompt is ready.
  const pendingLines: string[] = [];
  let waitingResolve: ((value: string | typeof EOF_SENTINEL) => void) | undefined;
  let rlClosed = false;

  rl.on('line', (line) => {
    if (waitingResolve) {
      const resolve = waitingResolve;
      waitingResolve = undefined;
      resolve(line);
    } else {
      pendingLines.push(line);
    }
  });
  rl.on('close', () => {
    rlClosed = true;
    if (waitingResolve) {
      const resolve = waitingResolve;
      waitingResolve = undefined;
      resolve(EOF_SENTINEL);
    }
  });

  function nextLine(prompt: string): Promise<string | typeof EOF_SENTINEL> {
    const buffered = pendingLines.shift();
    if (buffered !== undefined) {
      return Promise.resolve(buffered);
    }
    if (rlClosed) {
      return Promise.resolve(EOF_SENTINEL);
    }
    process.stdout.write(prompt);
    return new Promise((resolve) => {
      waitingResolve = resolve;
    });
  }

  const renderEvent = createStreamingRenderer();
  const unsubscribe = client.addEventListener({ predicate: () => true }, renderEvent);

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) {
      return;
    }
    closing = true;
    console.log(dim('\nDisconnecting...'));
    unsubscribe();
    client.disconnect();
    rl.close();
  };

  rl.on('SIGINT', () => {
    void shutdown();
  });

  console.log(bold(`Connecting to ${config.scrtUrl} (org ${config.orgId})...`));
  try {
    await client.connect();
  } catch (error) {
    console.error(red(`Failed to connect: ${error instanceof Error ? error.message : error}`));
    process.exitCode = 1;
    return;
  }
  console.log(green('Connected.'));

  const conversationId = randomUUID();
  try {
    await client.conversations.create({ conversationId });
  } catch (error) {
    console.error(
      red(`Failed to create conversation: ${error instanceof Error ? error.message : error}`),
    );
    client.disconnect();
    process.exitCode = 1;
    return;
  }
  console.log(green(`Conversation ${conversationId} created.`));
  console.log(dim('Type a message and press Enter to send. Ctrl+C or Ctrl+D to exit.\n'));

  try {
    for (;;) {
      const line = await nextLine('> ');
      if (line === EOF_SENTINEL || closing) {
        break;
      }
      const text = line.trim();
      if (!text) {
        continue;
      }

      try {
        await client.messages.send(conversationId, {
          message: {
            messageType: 'StaticContentMessage',
            id: randomUUID(),
            staticContent: { formatType: 'Text', text },
          },
        });
      } catch (error) {
        console.error(
          red(`Failed to send message: ${error instanceof Error ? error.message : error}`),
        );
      }
    }
  } finally {
    await shutdown();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
