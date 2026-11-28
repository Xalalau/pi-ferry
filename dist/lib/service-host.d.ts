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
export declare function createServiceReceiver(service: ServiceHost, queue: TelegramQueueStateStore<ExtensionContext>): {
    frozen: () => boolean;
    wake: () => void | undefined;
    completed(id: number, key?: string): void;
    settle(ctx: ExtensionContext, context: TelegramSessionContextStore<ExtensionContext>, onStart: (ctx: ExtensionContext) => unknown, report: (kind: "host", error: unknown) => void): void;
    bind(p: ReceiverPorts): void;
};
export declare function handoffQueuedPrompts<T>(ports: {
    getItems(): TelegramQueueItem<T>[];
    setItems(items: TelegramQueueItem<T>[]): void;
    current(): boolean;
    hasPendingDispatch(): boolean;
    ready(item: TelegramQueueItem<T>): boolean;
    submit(content: TelegramPromptContent[]): Promise<void>;
    commit(items: PendingTelegramTurn[]): boolean;
}): Promise<number>;
export {};
