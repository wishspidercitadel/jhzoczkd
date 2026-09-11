import type { CHAT_MEDIA } from "./chat";
import type { ChatInput } from "./server-chat";

function words(pattern: string): RegExp {
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`,
    "iu",
  );
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
}

const photoWords = words(
  "фото(?:чк[а-я]*|графи[а-я]*)?|фотк[а-я]*|фоток|фоточку|фоточек|фотосет[а-я]*|пикч[а-я]*|картин(?:к[а-я]*|очк[а-я]*)|изображени[а-я]*|портрет[а-я]*|селфи|сним(?:ок|к[а-я]*)|images?|pictures?|photos?|pics?|portraits?|selfies?",
);
const visualSubjects = words(
  "себя|кубик[а-я]*|пресс[а-я]*|торс[а-я]*|храм[а-я]*|святилищ[а-я]*|убежищ[а-я]*|дух(?:а|ов|и)?|abs|yourself|temple|shrine|spirit",
);
const imageVerb = words(
  "покажи|покажешь|нарисуй|нарисуешь|создай|сгенерируй|пришли|пришлешь|отправь|отправишь|скинь|скинешь|скидывай|сбрось|кинь|закинь|давай|дай|хочу|хотелось бы|можно|го|draw|generate|show|send",
);
const hot = words("жарк[а-я]*|горяч[а-я]*|погорячее|посексуальнее|hot|hotter");
const muscular = words(
  "накач[а-я]*|подкач[а-я]*|мускул[а-я]*|атлет[а-я]*|muscular|athletic",
);
const outfitWords = words(
  "костюм[а-я]*|пиджак[а-я]*|кимоно|одеяни[а-я]*|футболк[а-я]*|рубашк[а-я]*|торс[а-я]*|кубик[а-я]*|пресс[а-я]*|shirtless|suit|abs",
);
const styleWords = words(
  "профил[а-я]*|сбоку|анфас|улыб[а-я]*|серьезн[а-я]*|ближе|подальше|крупн[а-я]*|полн[а-я]*|рост|зал[а-я]*|трениров[а-я]*|ноч[а-я]*|дожд[а-я]*|нов(?:ый|ое|ую)|друг(?:ой|ое|ую)|profile|smile",
);
const conversation = words(
  "расскажи|рассказывай|рассказать|объясни|обсудим|поговорим|посоветуй|совет|почему|зачем|как|помнишь|видел[аи]?|нравится|нравятся|думаешь|значит|означает|описать|опиши|науч[а-я]*|обуч[а-я]*|tell|explain|discuss",
);

export function imageDeclined(text: string): boolean {
  const value = normalize(text);
  const negativeSend = words(
    "не\\s+(?:(?:надо|нужно|стоит|хочу|хочется)\\s+)?(?:(?:мне|больше|ничего)\\s+){0,2}(?:показыва(?:й|ть)|покажи|рисуй|рисовать|создава(?:й|ть)|генерир[а-я]*|присыла(?:й|ть)|отправля(?:й|ть)|скидыва(?:й|ть)|скинь|кида(?:й|ть)|давай|делай)",
  );
  if (negativeSend.test(value)) return true;
  if (words("(?:don['’]?t|do not)\\s+(?:send|show|generate)").test(value))
    return true;
  if (
    /^(?:(?:нет|стоп)[,\s]+)?(?:не надо|не нужно|хватит|отмена|стоп|stop|no more)(?:[,\s]+(?:пожалуйста|плиз))?[.!\s]*$/iu.test(
      value,
    )
  )
    return true;
  const withoutPhoto = new RegExp(
    `(?:без|никаких|никакого)\\s+(?:\\S+\\s+){0,2}${photoWords.source}`,
    "iu",
  );
  return value
    .split(/[.!?;,]+/u)
    .some(
      (clause) =>
        photoWords.test(clause) &&
        (words(
          "не\\s+(?:надо|нуж(?:ен|на|но|ны)|хочу|хочется|будем)|no|without",
        ).test(clause) ||
          withoutPhoto.test(clause)),
    );
}

function hasStyle(text: string): boolean {
  return (
    hot.test(text) ||
    muscular.test(text) ||
    outfitWords.test(text) ||
    styleWords.test(text)
  );
}

function isFollowup(text: string): boolean {
  if (
    conversation.test(text) ||
    /^(?:(?:а|ну)\s+)?(?:теперь|еще|лучше|давай)\s+(?:о|об|про)\s/iu.test(text)
  )
    return false;
  const short = text
    .replace(/[.!?,;:]+/g, " ")
    .replace(words("пожалуйста|плиз|пж|please"), "")
    .trim();
  if (
    /^(?:а\s+)?(?:(?:давай|можно|скинь|пришли)\s+)?(?:еще(?:\s+(?:одн[а-я]*|такую))?|друг(?:ое|ую|ой)|повтори|another|one more)(?:\s+такую)?$/iu.test(
      short,
    )
  )
    return true;
  if (
    /^(?:жаркую|горячую|погорячее|накач[ае]нн?ого|мускулистого)(?:\s+(?:в|с|без)\s+.+)?$/iu.test(
      short,
    )
  )
    return true;
  return (
    (/^(?:(?:а|ну)\s+)?(?:теперь|еще|давай|лучше|можно|хочу|друг(?:ое|ую|ой))\s/iu.test(
      short,
    ) &&
      (hasStyle(short) || photoWords.test(short))) ||
    /^(?:в\s+(?:костюме|пиджаке|профиль)|сбоку|анфас|с\s+улыбкой|без\s+(?:футболки|рубашки))$/iu.test(
      short,
    )
  );
}

function directImageRequest(text: string): boolean {
  if (imageDeclined(text) || conversation.test(text)) return false;
  if (
    words(
      "накач(?:ать|аться)|качать|качаться|делать|купить|надеть|пойти|носить|стать",
    ).test(text) &&
    !photoWords.test(text)
  )
    return false;
  const portraitSubject =
    hot.test(text) ||
    muscular.test(text) ||
    outfitWords.test(text) ||
    words("профил[а-я]*|сбоку|анфас|улыбк[а-я]*").test(text);
  if (
    imageVerb.test(text) &&
    (photoWords.test(text) ||
      visualSubjects.test(text) ||
      portraitSubject ||
      /свой мир/iu.test(text))
  )
    return true;
  const short = text
    .replace(/[.!?,;:]+/g, " ")
    .replace(words("пожалуйста|плиз|пж|please"), "")
    .trim();
  if (
    /^(?:еще\s+)?(?:(?:жарк[а-я]*|горяч[а-я]*|нов[а-я]*|друг[а-я]*|красив[а-я]*)\s+)?(?:фото(?:чку|чка|чек)?|фотку|фотки|фоточку|фоточек|пикчу|селфи|портрет|картинку|снимок|photo|selfie|picture|portrait)(?:\s+(?:в|с|без|после)\s+.+)?$/iu.test(
      short,
    )
  )
    return true;
  return /^(?:(?:а\s+)?(?:теперь|еще)\s+)?(?:жаркую|горячую|погорячее|накач[ае]нн?ого|мускулистого)(?:\s+(?:в|с|без)\s+.+)?$/iu.test(
    short,
  );
}

function requestContext(input: ChatInput): {
  requests: string[];
  count: number;
} {
  let requests: string[] = [];
  let count = 0;
  for (const [index, message] of input.messages.entries()) {
    if (message.role === "assistant") {
      if (message.imageDescription && requests.length === 0) {
        requests = [normalize(message.imageDescription)];
        count += 1;
      }
      continue;
    }
    const text = normalize(message.content);
    if (imageDeclined(text)) {
      requests = [];
      continue;
    }
    const followup = requests.length > 0 && isFollowup(text);
    const forced =
      index === input.messages.length - 1 && input.requestImage === true;
    if (followup || directImageRequest(text) || forced) {
      // Only consecutive user requests carry visual context; assistant prose cannot revive it.
      requests =
        followup || (forced && requests.length > 0)
          ? [...requests, text]
          : [text];
      count += 1;
    } else {
      requests = [];
    }
  }
  return { requests, count };
}

export function imageRequestText(input: ChatInput): string {
  return (
    requestContext(input).requests.join("\n") ||
    input.messages.at(-1)?.content ||
    ""
  );
}

export function imageIntent(input: ChatInput): boolean {
  return (
    input.messages.at(-1)?.role === "user" &&
    requestContext(input).requests.length > 0
  );
}

export function chooseMedia(input: ChatInput): keyof typeof CHAT_MEDIA {
  let theme: keyof typeof CHAT_MEDIA = "portrait";
  for (const request of requestContext(input).requests) {
    if (
      words("храм[а-я]*|святилищ[а-я]*|убежищ[а-я]*|temple|shrine").test(
        request,
      ) ||
      /свой мир/iu.test(request)
    )
      theme = "shrine";
    else if (
      words("дух(?:а|ов|и)?|прокляти[а-я]*|энерги[а-я]*|spirit|curse").test(
        request,
      )
    )
      theme = "spirit";
    else if (
      words("себя|портрет[а-я]*|yourself|portrait").test(request) ||
      hot.test(request) ||
      muscular.test(request) ||
      outfitWords.test(request)
    )
      theme = "portrait";
  }
  return theme;
}

export function customPortraitRequested(input: ChatInput): boolean {
  return (
    imageIntent(input) &&
    chooseMedia(input) === "portrait" &&
    (hasStyle(imageRequestText(input)) ||
      isFollowup(normalize(input.messages.at(-1)?.content || "")))
  );
}

type Outfit = "shirtless" | "training" | "suit" | "robes" | "kimono";
type Angle = "profile" | "front" | "close" | "full";

function latestMatch<T extends string>(
  text: string,
  options: [T, RegExp][],
): T | undefined {
  let latest: T | undefined;
  let position = -1;
  for (const [value, pattern] of options) {
    for (const match of text.matchAll(new RegExp(pattern.source, "giu"))) {
      if (match.index >= position) {
        position = match.index;
        latest = value;
      }
    }
  }
  return latest;
}

function portraitStyle(input: ChatInput) {
  const context = requestContext(input);
  const requests = context.requests.length
    ? context.requests
    : [normalize(input.messages.at(-1)?.content || "")];
  let outfit: Outfit | undefined;
  let angle: Angle | undefined;
  let smile = false;
  for (const request of requests) {
    const text = request
      .replace(/(?<!\p{L})не\s+без\s+(?:футболки|рубашки)/giu, "в футболке")
      .replace(/(?<!\p{L})(?:без улыбки|не улыбайся)/giu, "серьезный")
      .replace(
        /(?<!\p{L})не\s+(?:в\s+|без\s+|с\s+)?(?:костюм[а-я]*|пиджак[а-я]*|футболк[а-я]*|рубашк[а-я]*|профил[а-я]*|улыб[а-я]*|жарк[а-я]*|горяч[а-я]*)/giu,
        "",
      );
    const explicitOutfit = latestMatch<Outfit>(text, [
      [
        "shirtless",
        words(
          "кубик[а-я]*|пресс[а-я]*|торс[а-я]*|без (?:футболк[а-я]*|рубашк[а-я]*|верха)|abs|shirtless",
        ),
      ],
      [
        "training",
        words(
          "(?:в|надень|одень) (?:черн[а-я]* |спортивн[а-я]* )?(?:футболк[а-я]*|рубашк[а-я]*)|training shirt",
        ),
      ],
      ["suit", words("костюм[а-я]*|пиджак[а-я]*|suit")],
      ["robes", words("одеяни[а-я]*|robes")],
      ["kimono", words("кимоно|kimono")],
    ]);
    if (explicitOutfit) outfit = explicitOutfit;
    else if (hot.test(text)) outfit = "shirtless";
    else if (
      !outfit &&
      (muscular.test(text) || words("трениров[а-я]*|зал[а-я]*").test(text))
    )
      outfit = "training";
    angle =
      latestMatch<Angle>(text, [
        ["profile", words("профил[а-я]*|сбоку|profile")],
        ["front", words("анфас|спереди|front")],
        ["close", words("ближе|крупн[а-я]*|close up")],
        ["full", words("подальше|в полный рост|full body")],
      ]) || angle;
    const mood = latestMatch(text, [
      ["smile", words("улыб[а-я]*|сме[хй][а-я]*|smil[ae]?")],
      ["serious", words("серьезн[а-я]*|без улыбки|serious")],
    ]);
    if (mood) smile = mood === "smile";
  }
  const variation = Math.max(context.count, 1) - 1;
  return {
    outfit: outfit || (variation % 2 ? "kimono" : "robes"),
    angle,
    smile,
    variation,
  };
}

export function portraitDirection(input: ChatInput): string {
  const { outfit, angle, smile, variation } = portraitStyle(input);
  const outfits: Record<Outfit, string> = {
    shirtless:
      "Shirtless adult athlete after training, defined abdominal muscles, black training trousers securely covering hips and groin, a towel over one shoulder. Nonsexual sports editorial, relaxed standing pose",
    training:
      "Wearing a fitted fully covering black training shirt and black training trousers",
    suit: "Wearing an impeccably tailored black suit with a fully buttoned shirt",
    robes: "Wearing traditional flowing black robes",
    kimono: "Wearing a dark silk kimono, securely closed",
  };
  const angles: Record<Angle, string> = {
    profile: "elegant side profile",
    front: "front-facing waist-up composition",
    close: "head-and-shoulders composition",
    full: "full-length standing composition, entire outfit visible",
  };
  const compositions = [
    "three-quarter waist-up composition",
    "eye-level three-quarter waist-up composition",
    "standing eye-level composition",
    "slightly low-angle waist-up composition",
  ];
  const settings = [
    "soft window light in a quiet training studio",
    "warm evening light on a covered wooden veranda",
    "cool moonlight in a peaceful courtyard",
    "diffused daylight in a minimalist studio",
    "rainy city lights beyond a sheltered balcony",
  ];
  return `Fictional anime illustration of attractive adult Suguru Geto, age 27, athletic muscular build, broad shoulders. ${outfits[outfit]}. ${angle ? angles[angle] : compositions[variation % compositions.length]}, ${smile ? "a subtle knowing smile" : "a calm, quietly commanding expression"}. ${settings[variation % settings.length]}. Geto himself, not Kenjaku: no forehead stitches. Nonsexual adult character art. No genital nudity, no sexual pose, no erotic framing. Artistic character portrait, not a real photograph.`;
}

export function portraitAlt(input: ChatInput): string {
  const { outfit, angle, smile } = portraitStyle(input);
  const outfits: Record<Outfit, string> = {
    shirtless: "с открытым торсом и в черных тренировочных брюках",
    training: "в облегающей спортивной футболке и черных брюках",
    suit: "в черном костюме",
    robes: "в традиционном черном одеянии",
    kimono: "в темном кимоно",
  };
  const angles: Record<Angle, string> = {
    profile: ", в профиль",
    front: ", анфас",
    close: ", крупный план",
    full: ", в полный рост",
  };
  return `Аниме-иллюстрация взрослого Сугуру Гето: атлетичный мужчина ${outfits[outfit]}${angle ? angles[angle] : ""}${smile ? ", с легкой улыбкой" : ""}.`;
}
