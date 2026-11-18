import { describe, expect, it, vi } from 'vitest';
import { ChatClient } from './ChatClient';
import type { StateAdapter } from './adapters/StateAdapter';
import type { HttpClient } from './http/HttpClient';
import { definePlugin } from './plugins/ClientPlugin';
import { createInitialChatState } from './state/reduceChatState';
import type { AnyStateSlice } from './state/reduceChatState';

const counterPlugin = definePlugin({
  name: 'counter',
  state: { key: 'counter', initial: 0, reduce: (n: number) => n },
});

const otherPlugin = definePlugin({
  name: 'other',
  state: { key: 'other', initial: 'x', reduce: (s: string) => s },
});

function build(stateAdapter: StateAdapter, plugins: readonly (typeof counterPlugin)[] = []) {
  return new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    esDeveloperName: 'MyDeployment',
    httpClient: {} as unknown as HttpClient,
    stateAdapter,
    plugins,
  });
}

function adapterWithRegister() {
  const registerSlices = vi.fn<(slices: readonly AnyStateSlice[]) => void>();
  const adapter: StateAdapter = {
    getSnapshot: () => createInitialChatState(),
    subscribe: () => () => {},
    registerSlices,
  };
  return { adapter, registerSlices };
}

describe('ChatClient plugin slices with an injected stateAdapter', () => {
  it('hands plugin slices, in plugin order, to registerSlices once', () => {
    const { adapter, registerSlices } = adapterWithRegister();

    build(adapter, [counterPlugin, otherPlugin] as never);

    expect(registerSlices).toHaveBeenCalledTimes(1);
    expect(registerSlices.mock.calls[0]?.[0].map((slice) => slice.key)).toEqual([
      'counter',
      'other',
    ]);
  });

  it('does not call registerSlices when no plugin declares a slice', () => {
    const { adapter, registerSlices } = adapterWithRegister();

    build(adapter);

    expect(registerSlices).not.toHaveBeenCalled();
  });

  it('tolerates an adapter without registerSlices', () => {
    const adapter: StateAdapter = {
      getSnapshot: () => createInitialChatState(),
      subscribe: () => () => {},
    };

    const client = build(adapter, [counterPlugin]);

    expect(client.state.getSnapshot().ext).toEqual({});
  });
});
