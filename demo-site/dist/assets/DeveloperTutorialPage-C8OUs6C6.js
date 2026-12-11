import{r as c,j as e,a as j}from"./index-BCXEdRGm.js";const v="npm install salesforce-chat-sdk",R=`git clone https://github.com/salesforce/chat-sdk.git
cd chat-sdk
corepack enable
yarn install
yarn build`,G="yarn workspace @salesforce/chat-sdk-example-react-client run dev",D=`npm create vite@latest my-chat -- --template react-ts --no-interactive
cd my-chat
${v}`,M=`import { ChatClient, createDevAuthAdapter } from 'salesforce-chat-sdk';

// Local mock configuration. Keep the mock server running.
const config = {
  scrtUrl: 'http://localhost:3001',
  orgId: '00Dxx0000000001',
  esDeveloperName: 'ExampleReactClientDeployment',
};

export const client = new ChatClient({
  ...config,
  authAdapter: createDevAuthAdapter({
    mode: 'unauthenticated',
    ...config,
  }),
});`,N=`import { useEffect, useState, type FormEvent } from 'react';
import {
  ChatProvider,
  useConversationLifecycle,
  useMessages,
  useSendMessage,
} from 'salesforce-chat-sdk/react';
import { client } from './chat';

function Conversation() {
  const [draft, setDraft] = useState('');
  const { status, conversationId, error, startConversation } =
    useConversationLifecycle({ isOpen: true });
  const messages = useMessages().filter(message => message.conversationId === conversationId);
  const { sendMessage, sending, error: sendError } = useSendMessage();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || status !== 'ready' || sending) return;
    try {
      await sendMessage(text, conversationId);
      setDraft('');
    } catch {
      // The hook exposes the failure through sendError.
    }
  }

  return (
    <section aria-label="Conversation">
      <p role="status">Connection: {status}</p>
      <ol role="log" aria-label="Messages">
        {messages.map(message => {
          const body = message.payload.abstractMessage;
          const role = message.sender?.role;
          const sender = role === 'EndUser' ? 'You' : role ?? 'Unknown sender';
          return <li key={message.id}><strong>{sender}:</strong> {
            body.messageType === 'StaticContentMessage' &&
            body.staticContent.formatType === 'Text'
              ? body.staticContent.text
              : '[Non-text message: add a renderer]'
          }</li>;
        })}
      </ol>
      <form onSubmit={submit}>
        <label htmlFor="message">Message</label>
        <input id="message" value={draft}
          onChange={event => setDraft(event.target.value)}
          disabled={status !== 'ready' || sending} />
        <button disabled={status !== 'ready' || sending || !draft.trim()}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </form>
      {(error || sendError) && <p role="alert">{(error || sendError)?.message}</p>}
      {(status === 'ended' || status === 'error') &&
        <button onClick={startConversation}>Start a conversation</button>}
    </section>
  );
}

export default function App() {
  useEffect(() => () => client.disconnect(), []);
  return (
    <ChatProvider client={client} autoConnect={false}>
      <Conversation />
    </ChatProvider>
  );
}`,U=`import { ConversationLifecycleController } from 'salesforce-chat-sdk';
import { client } from './chat';

function mountChat(root) {
  root.innerHTML = \`
    <section aria-label="Conversation">
      <p id="connection" role="status"></p>
      <ol id="messages" role="log" aria-label="Messages"></ol>
      <form>
        <label for="message">Message</label>
        <input id="message" />
        <button type="submit">Send</button>
      </form>
      <p id="error" role="alert"></p>
      <button id="restart" type="button" hidden>Start a conversation</button>
    </section>
  \`;

  const form = root.querySelector('form');
  const input = form.querySelector('input');
  const send = form.querySelector('button');
  const connection = root.querySelector('#connection');
  const messages = root.querySelector('#messages');
  const error = root.querySelector('#error');
  const restart = root.querySelector('#restart');
  const controller = new ConversationLifecycleController({ client });
  const listeners = new AbortController();
  let sending = false;
  let sendError = '';

  function ready() {
    return controller.getSnapshot().status === 'ready';
  }

  function renderControls() {
    const { status, error: lifecycleError } = controller.getSnapshot();
    connection.textContent = 'Conversation: ' + status;
    input.disabled = !ready() || sending;
    send.disabled = input.disabled || !input.value.trim();
    send.textContent = sending ? 'Sending…' : 'Send';
    error.textContent = sendError || lifecycleError?.message || '';
    restart.hidden = status !== 'ended' && status !== 'error';
  }

  let renderedMessages;
  let renderedConversationId;
  function render() {
    renderControls();
    const { messages: transcript } = client.state.getSnapshot();
    const { conversationId } = controller.getSnapshot();
    if (transcript === renderedMessages && conversationId === renderedConversationId) return;
    renderedMessages = transcript;
    renderedConversationId = conversationId;
    const entries = transcript.filter(message => message.conversationId === conversationId);
    messages.replaceChildren(...entries.map(message => {
      const body = message.payload.abstractMessage;
      const text = body.messageType === 'StaticContentMessage' &&
        body.staticContent.formatType === 'Text'
        ? body.staticContent.text : '[Non-text message: add a renderer]';
      const role = message.sender?.role;
      const sender = role === 'EndUser' ? 'You' : role ?? 'Unknown sender';
      const item = document.createElement('li');
      item.textContent = sender + ': ' + text;
      return item;
    }));
  }

  input.addEventListener('input', renderControls, { signal: listeners.signal });
  restart.addEventListener('click', () => {
    sendError = '';
    controller.start();
  }, { signal: listeners.signal });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || !ready() || sending) return;
    sending = true;
    sendError = '';
    renderControls();
    try {
      await client.messages.send(controller.getSnapshot().conversationId, {
        message: {
          id: crypto.randomUUID(),
          messageType: 'StaticContentMessage',
          staticContent: { formatType: 'Text', text },
        },
      });
      if (!listeners.signal.aborted) input.value = '';
    } catch (failure) {
      sendError = failure instanceof Error ? failure.message : 'Your message could not be sent.';
    } finally {
      sending = false;
      if (!listeners.signal.aborted) renderControls();
    }
  }, { signal: listeners.signal });

  const unsubscribeState = client.state.subscribe(render);
  const unsubscribeLifecycle = controller.subscribe(render);
  const deactivate = controller.activate();
  controller.setOpen(true);
  render();

  return function unmountChat() {
    listeners.abort();
    unsubscribeState();
    unsubscribeLifecycle();
    controller.setOpen(false);
    deactivate();
    client.disconnect();
    root.replaceChildren();
  };
}

const unmountChat = mountChat(document.querySelector('#app'));
if (import.meta.hot) import.meta.hot.dispose(unmountChat);`,K=`# my-chat/.env.local
VITE_SCRT_URL=https://<your-org>.my.salesforce-scrt.com
VITE_ORG_ID=<your-org-id>
VITE_ES_DEVELOPER_NAME=<your-deployment-api-name>`,L=`import { ChatClient, createRestAuthAdapter } from 'salesforce-chat-sdk';

const config = {
  scrtUrl: import.meta.env['VITE_SCRT_URL'],
  orgId: import.meta.env['VITE_ORG_ID'],
  esDeveloperName: import.meta.env['VITE_ES_DEVELOPER_NAME'],
};

export const client = new ChatClient({
  ...config,
  authAdapter: createRestAuthAdapter({ tokenEndpoint: '/api/chat/token' }),
});`,Q=`import { ChatClient, createRestAuthAdapter } from 'salesforce-chat-sdk';

const client = new ChatClient({
  scrtUrl: '<scrt-url>',
  orgId: '<org-id>',
  esDeveloperName: '<deployment-api-name>',
  // Your app’s token endpoint, configured in step 5.
  authAdapter: createRestAuthAdapter({ tokenEndpoint: '/api/chat/token' }),
});

await client.connect();
await client.conversations.create({ conversationId: crypto.randomUUID() });`,P=`# SDK repository root · keep this terminal running
yarn workspace @salesforce/chat-sdk-mock-server run start`,F=`npm create vite@latest my-chat -- --template vanilla --no-interactive
cd my-chat
${v}`,V=`npm create vite@latest my-chat -- --template vue-ts --no-interactive
cd my-chat
${v}`,O=`npx @angular/cli@21 new my-chat --standalone --routing=false --style=css --ssr=false --skip-git --skip-install
cd my-chat
npm install -D @analogjs/vite-plugin-angular@2.9.7 vite@8.3.4
npm pkg set scripts.dev="vite" scripts.start="vite" scripts.build="vite build" scripts.watch="vite build --watch"
${v}`,q=`import angular from '@analogjs/vite-plugin-angular';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [angular({ tsconfig: 'tsconfig.app.json' })],
});`,W=`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>My Chat</title>
    <link rel="stylesheet" href="/src/styles.css">
  </head>
  <body>
    <app-root></app-root>
    <script type="module" src="/src/main.ts"><\/script>
  </body>
</html>`,_='/// <reference types="vite/client" />',B=`<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import {
  ConversationLifecycleController,
  type ChatStateMessage,
} from 'salesforce-chat-sdk';
import { client } from './chat';

// This view is the sole lifecycle owner of the shared client.
const controller = new ConversationLifecycleController({ client });
const lifecycle = shallowRef(controller.getSnapshot());
const state = shallowRef(client.state.getSnapshot());
const draft = ref('');
const sending = ref(false);
const sendError = ref('');
const ready = computed(() => lifecycle.value.status === 'ready');
const messages = computed(() => state.value.messages.filter(
  message => message.conversationId === lifecycle.value.conversationId,
));
let stopped = false;
let unsubscribeState = () => {};
let unsubscribeLifecycle = () => {};
let deactivate = () => {};

onMounted(() => {
  unsubscribeState = client.state.subscribe(next => {
    if (!stopped) state.value = next;
  });
  unsubscribeLifecycle = controller.subscribe(() => {
    if (!stopped) lifecycle.value = controller.getSnapshot();
  });
  deactivate = controller.activate();
  controller.setOpen(true);
});

onUnmounted(() => {
  stopped = true;
  controller.setOpen(false);
  unsubscribeState();
  unsubscribeLifecycle();
  deactivate();
  client.disconnect();
});

function messageSender(message: ChatStateMessage): string {
  const role = message.sender?.role;
  return role === 'EndUser' ? 'You' : role ?? 'Unknown sender';
}

function messageText(message: ChatStateMessage): string {
  const body = message.payload.abstractMessage;
  return body.messageType === 'StaticContentMessage' &&
    body.staticContent.formatType === 'Text'
    ? body.staticContent.text
    : '[Non-text message: add a renderer]';
}

async function submit() {
  const text = draft.value.trim();
  if (!text || !ready.value || sending.value) return;
  sending.value = true;
  sendError.value = '';
  try {
    await client.messages.send(lifecycle.value.conversationId, {
      message: {
        id: crypto.randomUUID(),
        messageType: 'StaticContentMessage',
        staticContent: { formatType: 'Text', text },
      },
    });
    if (!stopped) draft.value = '';
  } catch (error) {
    if (!stopped) sendError.value = error instanceof Error
      ? error.message : 'Your message could not be sent.';
  } finally {
    if (!stopped) sending.value = false;
  }
}
<\/script>

<template>
  <section aria-label="Conversation">
    <p role="status">Conversation: {{ lifecycle.status }}</p>
    <ol role="log" aria-label="Messages" aria-live="polite">
      <li v-for="message in messages" :key="message.id">
        <strong>{{ messageSender(message) }}:</strong> {{ messageText(message) }}
      </li>
    </ol>
    <form @submit.prevent="submit">
      <label for="message">Message</label>
      <input id="message" v-model="draft" :disabled="!ready || sending" />
      <button :disabled="!ready || sending || !draft.trim()">
        {{ sending ? 'Sending…' : 'Send' }}
      </button>
    </form>
    <p v-if="lifecycle.error || sendError" role="alert">
      {{ lifecycle.error?.message || sendError }}
    </p>
    <button v-if="lifecycle.status === 'ended' || lifecycle.status === 'error'"
      type="button" @click="controller.start()">Start a conversation</button>
  </section>
</template>`,$=`import { Component, computed, signal, type OnDestroy, type OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  ConversationLifecycleController,
  type ChatStateMessage,
} from 'salesforce-chat-sdk';
import { client } from '../chat';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [FormsModule],
  template: \`
    <section aria-label="Conversation">
      <p role="status">Conversation: {{ lifecycle().status }}</p>
      <ol role="log" aria-label="Messages" aria-live="polite">
        @for (message of messages(); track message.id) {
          <li><strong>{{ messageSender(message) }}:</strong> {{ messageText(message) }}</li>
        }
      </ol>
      <form (ngSubmit)="submit()">
        <label for="message">Message</label>
        <input id="message" name="message" [(ngModel)]="draft"
          [disabled]="!ready() || sending()" />
        <button [disabled]="!ready() || sending() || !draft.trim()">
          {{ sending() ? 'Sending…' : 'Send' }}
        </button>
      </form>
      @if (lifecycle().error || sendError()) {
        <p role="alert">{{ lifecycle().error?.message || sendError() }}</p>
      }
      @if (lifecycle().status === 'ended' || lifecycle().status === 'error') {
        <button type="button" (click)="restart()">Start a conversation</button>
      }
    </section>
  \`,
})
export class App implements OnInit, OnDestroy {
  // This root component is the sole lifecycle owner of the shared client.
  private readonly controller = new ConversationLifecycleController({ client });
  readonly lifecycle = signal(this.controller.getSnapshot());
  readonly state = signal(client.state.getSnapshot());
  readonly sending = signal(false);
  readonly sendError = signal('');
  readonly ready = computed(() => this.lifecycle().status === 'ready');
  readonly messages = computed(() => this.state().messages.filter(
    message => message.conversationId === this.lifecycle().conversationId,
  ));
  draft = '';
  private stopped = false;
  private unsubscribeState = () => {};
  private unsubscribeLifecycle = () => {};
  private deactivate = () => {};

  ngOnInit() {
    this.unsubscribeState = client.state.subscribe(next => {
      if (!this.stopped) this.state.set(next);
    });
    this.unsubscribeLifecycle = this.controller.subscribe(() => {
      if (!this.stopped) this.lifecycle.set(this.controller.getSnapshot());
    });
    this.deactivate = this.controller.activate();
    this.controller.setOpen(true);
  }

  ngOnDestroy() {
    this.stopped = true;
    this.controller.setOpen(false);
    this.unsubscribeState();
    this.unsubscribeLifecycle();
    this.deactivate();
    client.disconnect();
  }

  restart() { this.controller.start(); }

  messageSender(message: ChatStateMessage): string {
    const role = message.sender?.role;
    return role === 'EndUser' ? 'You' : role ?? 'Unknown sender';
  }

  messageText(message: ChatStateMessage): string {
    const body = message.payload.abstractMessage;
    return body.messageType === 'StaticContentMessage' &&
      body.staticContent.formatType === 'Text'
      ? body.staticContent.text
      : '[Non-text message: add a renderer]';
  }

  async submit() {
    const text = this.draft.trim();
    if (!text || !this.ready() || this.sending()) return;
    this.sending.set(true);
    this.sendError.set('');
    try {
      await client.messages.send(this.lifecycle().conversationId, {
        message: {
          id: crypto.randomUUID(),
          messageType: 'StaticContentMessage',
          staticContent: { formatType: 'Text', text },
        },
      });
      if (!this.stopped) this.draft = '';
    } catch (error) {
      if (!this.stopped) this.sendError.set(error instanceof Error
        ? error.message : 'Your message could not be sent.');
    } finally {
      if (!this.stopped) this.sending.set(false);
    }
  }
}`,J=`import { TestBed } from '@angular/core/testing';
import { expect, it, vi } from 'vitest';
import { App } from './app';

it('renders the chat composer', async () => {
  await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
  const initialize = vi.spyOn(App.prototype, 'ngOnInit').mockImplementation(() => {});
  try {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('label[for="message"]')?.textContent).toBe('Message');
    expect(host.querySelector('form button')?.textContent?.trim()).toBe('Send');
  } finally {
    initialize.mockRestore();
  }
});`,a=(s,r)=>`\`\`\`${s}
${r}
\`\`\``,C=["# Implement a Salesforce Chat SDK integration","Implement the integration described below in my application. Make the working changes, run the available checks, and report the observed results. Do not stop after a plan. Follow the application's existing instructions, architecture, styling, package manager, and test conventions. Preserve unrelated changes.","## Install the SDK from npm","Use the salesforce-chat-sdk npm package. In an existing app, run the install command from the app directory or use the equivalent for its package manager. For a new app, use the matching scaffold below, which already installs the SDK.",a("sh",v),`Check the installed version and its exports before adapting the examples. Import the core client and auth adapters from salesforce-chat-sdk and React bindings from salesforce-chat-sdk/react. Use the source references below when you need more detail about an API.
- https://github.com/salesforce/chat-sdk/blob/main/README.md
- https://github.com/salesforce/chat-sdk/blob/main/packages/core/src/ChatClient.ts
- https://github.com/salesforce/chat-sdk/blob/main/packages/core/src/lifecycle/ConversationLifecycleController.ts
- https://github.com/salesforce/chat-sdk/blob/main/packages/react/src/useConversationLifecycle.ts
- https://github.com/salesforce/chat-sdk/blob/main/packages/react/src/useSendMessage.ts
- https://github.com/salesforce/chat-sdk/blob/main/packages/adapter-auth/src/createRestAuthAdapter.ts`,"Inspect the host application first. Keep its framework and integrate chat in the intended route or feature without replacing the shell. Choose exactly ONE matching path below: React, Vue.js, Angular, or Plain JS. None is the default. For a new application without a specified framework, ask which path I want before scaffolding it. With another existing framework, retain it and adapt the core APIs. Default to the local mock, which requires no Salesforce org or credentials and does not contact a live agent.","## Local mock server","Use Node.js 24 for the generated starters. For an existing app, check the selected toolchain’s supported versions. For local mock testing, use Git and Corepack to check out and build the development tools in a separate directory.",a("sh",R),"Start the mock in a separate terminal from the SDK repository root and keep it running. Every framework path uses this same mock; a reference React application is not required.",a("sh",P),"## Shared client configuration","For the selected path, create src/chat.ts (src/chat.js for Plain JS) using this mock configuration. Keep the client stable and scoped to its owning application. Exactly one hook, controller, or manual lifecycle must own a client. All four interface paths import this file.",a("ts",M),"## Path: React","Choose this path for a React host or an explicitly requested new React app. For a new app, scaffold it and install the SDK with these commands.",a("sh",D),"For a new app, replace src/App.tsx with this baseline. Remove starter CSS imports or adapt starter styles so they do not constrain chat. Retain the intended route and shell in an existing app.",a("tsx",N),"Run npm run dev for the generated Vite app. ChatProvider uses autoConnect={false} because useConversationLifecycle owns connection and conversation creation. Pass its conversationId to sendMessage. useSendMessage returns an object; useMessages returns records whose text is inside guarded payload.abstractMessage. Handle connection and send errors. Do not dispose a shared client during React Strict Mode’s effect rehearsal.","## Path: Vue.js","Choose this path for a Vue 3 host or an explicitly requested new Vue app. For a new app, scaffold it and install the SDK with these commands.",a("sh",V),"Replace src/App.vue with this baseline using Vue reactivity and the core lifecycle controller. Remove or adapt starter CSS. Run npm run dev.",a("vue",B),"## Path: Angular","Choose this path for an Angular host or an explicitly requested new Angular app. The generated standalone app is browser-only. For a new app, scaffold it and install the SDK with these commands.",a("sh",O),"For that starter, create vite.config.mts and index.html at the project root and add src/vite-env.d.ts. The Angular Vite plugin handles development and production builds.",a("ts",q),a("html",W),a("ts",_),"Replace src/app/app.ts with this baseline. Export App to match the generated bootstrap import and retain main.ts. It uses signals, FormsModule, and the core lifecycle controller. Remove or adapt starter styles. Run npm run dev. Preserve the bootstrap and component names of an existing Angular application.",a("ts",$),"For the generated Angular app, replace src/app/app.spec.ts with this composer test and run npm test -- --watch=false.",a("ts",J),"## Path: Plain JS","Choose this path for a host without a UI framework or an explicitly requested vanilla JavaScript app. For a new app, scaffold it and install the SDK with these commands.",a("sh",F),"Keep the starter #app element in index.html and replace src/main.js with this interface. It uses the lifecycle controller, renders from SDK state, and subscribes to updates. Run npm run dev.",a("js",U),"Call the cleanup returned by mountChat when an existing host removes the view. The generated starter registers cleanup for development hot reload.","## Shared behavior and lifecycle requirements","Provide an accessible message label, visible connection/error states, and keyboard-operable controls. Wait for conversation readiness before sending. Label messages using sender.role. Guard payload.abstractMessage.messageType and staticContent.formatType before reading text. Label unsupported content; do not claim these baselines implement rich links, choices, or files. The default send gate may wait for a participant other than the end user; investigate mock availability or routing before changing it.","Keep one lifecycle owner per client. For Vue, Angular, and Plain JS, read both snapshots, subscribe to updates, preserve failed drafts, and offer restart after error/end. On owning-view teardown, unsubscribe, deactivate controller listeners, and disconnect. Guard async completions against updates to a destroyed view. Controller deactivation does not cancel every in-flight REST request; verify teardown while connecting, creating, and sending in the host application. Call client.dispose() only at final application teardown.","## Optional: a live deployment","Use the mock by default. If I request a live Salesforce connection, obtain Url (SCRT URL), OrganizationId (org ID), and DeveloperName (deployment API name) from Setup → Embedded Service Deployments → the published Custom Client deployment → Code Snippet → Install Code Snippet. Check the app’s origin in Setup → CORS in that org. These values are public. Keep credentials and identity-signing keys on the server. Use the configuration matching the selected toolchain and preserve native configuration patterns in an existing application.","Create my-chat/.env.local with the live deployment values for any starter. Restart the dev server after editing them.",a("dotenv",K),"Replace src/chat.ts (src/chat.js for Plain JS) with this configuration. Vite loads .env.local automatically for all four starters.",a("ts",L),"### Implement the token route on your backend",`Use the SDK’s createRestAuthAdapter for the browser client. Implement POST /api/chat/token on the application backend. For a guest deployment with User Verification off, call the Salesforce unauthenticated access-token endpoint with the deployment values, the SDK client context, and the web platform and capabilities settings. See the auth adapter README for how the token route can receive client context. Pass through a fresh captchaToken if the deployment requires CAPTCHA. For User Verification on, use the authenticated access-token endpoint with a signed customerIdentityToken and authorizationType: 'JWT'. Return JSON with accessToken and, when available, lastEventId. Use the auth adapter README for optional continuation/revocation routes and the AuthAdapter interface if your application requires a different token flow.
- https://github.com/salesforce/chat-sdk/blob/main/packages/adapter-auth/README.md
- https://github.com/salesforce/chat-sdk/blob/main/packages/core/src/adapters/AuthAdapter.ts
- https://developer.salesforce.com/docs/service/messaging-api/references/miaw-api-reference?meta=generateAccessTokenForUnauthenticatedUser
- https://developer.salesforce.com/docs/service/messaging-api/references/miaw-api-reference?meta=generateAccessTokenForAuthenticatedUser`,"## Verify and hand off","Run the actual application's typecheck, relevant tests, and production build. Add focused tests for integration behavior where the application's test setup supports them. Exercise message send/reply, connection failure, send failure with draft retention, ended-conversation restart, keyboard access, and owning-view teardown. Check the built route loads and refreshes under its configured base path. Keep application-specific checks rather than substituting a syntax-only check for behavior.","Report the selected framework path, changed files, how to run the mock and application, the SDK version used, commands actually executed, pass/fail counts where available, and observed behavior supporting each claim. Include failures and their error output, checks not run and why, and remaining limitations. Do not say tests passed without running them. Distinguish mock verification from live deployment verification. Do not deploy, publish packages, commit, or push unless I explicitly request it."].join(`

`);function X(){const[s,r]=c.useState(!1),[l,t]=c.useState(""),[o,i]=c.useState(!1),m=c.useRef(null),d=c.useRef(void 0),[g,f]=c.useState(0);c.useEffect(()=>()=>{clearTimeout(d.current)},[]),c.useLayoutEffect(()=>{!s||g===0||(m.current?.focus(),m.current?.select())},[s,g]);async function b(){clearTimeout(d.current),i(!0);try{await navigator.clipboard.writeText(C),t("Instructions copied. Paste them into your coding agent."),d.current=setTimeout(()=>t(""),5e3)}catch{r(!0),t("Copy unavailable. The instructions are selected below; copy them manually."),f(u=>u+1)}finally{i(!1)}}return e.jsxs("section",{id:"coding-agent",className:"tutorial-agent","aria-labelledby":"coding-agent-title",children:[e.jsx("h2",{id:"coding-agent-title",children:"Build with your coding agent"}),e.jsx("p",{children:"Paste this brief into your coding harness of choice. It includes the SDK setup, complete starter code, source references, and checks to run. Add what you want to build before sending."}),e.jsxs("div",{className:"tutorial-agent-actions",children:[e.jsxs("button",{type:"button",className:"sdk-primary-link","aria-label":"Copy instructions for your coding agent",onClick:b,disabled:o,children:[o?"Copying…":"Copy agent instructions",e.jsxs("svg",{width:"16",height:"16",viewBox:"0 0 20 20",fill:"none",stroke:"currentColor",strokeWidth:"1.5","aria-hidden":"true",children:[e.jsx("rect",{x:"6",y:"6",width:"10",height:"11",rx:"1.5"}),e.jsx("path",{d:"M12 6V3H3v10h3"})]})]}),e.jsx("a",{href:`data:text/markdown;charset=utf-8,${encodeURIComponent(C)}`,download:"chat-sdk-agent-instructions.md",children:"Download Markdown"})]}),e.jsx("p",{className:"tutorial-agent-status",role:"status",children:l}),e.jsxs("details",{open:s,onToggle:u=>r(u.currentTarget.open),children:[e.jsx("summary",{children:"Review instructions"}),e.jsx("label",{className:"tutorial-agent-label",htmlFor:"agent-instructions-preview",children:"Instructions for your coding agent"}),e.jsx("textarea",{id:"agent-instructions-preview",ref:m,value:C,readOnly:!0,spellCheck:!1,rows:16})]})]})}const H="https://github.com/salesforce/chat-sdk",p=s=>`${H}/blob/main/${s}`,S=p("packages/core/README.md"),Z=p("packages/adapter-auth/README.md"),ee="https://help.salesforce.com/s/articleView?id=service.miaw_deployment_custom.htm&type=5",E="https://help.salesforce.com/s/articleView?id=service.miaw_security.htm&type=5",te=[["start","Install the SDK"],["install","Create your app"],["connect","Configure the client"],["interface","Build the interface"],["live","Connect a live deployment"],["next","Keep building"]],se=[["react","React"],["vue","Vue.js"],["angular","Angular"],["core","Plain JS"]];function w({value:s,onChange:r,label:l,interfaceLabels:t=!1}){return e.jsx("div",{className:"tutorial-switch",role:"group","aria-label":l,children:se.map(([o,i])=>e.jsx("button",{type:"button","aria-pressed":s===o,onClick:()=>r(o),children:t&&o!=="core"?`${i} interface`:i},o))})}function h({back:s=!1}){return e.jsx("svg",{width:"18",height:"18",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"1.7","aria-hidden":"true",children:e.jsx("path",{d:s?"m10 6-6 6 6 6M4 12h16":"M4 12h16m-6-6 6 6-6 6"})})}function ne({code:s}){return e.jsx(e.Fragment,{children:s.split(/(\/\/[^\n]*|#[^\n]*|'[^'\n]*'|"[^"\n]*"|\b(?:import|from|export|const|new|await|async|function|return|if|try|catch|type|default|void)\b)/g).map((r,l)=>e.jsx("span",{className:r.startsWith("//")||r.startsWith("#")?"tutorial-comment":r.startsWith("'")||r.startsWith('"')?"tutorial-string":/^(import|from|export|const|new|await|async|function|return|if|try|catch|type|default|void)$/.test(r)?"tutorial-keyword":void 0,children:r},l))})}function n({title:s,language:r,code:l}){const[t,o]=c.useState(""),i=c.useRef(void 0);c.useEffect(()=>()=>clearTimeout(i.current),[]);async function m(){clearTimeout(i.current);try{await navigator.clipboard.writeText(l),o("Copied")}catch{o("Copy unavailable. Select the code to copy it.")}i.current=setTimeout(()=>o(""),4e3)}return e.jsxs("figure",{className:"tutorial-code",children:[e.jsxs("figcaption",{children:[e.jsx("span",{children:s}),e.jsxs("div",{children:[e.jsx("span",{className:"tutorial-language",children:r}),e.jsxs("button",{type:"button",onClick:m,"aria-label":`Copy ${s}`,children:[e.jsxs("svg",{viewBox:"0 0 20 20",width:"14",height:"14",fill:"none",stroke:"currentColor",strokeWidth:"1.4","aria-hidden":"true",children:[e.jsx("rect",{x:"6",y:"6",width:"10",height:"11",rx:"1.5"}),e.jsx("path",{d:"M12 6V3H3v10h3"})]}),t==="Copied"?"Copied":"Copy"]})]})]}),e.jsx("pre",{tabIndex:0,"aria-label":`${s} code`,children:e.jsx("code",{children:e.jsx(ne,{code:l})})}),e.jsx("span",{className:"tutorial-copy-feedback",role:"status",children:t})]})}function y({id:s,number:r,title:l,children:t}){return e.jsxs("section",{className:"tutorial-chapter",id:s,"aria-labelledby":`${s}-title`,children:[e.jsxs("div",{className:"tutorial-chapter-heading",children:[e.jsx("span",{"aria-hidden":"true",children:r}),e.jsx("h2",{id:`${s}-title`,children:l}),e.jsx("a",{href:`#${s}`,"aria-label":`Link to ${l}`,children:"#"})]}),t]})}function ae(){const s=c.useRef(null),[r,l]=c.useState("start"),[t,o]=c.useState("react"),i=t==="core"?"src/chat.js":"src/chat.ts",m=t==="core"?"JavaScript":"TypeScript";return c.useEffect(()=>{const d=s.current;if(!d)return;const g=Array.from(d.querySelectorAll(".tutorial-chapter"));let f=0;function b(){f=0;const x=Math.max(30,Math.min(window.innerHeight*.35,240));let I="start";for(const A of g){const{top:z,height:Y}=A.getBoundingClientRect();if(z>x)break;Y>0&&(I=A.id)}l(I)}function u(){f||(f=window.requestAnimationFrame(b))}window.addEventListener("scroll",u,{passive:!0}),window.addEventListener("resize",u);const k=typeof ResizeObserver>"u"?null:new ResizeObserver(u);for(const x of g)k?.observe(x);const T=g[0]?.parentElement;if(T&&k?.observe(T),window.scrollY===0&&window.location.hash){const x=document.getElementById(window.location.hash.slice(1));x&&d.contains(x)&&x.scrollIntoView({behavior:"instant"})}return b(),()=>{window.removeEventListener("scroll",u),window.removeEventListener("resize",u),k?.disconnect(),window.cancelAnimationFrame(f)}},[]),e.jsxs("div",{ref:s,className:"sdk-showcase sdk-tutorial",children:[e.jsxs("header",{className:"sdk-header sdk-container",children:[e.jsx("a",{href:j("/"),className:"sdk-brand","aria-label":"Salesforce Chat SDK home",children:e.jsxs("span",{children:["Salesforce Chat ",e.jsx("b",{children:"SDK"})]})}),e.jsxs("nav",{"aria-label":"Developer navigation",children:[e.jsx("a",{href:j("/"),children:"The showcase"}),e.jsxs("a",{className:"sdk-nav-source",href:H,target:"_blank",rel:"noreferrer",children:["SDK source ",e.jsx(h,{})]})]})]}),e.jsxs("main",{children:[e.jsx("section",{className:"tutorial-hero","aria-labelledby":"tutorial-title",children:e.jsxs("div",{className:"sdk-container tutorial-hero-grid",children:[e.jsxs("div",{className:"tutorial-hero-copy",children:[e.jsxs("a",{className:"tutorial-back",href:j("/"),children:[e.jsx(h,{back:!0})," Back to the showcase"]}),e.jsx("p",{className:"sdk-eyebrow",children:"DEVELOPER TUTORIAL"}),e.jsxs("h1",{id:"tutorial-title",children:["Build beyond",e.jsx("br",{}),"the chat box."]}),e.jsxs("p",{children:["Start with a conversation.",e.jsx("br",{}),"Make the rest of the experience yours."]}),e.jsxs("a",{className:"sdk-primary-link",href:"#start",children:["Install the SDK ",e.jsx(h,{})]}),e.jsxs("a",{className:"tutorial-agent-jump",href:"#coding-agent",children:["Use with a coding agent ",e.jsx(h,{})]}),e.jsxs("div",{className:"tutorial-requirements",children:[e.jsx("span",{children:"React · Vue.js · Angular · Plain JS"}),e.jsx("span",{children:"Node.js 24"}),e.jsx("span",{children:"Available on npm"})]})]}),e.jsxs("div",{className:"tutorial-hero-code",children:[e.jsxs("div",{className:"tutorial-flow","aria-label":"Conversation lifecycle",children:[e.jsx("span",{children:"Configure"}),e.jsx(h,{}),e.jsx("span",{children:"Connect"}),e.jsx(h,{}),e.jsx("span",{children:"Create"})]}),e.jsx(n,{title:"The core idea",language:"TypeScript",code:Q})]})]})}),e.jsxs("div",{className:"sdk-container tutorial-layout",children:[e.jsx("aside",{className:"tutorial-sidebar",children:e.jsxs("nav",{"aria-label":"Tutorial chapters",children:[e.jsx("p",{children:"IN THIS TUTORIAL"}),e.jsx("ol",{children:te.map(([d,g],f)=>e.jsx("li",{children:e.jsxs("a",{href:`#${d}`,"aria-current":r===d?"location":void 0,onClick:()=>l(d),children:[e.jsx("span",{children:String(f+1).padStart(2,"0")}),g]})},d))})]})}),e.jsxs("article",{className:"tutorial-article","aria-label":"Build with the Salesforce Chat SDK",children:[e.jsx(X,{}),e.jsxs(y,{id:"start",number:"01",title:"Install the SDK",children:[e.jsxs("p",{children:["Install ",e.jsx("a",{href:"https://www.npmjs.com/package/salesforce-chat-sdk",children:"salesforce-chat-sdk"})," from your application directory. The framework-independent core client and auth adapters work with any framework. React bindings are available at ",e.jsx("code",{children:"salesforce-chat-sdk/react"}),"."]}),e.jsx(n,{title:"Install from npm",language:"Terminal",code:v}),e.jsx("p",{children:"Starting a new app? Choose a framework in the next step for commands that scaffold the app and install the SDK together."})]}),e.jsxs(y,{id:"install",number:"02",title:"Create your app",children:[e.jsx("p",{children:"Use Node.js 24 and npm for the starters below. If you already have an app, use the install command above and select your framework to see the matching code throughout the guide."}),e.jsx(w,{value:t,onChange:o,label:"App framework"}),t==="react"&&e.jsx(n,{title:"Create a React app",language:"Terminal",code:D},"react"),t==="vue"&&e.jsx(n,{title:"Create a Vue.js app",language:"Terminal",code:V},"vue"),t==="angular"&&e.jsxs(e.Fragment,{children:[e.jsxs("p",{children:["Scaffold a browser-only Angular 21 app. The ",e.jsx("a",{href:"https://angular.dev/ecosystem/custom-build-pipeline",children:"Angular Vite plugin"})," builds the app and lets it use the same configuration as the other starters."]}),e.jsx(n,{title:"Create an Angular app",language:"Terminal",code:O},"angular"),e.jsxs("p",{children:["Add these three files. Put ",e.jsx("code",{children:"vite.config.mts"})," and ",e.jsx("code",{children:"index.html"})," beside ",e.jsx("code",{children:"package.json"}),", and keep the generated bootstrap in ",e.jsx("code",{children:"src/main.ts"}),"."]}),e.jsx(n,{title:"vite.config.mts",language:"TypeScript",code:q}),e.jsx(n,{title:"index.html",language:"HTML",code:W}),e.jsx(n,{title:"src/vite-env.d.ts",language:"TypeScript",code:_})]}),t==="core"&&e.jsx(n,{title:"Create a Plain JS app",language:"Terminal",code:F},"core")]}),e.jsxs(y,{id:"connect",number:"03",title:"Configure the client",children:[e.jsxs("p",{children:["The examples use a local mock so you can send messages without a Salesforce org. Set up the mock below, or use the ",e.jsx("a",{href:"#live",children:"live deployment configuration"})," if you already have a deployment."]}),e.jsxs("details",{className:"tutorial-disclosure",children:[e.jsx("summary",{children:"Set up the local mock server"}),e.jsx("p",{children:"Use Git and Corepack to check out and build the SDK’s development tools in a separate directory."}),e.jsx(n,{title:"Get the mock server source",language:"Terminal",code:R}),e.jsx("p",{children:"Start the shared mock from the SDK repository root and keep it running while you build your application."}),e.jsx(n,{title:"Start the mock server",language:"Terminal",code:P}),e.jsxs("div",{className:"tutorial-checkpoint",children:[e.jsx("strong",{children:"Check your result"}),e.jsxs("p",{children:["Confirm the terminal reports that the mock is listening on ",e.jsx("code",{children:"http://localhost:3001"}),"."]})]}),e.jsxs("p",{children:["With the mock running, open another terminal at the SDK repository root and run this command to try the React reference app. See the ",e.jsx("a",{href:p("examples/react-client/README.md"),children:"React reference app setup"}),"."]}),e.jsx(n,{title:"Start the React reference app",language:"Terminal",code:G})]}),e.jsxs("p",{children:["Create ",e.jsx("code",{children:i})," with one stable client instance. Use the same configuration and auth adapter with any framework."]}),e.jsx(w,{value:t,onChange:o,label:"Client framework"}),t==="react"&&e.jsxs("p",{children:["Remove the starter imports for ",e.jsx("code",{children:"src/App.css"})," and ",e.jsx("code",{children:"src/index.css"}),", or replace those styles so they do not constrain your chat interface."]}),t==="vue"&&e.jsxs("p",{children:["Remove the starter ",e.jsx("code",{children:"src/style.css"})," import from ",e.jsx("code",{children:"src/main.ts"}),", or replace its styles. The next step replaces ",e.jsx("code",{children:"src/App.vue"}),"."]}),t==="angular"&&e.jsxs("p",{children:["The next step replaces ",e.jsx("code",{children:"src/app/app.ts"})," with a standalone component and inline template. Keep the CLI’s bootstrap in ",e.jsx("code",{children:"src/main.ts"})," and place the shared client in ",e.jsx("code",{children:"src/chat.ts"}),"."]}),t==="core"&&e.jsxs("p",{children:["Keep the starter’s ",e.jsx("code",{children:"#app"})," element in ",e.jsx("code",{children:"index.html"}),". The next step replaces ",e.jsx("code",{children:"src/main.js"})," with the chat interface."]}),e.jsx(n,{title:i,language:m,code:M}),e.jsxs("div",{className:"tutorial-callout",children:[e.jsx("strong",{children:"Local development configuration"}),e.jsxs("p",{children:["These values match the SDK’s mock server. Use ",e.jsx("code",{children:"createDevAuthAdapter"})," for development and ",e.jsx("code",{children:"createRestAuthAdapter"})," with your app’s token endpoint for a ",e.jsx("a",{href:"#live",children:"live deployment"}),"."]})]}),e.jsx("p",{children:"The client owns transport and conversation state. Your app owns the page, the message renderer, and what happens around the conversation."})]}),e.jsxs(y,{id:"interface",number:"04",title:"Build the interface",children:[e.jsx("p",{children:"Continue with the framework selected above, or choose another path. If you switch frameworks, use its matching app setup in step 2 before copying the interface code."}),e.jsx(w,{value:t,onChange:o,label:"Interface example",interfaceLabels:!0}),t==="react"&&e.jsxs("div",{children:[e.jsxs("p",{children:["Replace ",e.jsx("code",{children:"src/App.tsx"})," with the following. The lifecycle hook owns the connection, so the provider’s ",e.jsx("code",{children:"autoConnect"})," is disabled. Pass its conversation ID explicitly when sending."]}),e.jsx(n,{title:"src/App.tsx",language:"React + TypeScript",code:N}),e.jsxs("p",{children:["Run ",e.jsx("code",{children:"npm run dev"})," in ",e.jsx("code",{children:"my-chat/"})," and open the printed URL. Wait for ",e.jsx("code",{children:"ready"}),", then send a message. The form keeps your draft if sending fails, and offers a new conversation after the previous one ends."]}),e.jsxs("p",{children:["This renderer handles plain text and labels other message types. Add renderers for rich links, choices, files, and streaming content before using those features. For the mock’s word-by-word output, the ",e.jsx("a",{href:p("examples/react-client/README.md"),children:"SDK’s reference React app"})," has a fuller renderer."]})]},"react"),t==="core"&&e.jsxs("div",{children:[e.jsxs("p",{children:["Replace ",e.jsx("code",{children:"src/main.js"})," with this interface. It subscribes to SDK state and renders the transcript and message form with browser APIs."]}),e.jsx(n,{title:"src/main.js",language:"JavaScript",code:U}),e.jsxs("div",{className:"tutorial-checkpoint",children:[e.jsx("strong",{children:"Try your Plain JS interface"}),e.jsxs("p",{children:["With the mock running, run ",e.jsx("code",{children:"npm run dev"}),". Wait for ",e.jsx("code",{children:"ready"}),", send a message, and check the sender labels on your message and the reply."]})]}),e.jsxs("p",{children:["Call the cleanup returned by ",e.jsx("code",{children:"mountChat"})," when the view closes. The starter registers it for development hot reload."]})]},"core"),t==="vue"&&e.jsxs("div",{children:[e.jsx("p",{children:"Use Vue 3’s Composition API with the framework-independent core client. Use the app created in step 2 and the shared client from step 3."}),e.jsxs("p",{children:["Create ",e.jsx("code",{children:"src/chat.ts"})," using the shared ",e.jsx("a",{href:"#connect",children:"mock client configuration"}),". Replace ",e.jsx("code",{children:"src/App.vue"})," with this single-file component and remove the Vite starter styles if you want an unstyled baseline."]}),e.jsx(n,{title:"src/App.vue",language:"Vue + TypeScript",code:B}),e.jsxs("div",{className:"tutorial-checkpoint",children:[e.jsx("strong",{children:"Try your Vue.js interface"}),e.jsxs("p",{children:["Keep the SDK mock running, then run ",e.jsx("code",{children:"npm run dev"})," in this app. Wait for ",e.jsx("code",{children:"ready"})," and send a message. Check the outgoing text and reply, a retained draft after a send failure, and the restart button after a connection error or ended conversation."]})]}),e.jsx("p",{children:"The component mirrors SDK snapshots into Vue refs and releases subscriptions when it unmounts. Mount one conversation owner per client. It renders plain text and labels unsupported content; add renderers for streaming and rich messages as your product needs them."})]},"vue"),t==="angular"&&e.jsxs("div",{children:[e.jsxs("p",{children:["Build an Angular 21 standalone component with signals for SDK state. Use the browser-only starter from step 2 and the shared client from step 3. Use a compatible Node.js version from the ",e.jsx("a",{href:"https://angular.dev/reference/versions",children:"Angular compatibility table"}),"."]}),e.jsxs("p",{children:["Create ",e.jsx("code",{children:"src/chat.ts"})," using the shared ",e.jsx("a",{href:"#connect",children:"mock client configuration"}),". Replace ",e.jsx("code",{children:"src/app/app.ts"})," with the component below. It exports ",e.jsx("code",{children:"App"})," for the CLI starter’s existing bootstrap. Its inline template replaces the starter HTML and styles."]}),e.jsx(n,{title:"src/app/app.ts",language:"Angular + TypeScript",code:$}),e.jsxs("details",{className:"tutorial-disclosure",children:[e.jsx("summary",{children:"Update the Angular starter test"}),e.jsxs("p",{children:["Replace ",e.jsx("code",{children:"src/app/app.spec.ts"})," with this test. It checks the message form without opening a connection. Run ",e.jsx("code",{children:"npm test -- --watch=false"}),"."]}),e.jsx(n,{title:"src/app/app.spec.ts",language:"TypeScript",code:J})]}),e.jsxs("div",{className:"tutorial-checkpoint",children:[e.jsx("strong",{children:"Try your Angular interface"}),e.jsxs("p",{children:["Keep the SDK mock running, then run ",e.jsx("code",{children:"npm run dev"})," in this app. Wait for ",e.jsx("code",{children:"ready"}),", send a message, and check that SDK events update the list. Verify send errors retain the draft and navigating away releases the subscriptions."]})]}),e.jsx("p",{children:"Signals notify Angular when SDK callbacks change state. Keep this client scoped to one mounted conversation owner. The example disables server rendering because the SDK connection belongs in the browser."})]},"angular"),t!=="react"&&e.jsx("p",{children:"This starter is intended for an application-root conversation. Teardown stops UI updates and disconnects the transport, but the SDK controller cannot cancel conversation creation already in progress. If embedding chat in a rapidly toggled route, coordinate that pending lifecycle before reusing the client."}),e.jsxs("div",{className:"tutorial-checkpoint",children:[e.jsx("strong",{children:"The state follows the conversation"}),e.jsxs("p",{children:["Use ",e.jsx("code",{children:"sender.role"})," to label who spoke and check ",e.jsx("code",{children:"payload.abstractMessage"})," before rendering its text. The client owns conversation state; your framework owns the interface. Filter the transcript by the active conversation ID so a restart shows the new conversation. Keep one lifecycle owner per client and disconnect when its view unmounts."]})]}),e.jsxs("p",{children:["Call ",e.jsx("code",{children:"client.dispose()"})," only at final application teardown. Keep a shared client reusable while its application is running."]}),e.jsxs("p",{className:"tutorial-reference",children:[e.jsx("a",{href:`${S}#conversation-lifecycle`,children:"SDK conversation lifecycle"}),t==="react"&&e.jsxs(e.Fragment,{children:[" · ",e.jsx("a",{href:p("packages/react/README.md"),children:"React bindings"})," · ",e.jsx("a",{href:p("packages/react/src/index.ts"),children:"React exports"})]})]}),t==="react"&&e.jsxs(e.Fragment,{children:[e.jsxs("p",{children:[e.jsx("code",{children:"ChatProvider"})," shares the client. The package also includes unstyled ",e.jsx("code",{children:"MessageList"}),", ",e.jsx("code",{children:"Composer"}),", ",e.jsx("code",{children:"TypingIndicator"}),", and ",e.jsx("code",{children:"ConnectionStatus"})," components."]}),e.jsxs("p",{children:["The example uses ",e.jsx("code",{children:"useConversationLifecycle"}),", ",e.jsx("code",{children:"useMessages"}),", and ",e.jsx("code",{children:"useSendMessage"}),". Use ",e.jsx("code",{children:"useConnectionState"}),", ",e.jsx("code",{children:"useConversation"}),", ",e.jsx("code",{children:"useConversationStatus"}),", ",e.jsx("code",{children:"useParticipants"}),", ",e.jsx("code",{children:"useTypingIndicator"}),", and ",e.jsx("code",{children:"useChatClient"})," to build other parts of your interface."]})]})]}),e.jsxs(y,{id:"live",number:"05",title:"Connect a live deployment",children:[e.jsxs("p",{children:["In Salesforce Setup, open ",e.jsx("strong",{children:"Embedded Service Deployments"})," and select your published Custom Client deployment. In the ",e.jsx("strong",{children:"Code Snippet"})," tile, click ",e.jsx("strong",{children:"Install Code Snippet"}),". Copy ",e.jsx("code",{children:"Url"})," (the SCRT URL), ",e.jsx("code",{children:"OrganizationId"})," (the org ID), and ",e.jsx("code",{children:"DeveloperName"})," (the deployment API name). See the ",e.jsx("a",{href:ee,target:"_blank",rel:"noopener noreferrer",children:"Custom Client deployment instructions"}),"."]}),e.jsxs("p",{children:["In ",e.jsx("a",{href:E,target:"_blank",rel:"noopener noreferrer",children:"Salesforce Setup → CORS"}),", add your app’s origin, including its scheme and any port."]}),e.jsx(w,{value:t,onChange:o,label:"Live deployment framework"}),e.jsxs("p",{children:["Put the live deployment values in ",e.jsx("code",{children:"my-chat/.env.local"})," for any starter. Vite loads the file automatically. These values are public. Restart the dev server after editing them."]}),e.jsx(n,{title:"Live deployment configuration",language:".env.local",code:K}),e.jsxs("p",{children:["Replace ",e.jsx("code",{children:i})," with the live client. ",e.jsx("code",{children:"createRestAuthAdapter"})," calls your app’s ",e.jsx("code",{children:"POST /api/chat/token"})," route and caches the Salesforce access token returned by that route."]}),e.jsx(n,{title:i+" · Salesforce auth",language:m,code:L},t),e.jsxs("div",{className:"tutorial-callout",children:[e.jsx("strong",{children:"Implement the token route on your backend"}),e.jsxs("p",{children:["For a guest deployment with User Verification off, have the route call the Salesforce ",e.jsx("a",{href:"https://developer.salesforce.com/docs/service/messaging-api/references/miaw-api-reference?meta=generateAccessTokenForUnauthenticatedUser",children:"unauthenticated access-token endpoint"})," with your deployment values, client context, and the web platform and capabilities settings. Return JSON containing ",e.jsx("code",{children:"accessToken"})," and forward ",e.jsx("code",{children:"lastEventId"})," when present so the SDK can replay missed events. If the deployment uses CAPTCHA, collect a fresh ",e.jsx("code",{children:"captchaToken"})," and pass it through to Salesforce."]})]}),e.jsxs("p",{children:["With User Verification on, use the ",e.jsx("a",{href:"https://developer.salesforce.com/docs/service/messaging-api/references/miaw-api-reference?meta=generateAccessTokenForAuthenticatedUser",children:"authenticated access-token endpoint"})," on your backend. Exchange a signed ",e.jsx("code",{children:"customerIdentityToken"})," with ",e.jsx("code",{children:"authorizationType: 'JWT'"})," and keep signing keys on the server."]}),e.jsxs("p",{children:["The ",e.jsx("a",{href:Z,children:"auth adapter README"})," covers optional continuation and revocation routes. For a different token flow, implement the ",e.jsx("a",{href:p("packages/core/src/adapters/AuthAdapter.ts"),children:e.jsx("code",{children:"AuthAdapter"})})," interface and pass it to ",e.jsx("code",{children:"ChatClient"}),"."]})]}),e.jsxs(y,{id:"next",number:"06",title:"Keep building",children:[e.jsxs("p",{children:["Read the ",e.jsx("a",{href:p("README.md"),children:"SDK README"})," for the package overview and the ",e.jsx("a",{href:S,children:"core README"})," for client configuration, lifecycle, and events. Adapters connect the SDK to your authentication, state, and storage systems."]}),e.jsxs("div",{className:"tutorial-next-links",children:[e.jsxs("a",{href:p("packages/adapter-webstorage/README.md"),children:[e.jsxs("div",{children:[e.jsx("strong",{children:"Restore after a reload"}),e.jsx("span",{children:"Persist and replay domain events with the Web Storage adapter."})]}),e.jsx(h,{})]}),e.jsxs("a",{href:p("packages/adapter-broadcast-channel/README.md"),children:[e.jsxs("div",{children:[e.jsx("strong",{children:"Coordinate across tabs"}),e.jsx("span",{children:"Sync same-origin instances with the BroadcastChannel adapter."})]}),e.jsx(h,{})]}),e.jsxs("a",{href:p("packages/adapter-redux/README.md"),children:[e.jsxs("div",{children:[e.jsx("strong",{children:"Use your Redux store"}),e.jsx("span",{children:"Connect the SDK to an application-owned state adapter."})]}),e.jsx(h,{})]}),e.jsxs("a",{href:`${S}#extending-the-client`,children:[e.jsxs("div",{children:[e.jsx("strong",{children:"Extend the client with plugins"}),e.jsx("span",{children:"Register plugins to add operations, handle custom server-sent events, or track feature-specific state."})]}),e.jsx(h,{})]})]}),e.jsx("h3",{children:"When something doesn’t connect"}),e.jsxs("div",{className:"tutorial-troubleshooting",children:[e.jsxs("details",{children:[e.jsx("summary",{children:"The local app can’t reach the mock"}),e.jsxs("p",{children:["Check the mock server terminal is still serving on ",e.jsx("code",{children:"http://localhost:3001"}),". Confirm ",e.jsx("code",{children:i})," uses that URL. If the port is occupied, stop the conflicting service or match the mock server’s configured port."]})]}),e.jsxs("details",{children:[e.jsx("summary",{children:"npm can’t find the SDK"}),e.jsxs("p",{children:["Check that your registry serves ",e.jsx("code",{children:"salesforce-chat-sdk"})," with ",e.jsx("code",{children:"npm view salesforce-chat-sdk version"}),". If you use a private registry, check that it mirrors the public npm package."]})]}),e.jsxs("details",{children:[e.jsx("summary",{children:"The connection opens but sending waits"}),e.jsxs("p",{children:["Check that a conversation exists and the lifecycle reports ",e.jsx("code",{children:"ready"}),". The default send gate waits for a participant other than the end user. Check mock output or live routing before changing the gate."]})]}),e.jsxs("details",{children:[e.jsx("summary",{children:"A live deployment rejects the connection"}),e.jsxs("p",{children:["If the browser console shows a CORS error on a Salesforce request, open ",e.jsx("a",{href:E,target:"_blank",rel:"noopener noreferrer",children:"Salesforce Setup → CORS"})," in the deployment’s org and verify the allowlist contains your app’s exact origin, including its scheme and any port."]}),e.jsx("p",{children:"In the browser’s Network tab, check the failed request and response. Compare the SCRT URL, org ID, and deployment API name with the deployment’s Code Snippet. For a 401 or 403, check how your backend obtains and returns the Salesforce access token."})]})]})]})]})]}),e.jsx("section",{className:"tutorial-closing",children:e.jsx("div",{className:"sdk-container",children:e.jsxs("div",{children:[e.jsx("p",{className:"sdk-eyebrow",children:"FROM THE GUIDE TO THE CANVAS"}),e.jsx("h2",{children:"What will you build?"}),e.jsx("p",{children:"See how conversation fits into three different experiences."}),e.jsxs("a",{className:"sdk-light-link",href:j("/"),children:["Explore the showcase ",e.jsx(h,{})]})]})})})]}),e.jsxs("footer",{className:"sdk-footer sdk-container",children:[e.jsx("span",{children:"Salesforce Chat SDK · Developer tutorial"}),e.jsxs("a",{href:"#tutorial-title",children:["Back to top ",e.jsx(h,{})]})]})]})}export{n as CodeBlock,ae as DeveloperTutorialPage};
