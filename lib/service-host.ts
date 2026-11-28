/** Opt-in service receiver contract and source-session queue transfer. Zones: telegram, pi agent. */
import type { TelegramBotCommandDefinition } from './commands.ts';
import type { PendingTelegramTurn, TelegramPromptContent, TelegramQueueItem } from './queue.ts';
import type { TelegramUpdateExecutionFence } from './updates.ts';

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
