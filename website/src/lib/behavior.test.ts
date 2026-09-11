import assert from "node:assert/strict";
import { test } from "node:test";
import { SYSTEM_PROMPT, requestedStyle } from "./geto-persona";
import { imageIntent, portraitDirection } from "./geto-media";
import {
  createChatHandlers,
  demoReply,
  validateChatInput,
  type ChatInput,
} from "./server-chat";

const user = (content: string) => ({ role: "user" as const, content });
const assistant = (content = "Угу.") => ({
  role: "assistant" as const,
  content,
});
const request = (body: ChatInput) =>
  new Request("https://geto.example/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const completion = (text: string, image: string | null = null) =>
  Response.json({
    choices: [
      {
        finish_reason: "stop",
        message: { content: JSON.stringify({ text, image }) },
      },
    ],
  });

test("persona instructs informal variable rhythm, durable context and honest recall", () => {
  for (const phrase of [
    "только на «ты»",
    "1–2 коротких предложения",
    "1–5 слов",
    "внутренние шутки",
    "последнюю версию факта",
    "до явной отмены",
    "не обещай помнить абсолютно всё",
    "не утверждай, что удалил",
  ])
    assert.ok(SYSTEM_PROMPT.includes(phrase), phrase);
});

test("demo can be brief without ceremonial or assistant boilerplate", () => {
  for (const content of [
    "Привет",
    "Ладно",
    "Спасибо",
    "Спокойной ночи",
    "Лень вставать",
  ]) {
    const { text } = demoReply({ messages: [user(content)] });
    assert.ok(text.length < 75, text);
    assert.doesNotMatch(text, /\bвы\b|чем могу помочь|я ИИ|деморежим/iu);
  }
});

test("tone boundaries survive subsequent messages and explicit reconsent restores style", () => {
  const input: ChatInput = {
    style: "flirt",
    messages: [user("Без флирта"), assistant(), user("Ты красивый")],
  };
  assert.equal(requestedStyle(input), "natural");
  input.messages.push(assistant(), user("Ладно, давай снова флиртовать"));
  assert.equal(requestedStyle(input), "flirt");
  assert.equal(
    requestedStyle({
      style: "banter",
      messages: [user("Без шуток"), assistant(), user("Угу")],
    }),
    "natural",
  );
  assert.equal(
    requestedStyle({ style: "banter", messages: [user("Мне грустно")] }),
    "natural",
  );
});

test("demo recalls an older named detail, not the last unrelated topic", () => {
  const messages = [
    user("Меня зовут Мира"),
    assistant(),
    user("Мой кот Барсик любит коробки"),
    assistant(),
    user("Сегодня дождь"),
    assistant(),
  ];
  assert.match(
    demoReply({ messages: [...messages, user("Как меня зовут?")] }).text,
    /Мира/,
  );
  assert.match(
    demoReply({ messages: [...messages, user("Помнишь моего кота?")] }).text,
    /Барсик/,
  );
  assert.match(
    demoReply({
      messages: [
        ...messages,
        user("Зови меня Луна"),
        assistant(),
        user("Как меня зовут?"),
      ],
    }).text,
    /Луна/,
  );
  assert.match(
    demoReply({ messages: [user("Как меня зовут?")] }).text,
    /не нашёл/,
  );
});

test("live sends more than the old 150-message window verbatim, including original details", async () => {
  const messages = [
    user("Меня зовут Мира. Не называй меня солнышком. Наш кот Барсик."),
    assistant(),
  ];
  for (let i = 0; i < 160; i++) messages.push(user(`Деталь ${i}`), assistant());
  messages.push(user("Что ты помнишь про моего кота и обращение ко мне?"));
  let sent = false;
  const api = createChatHandlers({
    env: { OPENAI_API_KEY: "test-only" },
    fetch: async (_url, init) => {
      const payload = JSON.parse(String(init?.body));
      assert.deepEqual(payload.messages.slice(1), messages);
      assert.ok(payload.messages[1].content.includes("Барсик"));
      sent = true;
      return completion("Барсик. И никаких «солнышек», помню.");
    },
  });
  const response = await api.POST(request({ messages }));
  assert.equal(response.status, 200);
  assert.equal(sent, true);
});

test("attachment descriptions reach the model without binary image payloads", async () => {
  const input: ChatInput = {
    messages: [
      user("Скинь фоточку"),
      {
        ...assistant("Держи."),
        imageDescription: "Гето в чёрном костюме, в профиль",
      },
      user("Что на прошлом фото?"),
    ],
  };
  assert.deepEqual(validateChatInput(input), input);
  const api = createChatHandlers({
    env: { OPENAI_API_KEY: "test-only" },
    fetch: async (_url, init) => {
      const payload = JSON.parse(String(init?.body));
      assert.match(
        payload.messages[2].content,
        /иллюстрация: Гето в чёрном костюме, в профиль/,
      );
      assert.equal(payload.messages[2].imageDescription, undefined);
      return completion("Я в костюме, в профиль.");
    },
  });
  assert.equal((await api.POST(request(input))).status, 200);
  for (const imageDescription of ["", "x".repeat(801), 123])
    assert.throws(() =>
      validateChatInput({
        messages: [
          user("hi"),
          { ...assistant(), imageDescription },
          user("hi"),
        ],
      }),
    );
  assert.throws(() =>
    validateChatInput({
      messages: [
        { ...user("hi"), imageDescription: "not an assistant attachment" },
      ],
    }),
  );
});

test("semantic image decisions support requests outside a keyword list and remain rate limited", async () => {
  let generations = 0;
  const api = createChatHandlers({
    env: { OPENAI_API_KEY: "test-only", ENABLE_IMAGE_GENERATION: "true" },
    fetch: async (url) => {
      if (String(url).endsWith("images/generations")) {
        generations++;
        return new Response("failed", { status: 500 });
      }
      return completion("Держи.", "portrait");
    },
  });
  for (let i = 0; i < 3; i++)
    assert.equal(
      (
        await api.POST(
          request({ messages: [user("Хочу взглянуть на тебя, устроишь?")] }),
        )
      ).status,
      502,
    );
  assert.equal(
    (
      await api.POST(
        request({ messages: [user("Хочу взглянуть на тебя, устроишь?")] }),
      )
    ).status,
    429,
  );
  assert.equal(generations, 3);
});

test("explicit image refusal vetoes even a model-proposed attachment", async () => {
  for (const enabled of ["true", "false"]) {
    let calls = 0;
    const api = createChatHandlers({
      env: { OPENAI_API_KEY: "test-only", ENABLE_IMAGE_GENERATION: enabled },
      fetch: async () => {
        calls++;
        return completion("Ладно.", "portrait");
      },
    });
    const response = await api.POST(
      request({ requestImage: true, messages: [user("Не скидывай фото")] }),
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).image, undefined);
    assert.equal(calls, 1);
  }
});

test("semantic photo followups retain sent outfit descriptions but not after a new topic", () => {
  const input: ChatInput = {
    messages: [
      user("Дашь взглянуть на тебя?"),
      {
        ...assistant("Держи."),
        imageDescription: "Гето в черном костюме, в профиль",
      },
      user("Ещё одну"),
    ],
  };
  assert.equal(imageIntent(input), true);
  assert.match(portraitDirection(input), /tailored black suit/);
  assert.match(portraitDirection(input), /side profile/);
  input.messages.push(
    assistant(),
    user("Расскажи о Сатору"),
    assistant(),
    user("Ещё"),
  );
  assert.equal(imageIntent(input), false);
});

test("model image refusal does not spend the separate generation quota", async () => {
  let refused = true;
  let generations = 0;
  const api = createChatHandlers({
    env: { OPENAI_API_KEY: "test-only", ENABLE_IMAGE_GENERATION: "true" },
    fetch: async (url) => {
      if (String(url).endsWith("images/generations")) {
        generations++;
        return new Response("failed", { status: 500 });
      }
      return completion(
        refused ? "Не сейчас." : "Держи.",
        refused ? null : "portrait",
      );
    },
  });
  for (let i = 0; i < 4; i++)
    assert.equal(
      (await api.POST(request({ messages: [user("Скинь фотку")] }))).status,
      200,
    );
  refused = false;
  assert.equal(
    (await api.POST(request({ messages: [user("Скинь фотку")] }))).status,
    502,
  );
  assert.equal(generations, 1);
});
