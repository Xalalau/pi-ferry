/**
 * Opt-in service receiver, update settlement and source-session queue transfer.
 * Zones: telegram, pi agent
 */
import { buildTelegramSlashCatalogueHtml, registerTelegramBotCommands } from './commands.ts';
import type { TelegramBotCommandDefinition, TelegramBotCommandRegistrationDeps, TelegramPromptTemplateMenuCommand } from './commands.ts';
import type { TelegramSessionContextStore } from './lifecycle.ts';
import type { TelegramLockedPollingRuntime } from './locks.ts';
import type { ExtensionContext } from './pi.ts';
import type { PendingTelegramTurn, TelegramPromptContent, TelegramQueueItem, TelegramQueueStateStore, TelegramTransportStampRuntime } from './queue.ts';
import type { TelegramUpdateAdmissionRuntimeBinding, TelegramUpdateExecutionFence } from './updates.ts';

/** Only trusted, in-process service composition receives this port. No client, tokens or raw journal. */
export interface ServiceRuntime {
  start(): Promise<void>;
  stop(): Promise<unknown>;
  assertOwner(): void;
  afterRemoval(execution: TelegramUpdateExecutionFence, action: (assertCurrent: () => void) => void): void;
  handoff(): Promise<void>;
  assertEmpty(): void;
  cancelHandoff(): void;
  catalogue(): string;
}
export interface ServiceHost {
  ownerId: number;
  bind(runtime: ServiceRuntime): void;
  onStarted(): Promise<boolean>;
  submit(content: TelegramPromptContent[]): Promise<void>;
  menuRegistered(commands: readonly TelegramBotCommandDefinition[]): void;
  menu(commands: readonly TelegramBotCommandDefinition[]): TelegramBotCommandDefinition[];
}

interface ReceiverPorts extends TelegramBotCommandRegistrationDeps {
  getContext(): ExtensionContext | undefined;
  getOwner(): number | undefined;
  getProfile(): string;
  polling: Pick<TelegramLockedPollingRuntime<ExtensionContext>, 'start' | 'stop' | 'captureCurrentTransportAuthority'>;
  admission: Pick<TelegramUpdateAdmissionRuntimeBinding<ExtensionContext>, 'getActive' | 'getSettlement' | 'hasPendingQueueMutationForItem'>;
  hasPendingDispatch(): boolean;
  isActive: TelegramTransportStampRuntime['isActive'];
  getPromptTemplateCommands(): readonly TelegramPromptTemplateMenuCommand[];
}

export function createServiceReceiver(service: ServiceHost, queue: TelegramQueueStateStore<ExtensionContext>) {
  let frozen = false, wake: (() => void) | undefined;
  const navigation = new Map<number, { key: string; run(): void }>();
  const publish = queue.setQueuedItems;
  queue.setQueuedItems = items => { publish(items); wake?.(); };
  return {
    frozen: () => frozen,
    wake: () => wake?.(),
    completed(id: number, key?: string) {
      wake?.();
      const job = navigation.get(id);
      if (job && job.key === key) { navigation.delete(id); job.run(); }
    },
    settle(ctx: ExtensionContext, context: TelegramSessionContextStore<ExtensionContext>, onStart: (ctx: ExtensionContext) => unknown, report: (kind: 'host', error: unknown) => void) {
      const generation = context.getGeneration();
      void service.onStarted().then(connected => {
        if (connected && context.isCurrent(ctx, generation)) return onStart(ctx);
      }).catch(error => report('host', error));
    },
    bind(p: ReceiverPorts) {
      const context = () => {
        const ctx = p.getContext();
        if (!ctx || !Number.isSafeInteger(service.ownerId) || service.ownerId <= 0 || p.getOwner() !== service.ownerId || p.getProfile() !== 'default') throw Error('Service pairing is not current.');
        return ctx;
      };
      const assertOwner = () => {
        context();
        if (!p.polling.captureCurrentTransportAuthority()?.()) throw Error('Service transport is no longer current.');
      };
      service.bind({
        assertOwner,
        async start() {
          const result = await p.polling.start(context(), { vacantOnly: true, assertAuthority: context });
          if (!result.ok) throw Error('Service transport unavailable.');
          const current = p.polling.captureCurrentTransportAuthority();
          let menu: TelegramBotCommandDefinition[] = [];
          await registerTelegramBotCommands({ setMyCommands: (commands, options) => p.setMyCommands(menu = service.menu(commands), options) }, {
            assertAuthority() { if (!current?.()) throw Error('Service menu authority expired.'); assertOwner(); },
          });
          service.menuRegistered(menu);
        },
        stop() { navigation.clear(); return p.polling.stop(); },
        catalogue: () => buildTelegramSlashCatalogueHtml({ promptTemplates: p.getPromptTemplateCommands() }),
        afterRemoval(execution, action) {
          execution.assertCurrent(); assertOwner();
          const current = p.polling.captureCurrentTransportAuthority();
          const key = p.admission.getActive()?.getJournalBindingKey();
          if (!key) throw Error('Missing source journal identity.');
          const assertCurrent = () => { if (!current?.()) throw Error('Navigation authority expired.'); assertOwner(); };
          navigation.set(execution.updateId, { key, run() { assertCurrent(); action(assertCurrent); } });
        },
        cancelHandoff() { frozen = false; },
        assertEmpty() {
          if (queue.hasQueuedItems() || p.hasPendingDispatch() || p.admission.getActive()?.getJournalEntryCount()) throw Error('Source still has pending work.');
        },
        async handoff() {
          const ctx = context(), current = p.polling.captureCurrentTransportAuthority();
          assertOwner(); frozen = true;
          const admission = p.admission.getActive();
          if (!admission) throw Error('No source admission runtime.');
          const deadline = Date.now() + 2500;
          const receipt = queue.getQueuedItems().flatMap(item => item.admissionReceipts ?? [])[0];
          if (receipt) {
            const queueOwner = admission.getQueueReceiptOwner(receipt);
            if (!queueOwner) throw Error('Receipt owner is not ready.');
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([admission.publishAcceptedQueueReceipt({ receipt, queueOwner, ctx }),
                new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('Admission barrier timed out.')), 2500); })]);
            } finally { clearTimeout(timer); }
          }
          const ready = (item: TelegramQueueItem<ExtensionContext>) => p.admission.getSettlement()?.isItemReady(item) ?? !item.admissionReceipts?.length;
          for (;;) {
            assertOwner();
            if (!current?.()) throw Error('Stale source.');
            const items = queue.getQueuedItems();
            const ids = new Set(items.flatMap(item => item.admissionReceipts?.flatMap(r => r.sourceUpdateIds) ?? []));
            if (admission.getJournalEntryCount() <= ids.size && items.every(ready)) break;
            const remaining = deadline - Date.now();
            if (remaining <= 0) throw Error('Source updates are still in admission.');
            await new Promise<void>(resolve => {
              const done = () => { clearTimeout(timer); wake = undefined; resolve(); };
              const timer = setTimeout(done, remaining); wake = done;
            });
          }
          await handoffQueuedPrompts({
            getItems: queue.getQueuedItems, setItems: queue.setQueuedItems,
            current: () => frozen && current() && p.getOwner() === service.ownerId,
            hasPendingDispatch: p.hasPendingDispatch,
            ready: item => ready(item) && p.isActive(item.transportStamp) && !p.admission.hasPendingQueueMutationForItem(item),
            submit: service.submit,
            commit(items) {
              const receipts = items.flatMap(item => item.admissionReceipts ?? []);
              return !receipts.length || p.admission.getSettlement()?.onPromptHandedOff({ admissionReceipts: receipts }, ctx) === true;
            },
          });
        },
      });
    },
  };
}

export async function handoffQueuedPrompts<T>(ports: {
  getItems(): TelegramQueueItem<T>[];
  setItems(items: TelegramQueueItem<T>[]): void;
  current(): boolean;
  hasPendingDispatch(): boolean;
  ready(item: TelegramQueueItem<T>): boolean;
  submit(content: TelegramPromptContent[]): Promise<void>;
  commit(items: PendingTelegramTurn[]): boolean;
}): Promise<number> {
  if (!ports.current() || ports.hasPendingDispatch()) throw Error('Native queue is not ready for handoff.');
  const items: PendingTelegramTurn[] = [];
  let namespace: string | undefined;
  for (const item of ports.getItems()) {
    const key = JSON.stringify([item.chatId, item.target?.chatId, item.target?.threadId, item.transportStamp]);
    if (item.kind !== 'prompt' || item.queueLane === 'control' || item.steerAttempted || item.reactionSuppressionEmoji ||
      item.guestQueryId !== undefined || item.guestInlineMessageId !== undefined || !ports.ready(item) ||
      (namespace !== undefined && namespace !== key) || !item.content.every(part => ['text', 'image'].includes(part.type)))
      throw Error('Queue contains an unsupported or unready item.');
    items.push(item); namespace = key;
  }
  if (!items.length) return 0;
  const content: TelegramPromptContent[] = [{ type: 'text', text: '[telegram]\nPending messages from this session before detaching:\n' }];
  for (const item of items) {
    if (content.length > 1) content.push({ type: 'text', text: '\n\n' });
    content.push(...item.content);
  }
  if (Buffer.byteLength(JSON.stringify(content)) > 262144) throw Error('Queue handoff exceeds the packet limit.');
  if (!ports.current() || ports.hasPendingDispatch() || items.some(item => !ports.getItems().includes(item) || !ports.ready(item))) throw Error('Queue changed before publication.');
  // An unknown SDK or journal outcome must never return these objects to executable work.
  for (const item of items) item.steerAttempted = true;
  await ports.submit(structuredClone(content));
  if (!ports.current() || !ports.commit(items)) throw Error('Native settlement unconfirmed; do not replay.');
  const sent = new Set<TelegramQueueItem<T>>(items);
  ports.setItems(ports.getItems().filter(item => !sent.has(item)));
  if (ports.getItems().length) throw Error('New items arrived during handoff; stay on the source session.');
  return items.length;
}
