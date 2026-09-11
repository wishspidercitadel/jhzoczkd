import { test } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { CHAT_LIMITS, type ChatMessage } from "./chat";
import { MAX_IMAGE_BYTES, serializeHistory, STORAGE_KEY } from "./history";
import {
  CONVERSATION_DATABASE,
  createConversationStore,
  FALLBACK_STORAGE_KEY,
} from "./conversation-store";

const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=";
const hello: ChatMessage = {
  id: "hello",
  role: "assistant",
  content: "Привет",
  timestamp: 1000,
};
const conversation: ChatMessage[] = [
  hello,
  { id: "question", role: "user", content: "Нарисуй храм", timestamp: 2000 },
  {
    id: "reply",
    role: "assistant",
    content: "Твой храм",
    timestamp: 3000,
    image: { src: png, alt: "Храм" },
  },
];

class MemoryStorage {
  values = new Map<string, string>();
  writes = 0;
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.writes++;
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

function environment() {
  return { indexedDB: new IDBFactory(), localStorage: new MemoryStorage() };
}

async function rawRecord(
  factory: IDBFactory,
  value?: unknown,
): Promise<unknown> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(CONVERSATION_DATABASE, 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("conversations");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(
        "conversations",
        value === undefined ? "readonly" : "readwrite",
      );
      const store = tx.objectStore("conversations");
      const request =
        value === undefined
          ? store.get("current")
          : store.put(value, "current");
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

test("refresh restores the complete conversation including generated PNG without localStorage snapshots", async () => {
  const dependencies = environment();
  assert.deepEqual(
    await createConversationStore(dependencies).save(conversation),
    { warning: false },
  );
  assert.deepEqual(await createConversationStore(dependencies).load(), {
    messages: conversation,
    warning: false,
    canSave: true,
  });
  assert.equal(dependencies.localStorage.writes, 0);
});

test("legacy history migrates only after IndexedDB commits and survives refresh", async () => {
  const dependencies = environment();
  const legacy = conversation.map(({ id, role, content, timestamp }) => ({
    id,
    role,
    content,
    timestamp,
  }));
  dependencies.localStorage.setItem(STORAGE_KEY, serializeHistory(legacy));
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    legacy,
  );
  assert.equal(dependencies.localStorage.getItem(STORAGE_KEY), null);
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    legacy,
  );
});

test("history beyond 151 messages keeps every message and every character", async () => {
  const dependencies = environment();
  const messages: ChatMessage[] = Array.from(
    { length: CHAT_LIMITS.messages + 1 },
    (_, index) => ({
      id: String(index),
      role: index % 2 === 0 ? "assistant" : "user",
      content:
        index === 200
          ? "я".repeat(CHAT_LIMITS.messageCharacters)
          : `Сообщение ${index}`,
      timestamp: index,
    }),
  );
  assert.equal(
    (await createConversationStore(dependencies).save(messages)).warning,
    false,
  );
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    messages,
  );
});

test("saved and restored media are sanitized, with an 8 MiB decoded PNG limit", async () => {
  const dependencies = environment();
  const oversized = Buffer.alloc(MAX_IMAGE_BYTES + 1);
  oversized.set(Buffer.from("89504e470d0a1a0a", "hex"));
  const invalidImages = [
    { src: "https://external.invalid/a.png", alt: "remote" },
    { src: "javascript:alert(1)", alt: "bad" },
    { src: "/images/unknown.png", alt: "unknown" },
    { src: "data:image/svg+xml;base64,PHN2Zz4=", alt: "svg" },
    { src: "data:image/png;base64,not-a-png", alt: "broken" },
    { src: "data:image/png;base64,YWJjZA==", alt: "not PNG bytes" },
    { src: png, alt: 42 },
    { src: png, alt: "x".repeat(1001) },
    {
      src: `data:image/png;base64,${oversized.toString("base64")}`,
      alt: "oversized",
    },
  ];
  for (const image of invalidImages) {
    await createConversationStore(dependencies).save([
      { ...hello, image } as ChatMessage,
    ]);
    assert.deepEqual(
      (await createConversationStore(dependencies).load()).messages,
      [hello],
    );
    await rawRecord(dependencies.indexedDB, {
      version: 1,
      revision: Date.now(),
      messages: [{ ...hello, image }],
    });
    assert.deepEqual(
      (await createConversationStore(dependencies).load()).messages,
      [hello],
    );
  }
  const image = { src: "/images/shrine.svg", alt: "Храм", tracking: "remove" };
  await createConversationStore(dependencies).save([{ ...hello, image }]);
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    [{ ...hello, image: { src: image.src, alt: image.alt } }],
  );
});

test("corrupt records warn without overwriting existing data", async () => {
  const dependencies = environment();
  for (const messages of [
    [hello, hello],
    [{ ...hello, timestamp: Infinity }],
    [{ ...hello, content: "" }],
    [{ ...hello, role: "user" }],
  ]) {
    const record = { version: 1, revision: 1, messages };
    await rawRecord(dependencies.indexedDB, record);
    const store = createConversationStore(dependencies);
    assert.deepEqual(await store.load(), {
      messages: null,
      warning: true,
      canSave: false,
    });
    assert.equal((await store.save([hello])).warning, true);
    assert.deepEqual(await rawRecord(dependencies.indexedDB), record);
  }
});

test("unavailable IndexedDB uses text fallback, never generated image localStorage snapshots", async () => {
  const localStorage = new MemoryStorage();
  const dependencies = { indexedDB: null, localStorage };
  assert.equal(
    (await createConversationStore(dependencies).save(conversation)).warning,
    true,
  );
  const restored = await createConversationStore(dependencies).load();
  assert.deepEqual(
    restored.messages,
    conversation.map(({ id, role, content, timestamp }) => ({
      id,
      role,
      content,
      timestamp,
    })),
  );
  assert.equal(restored.warning, true);
  assert.ok(
    !localStorage.getItem(FALLBACK_STORAGE_KEY)!.includes("data:image"),
  );
  const recovered = environment();
  recovered.localStorage = localStorage;
  assert.deepEqual(
    (await createConversationStore(recovered).load()).messages,
    restored.messages,
  );
  assert.equal(localStorage.getItem(FALLBACK_STORAGE_KEY), null);
});

test("quota failure falls back to newer text rather than restoring an older IndexedDB snapshot", async (t) => {
  const dependencies = environment();
  await createConversationStore(dependencies).save([hello]);
  const store = createConversationStore(dependencies);
  await store.load();
  const put = t.mock.method(IDBObjectStore.prototype, "put", () => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  assert.equal((await store.save(conversation)).warning, true);
  put.mock.restore();
  const restored = await createConversationStore(dependencies).load();
  assert.deepEqual(
    restored.messages,
    conversation.map(({ id, role, content, timestamp }) => ({
      id,
      role,
      content,
      timestamp,
    })),
  );
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    restored.messages,
  );
});

test("transient read failures neither migrate legacy data nor overwrite IndexedDB", async (t) => {
  const dependencies = environment();
  await createConversationStore(dependencies).save(conversation);
  const get = t.mock.method(IDBObjectStore.prototype, "get", () => {
    throw new DOMException("Temporarily unavailable", "UnknownError");
  });
  const store = createConversationStore(dependencies);
  assert.deepEqual(await store.load(), {
    messages: null,
    warning: true,
    canSave: false,
  });
  assert.equal((await store.save([hello])).warning, true);
  dependencies.localStorage.setItem(STORAGE_KEY, serializeHistory([hello]));
  const legacyStore = createConversationStore(dependencies);
  const legacyLoad = await legacyStore.load();
  assert.equal(legacyLoad.warning, true);
  assert.equal(legacyLoad.canSave, false);
  get.mock.restore();
  assert.equal((await legacyStore.save([hello])).warning, true);
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    conversation,
  );
  assert.equal(
    dependencies.localStorage.getItem(STORAGE_KEY),
    serializeHistory([hello]),
  );
  get.mock.restore();
  assert.deepEqual((await store.load()).messages, conversation);
});

test("both storage mechanisms failing is safe and preserves the current in-memory snapshot", async () => {
  const brokenStorage = {
    getItem() {
      throw new Error("Denied");
    },
    setItem() {
      throw new Error("Denied");
    },
    removeItem() {
      throw new Error("Denied");
    },
  };
  const store = createConversationStore({
    indexedDB: null,
    localStorage: brokenStorage,
  });
  assert.equal((await store.save(conversation)).warning, true);
  assert.deepEqual((await store.load()).messages, conversation);
  assert.equal((await store.clear()).warning, true);
  assert.deepEqual((await store.load()).messages, null);
  const empty = createConversationStore({
    indexedDB: null,
    localStorage: null,
  });
  assert.deepEqual(await empty.load(), {
    messages: null,
    warning: true,
    canSave: false,
  });
  assert.equal((await empty.clear()).warning, true);
});

test("clear is serialized after pending writes, so reset cannot resurrect old messages", async () => {
  const dependencies = environment();
  const store = createConversationStore(dependencies);
  const save = store.save(conversation);
  const clear = store.clear();
  await Promise.all([save, clear]);
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    null,
  );
  await Promise.all([
    store.save(conversation),
    store.clear(),
    store.save([hello]),
  ]);
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    [hello],
  );
});

test("a failed database reset persists a tombstone that beats its older conversation", async (t) => {
  const dependencies = environment();
  const store = createConversationStore(dependencies);
  await store.save(conversation);
  const put = t.mock.method(IDBObjectStore.prototype, "put", () => {
    throw new Error("Full");
  });
  assert.equal((await store.clear()).warning, true);
  put.mock.restore();
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    null,
  );
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    null,
  );
});

test("reset remains reset even if legacy storage cannot be removed", async () => {
  const dependencies = environment();
  dependencies.localStorage.setItem(
    STORAGE_KEY,
    serializeHistory(conversation),
  );
  dependencies.localStorage.removeItem = () => {
    throw new Error("Denied");
  };
  assert.equal(
    (await createConversationStore(dependencies).clear()).warning,
    true,
  );
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    null,
  );
});

test("malformed fallback warns while a valid database remains readable", async () => {
  const dependencies = environment();
  await createConversationStore(dependencies).save(conversation);
  dependencies.localStorage.setItem(FALLBACK_STORAGE_KEY, "{");
  const result = await createConversationStore(dependencies).load();
  assert.deepEqual(result.messages, conversation);
  assert.equal(result.warning, true);
});

test("unreadable localStorage does not prevent durable IndexedDB saves", async () => {
  const dependencies = { indexedDB: new IDBFactory(), localStorage: null };
  assert.equal(
    (await createConversationStore(dependencies).save(conversation)).warning,
    true,
  );
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    conversation,
  );
});

test("an incomplete save leaves the last completed conversation intact", async () => {
  const dependencies = environment();
  const store = createConversationStore(dependencies);
  await store.save(conversation);
  assert.equal((await store.save(conversation.slice(0, 2))).warning, true);
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    conversation,
  );
});

test("migration keeps legacy data when a database write aborts before commit", async (t) => {
  const dependencies = environment();
  const raw = serializeHistory(conversation);
  dependencies.localStorage.setItem(STORAGE_KEY, raw);
  const original = IDBObjectStore.prototype.put;
  t.mock.method(
    IDBObjectStore.prototype,
    "put",
    function (this: IDBObjectStore, ...args: Parameters<typeof original>) {
      const request = original.apply(this, args);
      request.onsuccess = () => this.transaction.abort();
      return request;
    },
  );
  assert.equal(
    (await createConversationStore(dependencies).load()).warning,
    true,
  );
  assert.equal(dependencies.localStorage.getItem(STORAGE_KEY), raw);
  assert.equal(await rawRecord(dependencies.indexedDB), undefined);
});

test("blocked database opening times out to a safe text fallback", async (t) => {
  const dependencies = environment();
  t.mock.method(dependencies.indexedDB, "open", () => ({}) as IDBOpenDBRequest);
  const store = createConversationStore({ ...dependencies, timeoutMs: 5 });
  assert.equal((await store.save(conversation)).warning, true);
  assert.ok(dependencies.localStorage.getItem(FALLBACK_STORAGE_KEY));
  assert.equal((await store.clear()).warning, true);
  assert.deepEqual((await store.load()).messages, null);
});

test("queued writes capture their input before later caller mutations", async () => {
  const dependencies = environment();
  const input = [{ ...hello }];
  const pending = createConversationStore(dependencies).save(input);
  input[0].content = "Changed after save";
  await pending;
  assert.deepEqual(
    (await createConversationStore(dependencies).load()).messages,
    [hello],
  );
});
