import type { ExtensionEvent } from '../events/DomainEvent';
import type { OperationName, OperationOverrides, PluginOperationSpec } from '../http/operations';
import { BASE_OPERATIONS, CORE_CAPABILITY_OPERATIONS } from '../http/operations';
import type { RequestHeaderProvider } from '../http/requestHeaders';
import type { AnyStateSlice } from '../state/reduceChatState';
import type { AnyClientPlugin, PluginSseHandler } from './ClientPlugin';
import { PluginConfigurationError } from './ClientPlugin';

/** The merged, validated contributions of a `plugins` tuple, ready for the client to wire. */
export interface AssembledPlugins {
  /** Merged operation overrides (one source per operation). */
  operations: OperationOverrides;
  /** Plugin-declared operations by (globally unique) name, with the declaring plugin. */
  additionalOperations: ReadonlyMap<
    string,
    { plugin: string; spec: PluginOperationSpec<never, unknown> }
  >;
  /** Request-header contributions in plugin order. Header names are unique across them. */
  requestHeaders: readonly RequestHeaderProvider[];
  /** SSE event name -> owning plugin's handler. */
  sseHandlers: ReadonlyMap<string, PluginSseHandler<ExtensionEvent>>;
  /** REST `entryType` -> owning plugin's handler (see `ClientPlugin.entries`). */
  entryHandlers: ReadonlyMap<string, PluginSseHandler<ExtensionEvent>>;
  /** State slices in plugin order. */
  slices: readonly AnyStateSlice[];
  /** Every id from `provides`, de-duplicated. */
  provided: readonly string[];
}

/** Core capability ids implied by `operations` and the always-on shared stream. */
export function deriveCoreCapabilities(isSupported: (name: OperationName) => boolean): string[] {
  const ids = ['streaming'];
  for (const [id, operations] of Object.entries(CORE_CAPABILITY_OPERATIONS)) {
    if (operations.every(isSupported)) {
      ids.push(id);
    }
  }
  return ids;
}

/**
 * Validates a plugin set and merges what it contributes. Throws {@link PluginConfigurationError}
 * for: a duplicate plugin `name`; two plugins overriding the same operation; an additional
 * operation named like a core operation or like another plugin's; a request header declared by two
 * plugins (case-insensitive) or named `Authorization`; two plugins handling
 * the same SSE event name or the same REST entry type; two plugins declaring the same state `key`; two plugins declaring a
 * `transportFallback`; or a `requires` id that no
 * plugin provides and core does not provide (given `coreCapabilities`). Order-independent: a
 * plugin may require a capability provided by one listed after it.
 */
export function assemblePlugins(
  plugins: readonly AnyClientPlugin[],
  coreCapabilities: (operations: OperationOverrides) => readonly string[],
): AssembledPlugins {
  const names = new Set<string>();
  const operations: OperationOverrides = {};
  const operationOwner = new Map<string, string>();
  const additionalOperations = new Map<
    string,
    { plugin: string; spec: PluginOperationSpec<never, unknown> }
  >();
  const requestHeaders: RequestHeaderProvider[] = [];
  const headerOwner = new Map<string, string>();
  const sseHandlers = new Map<string, PluginSseHandler<ExtensionEvent>>();
  const sseOwner = new Map<string, string>();
  const entryHandlers = new Map<string, PluginSseHandler<ExtensionEvent>>();
  const entryOwner = new Map<string, string>();
  const slices: AnyStateSlice[] = [];
  const sliceOwner = new Map<string, string>();
  const provided = new Set<string>();
  let fallbackOwner: string | undefined;

  for (const plugin of plugins) {
    if (names.has(plugin.name)) {
      throw new PluginConfigurationError(`Duplicate plugin name "${plugin.name}".`);
    }
    names.add(plugin.name);

    for (const [name, spec] of Object.entries(plugin.operations ?? {})) {
      const owner = operationOwner.get(name);
      if (owner !== undefined) {
        throw new PluginConfigurationError(
          `Operation "${name}" is overridden by both plugin "${owner}" and plugin "${plugin.name}".`,
        );
      }
      operationOwner.set(name, plugin.name);
      (operations as Record<string, unknown>)[name] = spec;
    }

    for (const [name, spec] of Object.entries(plugin.additionalOperations ?? {})) {
      if (Object.hasOwn(BASE_OPERATIONS, name)) {
        throw new PluginConfigurationError(
          `Plugin "${plugin.name}" declares operation "${name}", which is a core operation; override it via "operations" instead.`,
        );
      }
      const owner = additionalOperations.get(name)?.plugin;
      if (owner !== undefined) {
        throw new PluginConfigurationError(
          `Operation "${name}" is declared by both plugin "${owner}" and plugin "${plugin.name}".`,
        );
      }
      additionalOperations.set(name, { plugin: plugin.name, spec });
    }

    if (plugin.requestHeaders) {
      for (const header of plugin.requestHeaders.names) {
        const key = header.toLowerCase();
        if (key === 'authorization') {
          throw new PluginConfigurationError(
            `Plugin "${plugin.name}" cannot declare the Authorization header; the bearer token is managed by the client.`,
          );
        }
        const owner = headerOwner.get(key);
        if (owner !== undefined && owner !== plugin.name) {
          throw new PluginConfigurationError(
            `Header "${header}" is set by both plugin "${owner}" and plugin "${plugin.name}".`,
          );
        }
        headerOwner.set(key, plugin.name);
      }
      requestHeaders.push({ plugin: plugin.name, ...plugin.requestHeaders });
    }

    for (const [eventName, handler] of Object.entries(plugin.sse ?? {})) {
      const owner = sseOwner.get(eventName);
      if (owner !== undefined) {
        throw new PluginConfigurationError(
          `SSE event "${eventName}" is handled by both plugin "${owner}" and plugin "${plugin.name}".`,
        );
      }
      sseOwner.set(eventName, plugin.name);
      sseHandlers.set(eventName, handler);
    }

    for (const [entryType, handler] of Object.entries(plugin.entries ?? {})) {
      const owner = entryOwner.get(entryType);
      if (owner !== undefined) {
        throw new PluginConfigurationError(
          `Entry type "${entryType}" is handled by both plugin "${owner}" and plugin "${plugin.name}".`,
        );
      }
      entryOwner.set(entryType, plugin.name);
      entryHandlers.set(entryType, handler);
    }

    if (plugin.state) {
      const owner = sliceOwner.get(plugin.state.key);
      if (owner !== undefined && !plugin.state.override) {
        throw new PluginConfigurationError(
          `State key "${plugin.state.key}" is declared by both plugin "${owner}" and plugin "${plugin.name}". ` +
            'Set `override: true` on the later slice to replace the earlier one.',
        );
      }
      sliceOwner.set(plugin.state.key, plugin.name);
      const index = slices.findIndex((slice) => slice.key === plugin.state!.key);
      if (index >= 0) {
        slices[index] = plugin.state;
      } else {
        slices.push(plugin.state);
      }
    }

    if (plugin.transportFallback) {
      if (fallbackOwner !== undefined) {
        throw new PluginConfigurationError(
          `A transport fallback is declared by both plugin "${fallbackOwner}" and plugin "${plugin.name}".`,
        );
      }
      fallbackOwner = plugin.name;
    }

    for (const id of plugin.provides ?? []) {
      provided.add(id);
    }
  }

  const available = new Set<string>([...coreCapabilities(operations), ...provided]);
  for (const plugin of plugins) {
    for (const id of plugin.requires ?? []) {
      if (!available.has(id)) {
        throw new PluginConfigurationError(
          `Plugin "${plugin.name}" requires capability "${id}", which no installed plugin or core provides.`,
        );
      }
    }
  }

  return {
    operations,
    additionalOperations,
    requestHeaders,
    sseHandlers,
    entryHandlers,
    slices,
    provided: [...provided],
  };
}
