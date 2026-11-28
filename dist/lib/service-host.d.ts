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
export declare function handoffQueuedPrompts<T>(ports: {
    getItems(): TelegramQueueItem<T>[];
    setItems(items: TelegramQueueItem<T>[]): void;
    current(): boolean;
    hasPendingDispatch(): boolean;
    ready(item: TelegramQueueItem<T>): boolean;
    submit(content: TelegramPromptContent[]): Promise<void>;
    commit(items: PendingTelegramTurn[]): boolean;
}): Promise<number>;
