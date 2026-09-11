import type { ChatMessage } from "./chat";
import {
  parseHistory,
  serializeHistory,
  STORAGE_KEY,
  validateHistory,
} from "./history";

export const CONVERSATION_DATABASE = "geto-conversations-v1";
export const FALLBACK_STORAGE_KEY = "geto-conversation-fallback-v1";
const OBJECT_STORE = "conversations";
const RECORD_KEY = "current";

type LocalStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type ConversationStoreOptions = {
  indexedDB?: IDBFactory | null;
  localStorage?: LocalStorage | null;
  databaseName?: string;
  timeoutMs?: number;
};
export type StorageResult = { warning: boolean };
export type ConversationLoadResult = StorageResult & {
  messages: ChatMessage[] | null;
  canSave: boolean;
};
export type ConversationStore = {
  load(): Promise<ConversationLoadResult>;
  save(messages: ChatMessage[]): Promise<StorageResult>;
  clear(): Promise<StorageResult>;
};
type Snapshot = {
  version: 1;
  revision: number;
  messages: ChatMessage[] | null;
};

function parseSnapshot(value: unknown, images: boolean): Snapshot | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<Snapshot>;
  if (
    record.version !== 1 ||
    !Number.isSafeInteger(record.revision) ||
    (record.revision ?? -1) < 0
  )
    return null;
  const messages =
    record.messages === null ? null : validateHistory(record.messages, images);
  if (record.messages !== null && !messages) return null;
  return { version: 1, revision: record.revision!, messages };
}

export function createConversationStore(
  options: ConversationStoreOptions = {},
): ConversationStore {
  let queue: Promise<unknown> = Promise.resolve();
  let revision = 0;
  let saveBlocked = false;
  let volatileSnapshot: Snapshot | null = null;
  const timeoutMs = options.timeoutMs ?? 3000;
  const databaseName = options.databaseName ?? CONVERSATION_DATABASE;

  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation, operation);
    queue = result.catch(() => undefined);
    return result;
  }

  function browserStorage(): LocalStorage | null {
    try {
      return "localStorage" in options
        ? (options.localStorage ?? null)
        : (globalThis.localStorage ?? null);
    } catch {
      return null;
    }
  }

  function browserDatabase(): IDBFactory | null {
    try {
      return "indexedDB" in options
        ? (options.indexedDB ?? null)
        : (globalThis.indexedDB ?? null);
    } catch {
      return null;
    }
  }

  async function databaseOperation(write?: Snapshot): Promise<unknown> {
    const factory = browserDatabase();
    if (!factory) throw new Error("IndexedDB unavailable");
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      let expired = false;
      const request = factory.open(databaseName, 1);
      const timer = setTimeout(() => {
        expired = true;
        reject(new Error("IndexedDB open timed out"));
      }, timeoutMs);
      request.onupgradeneeded = () => {
        if (expired) {
          request.transaction?.abort();
          return;
        }
        if (!request.result.objectStoreNames.contains(OBJECT_STORE))
          request.result.createObjectStore(OBJECT_STORE);
      };
      request.onsuccess = () => {
        clearTimeout(timer);
        if (expired) request.result.close();
        else resolve(request.result);
      };
      request.onerror = () => {
        clearTimeout(timer);
        reject(request.error ?? new Error("IndexedDB open failed"));
      };
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const transaction = database.transaction(
          OBJECT_STORE,
          write ? "readwrite" : "readonly",
        );
        const timer = setTimeout(() => {
          try {
            transaction.abort();
          } catch {
            // The transaction may have finished before its completion event was delivered.
          }
          reject(new Error("IndexedDB transaction timed out"));
        }, timeoutMs);
        const store = transaction.objectStore(OBJECT_STORE);
        let request: IDBRequest;
        try {
          request = write
            ? store.put(write, RECORD_KEY)
            : store.get(RECORD_KEY);
        } catch (error) {
          clearTimeout(timer);
          transaction.abort();
          reject(error);
          return;
        }
        transaction.oncomplete = () => {
          clearTimeout(timer);
          resolve(request.result);
        };
        transaction.onabort = transaction.onerror = () => {
          clearTimeout(timer);
          reject(
            transaction.error ?? new Error("IndexedDB transaction failed"),
          );
        };
      });
    } finally {
      database.close();
    }
  }

  function newSnapshot(messages: ChatMessage[] | null): Snapshot {
    revision = Math.max(Date.now(), revision + 1);
    return { version: 1, revision, messages };
  }

  function removeFallback(): boolean {
    const storage = browserStorage();
    if (!storage) return false;
    try {
      storage.removeItem(FALLBACK_STORAGE_KEY);
      storage.removeItem(STORAGE_KEY);
      return true;
    } catch {
      return false;
    }
  }

  async function persist(snapshot: Snapshot): Promise<StorageResult> {
    try {
      await databaseOperation(snapshot);
      volatileSnapshot = null;
      return { warning: !removeFallback() };
    } catch {
      // The revision makes a newer text fallback or reset beat an older IndexedDB copy.
      volatileSnapshot = snapshot;
      try {
        const storage = browserStorage();
        if (storage) {
          const messages = snapshot.messages
            ? JSON.parse(serializeHistory(snapshot.messages))
            : null;
          storage.setItem(
            FALLBACK_STORAGE_KEY,
            JSON.stringify({ ...snapshot, messages }),
          );
        }
      } catch {
        // Keep the current conversation in memory when both storage mechanisms fail.
      }
      return { warning: true };
    }
  }

  return {
    load: () =>
      serial(async () => {
        let warning = false;
        let databaseRead = false;
        let databaseSnapshot: Snapshot | null = null;
        try {
          const value = await databaseOperation();
          databaseSnapshot =
            value === undefined ? null : parseSnapshot(value, true);
          databaseRead = value === undefined || databaseSnapshot !== null;
          if (!databaseRead) warning = true;
        } catch {
          warning = true;
        }

        let fallback: Snapshot | null = null;
        let legacy: ChatMessage[] | null = null;
        let localRead = false;
        let localCorrupt = false;
        try {
          const storage = browserStorage();
          if (storage) {
            const raw = storage.getItem(FALLBACK_STORAGE_KEY);
            if (raw !== null) {
              try {
                fallback = parseSnapshot(JSON.parse(raw), false);
              } catch {
                // A broken fallback must not hide a valid IndexedDB conversation.
              }
              if (!fallback) localCorrupt = true;
            }
            const old = storage.getItem(STORAGE_KEY);
            if (old !== null) {
              legacy = parseHistory(old);
              if (!legacy) localCorrupt = true;
            }
            localRead = true;
          } else warning = true;
        } catch {
          warning = true;
        }
        warning ||= localCorrupt;
        let selected = databaseSnapshot;
        for (const candidate of [fallback, volatileSnapshot]) {
          if (
            candidate &&
            (!selected ||
              candidate.revision > selected.revision ||
              (candidate === volatileSnapshot &&
                candidate.revision === selected.revision))
          )
            selected = candidate;
        }
        if (selected) revision = Math.max(revision, selected.revision);
        if (!selected && legacy) selected = newSnapshot(legacy);
        saveBlocked =
          (!databaseRead && !!browserDatabase() && !volatileSnapshot) ||
          (!selected && (!localRead || localCorrupt));

        // Do not migrate, delete, or overwrite anything following an unsuccessful read.
        if (selected && selected !== databaseSnapshot && databaseRead) {
          const result = await persist(selected);
          warning ||= result.warning;
        } else if (selected && selected !== databaseSnapshot) warning = true;
        return {
          messages: selected?.messages ?? null,
          warning,
          canSave: !saveBlocked,
        };
      }),
    save: (messages) => {
      let snapshot: ChatMessage[] | null;
      try {
        snapshot = validateHistory(messages, true);
      } catch {
        snapshot = null;
      }
      return serial(async () => {
        if (saveBlocked || !snapshot) return { warning: true };
        return persist(newSnapshot(snapshot));
      });
    },
    clear: () =>
      serial(async () => {
        saveBlocked = false;
        // A tombstone also prevents undeletable legacy storage from resurrecting a reset.
        return persist(newSnapshot(null));
      }),
  };
}

let defaultStore: ConversationStore | undefined;
function browserStore(): ConversationStore {
  return (defaultStore ??= createConversationStore());
}
export const loadConversation = (): Promise<ConversationLoadResult> =>
  browserStore().load();
export const saveConversation = (
  messages: ChatMessage[],
): Promise<StorageResult> => browserStore().save(messages);
export const clearConversation = (): Promise<StorageResult> =>
  browserStore().clear();
