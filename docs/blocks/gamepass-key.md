# Геймпасс и ключ

## Зачем блок

Робуксы приходят покупателю через геймпасс на его аккаунте. Пасс присылает сам покупатель
(ссылка или ID) или мы создаём его по ключу Open Cloud, который покупатель выпускает в Roblox.
Блок решает: принять ли пасс, какие права нужны ключу, что делать с ключом дальше.

## Где код

| Что | Файл |
|---|---|
| Права ключа — единственный источник строк | `bots/shared/key-scopes.ts` (`KEY_SCOPES`, `GAMEPASS_WRITE`, `UNIVERSE_WRITE`) |
| Права по ответу Roblox (introspect) | `bots/shared/key-introspect.ts` (`keyScopeList` — строки для базы) |
| Создание игры и пасса | `bots/shared/roblox.ts` (`createGamePassForUserDirect`, `createUniverseByKeyDirect`) |
| Набор пассов по ключу, след | `bots/shared/gamepass-autocreate.ts`; сайт — `src/lib/gamepass-key-create.ts` через мост |
| Хранение ключа, состояние | `bots/shared/roblox-api-key-store.ts` (`keyStateOf`, `keyResultData`) |
| Отложенный ключ | `bots/shared/parked-key.ts` |
| Исходы ключа (`/key_stats`) | `bots/shared/key-outcomes.ts` |
| Правило приёма пасса | `bots/shared/gamepass-acceptance.ts` |
| Чтения Roblox (ник, профиль, карточка пасса) | `bots/shared/roblox-reads.ts` |

## С чем связан

Группы **A** (тексты в пяти каналах) и **C** (запросы к Roblox) в [CODEMAP](../CODEMAP.md).
Текст про права — только через константы `key-scopes.ts` (тест `key-scopes-source`).

## Правила и инварианты

- Ключу нужны ровно две строки прав: `game-passes → game-pass:write` и `universe → universe:write`
  ([решение](../decisions/2026-12-12-key-two-scopes.md)). Одинаково в инструкции, ЛК, ботах, чате WB
  и базе ИИ.
- Пасс принимаем, если он в продаже и цена совпадает; закрытая игра не мешает
  ([решение](../decisions/2026-09-13-pass-acceptance.md), [скрытый плейс](../decisions/2026-12-11-hidden-place-ok.md)).
- **Состояние ключа** — поле `RobloxApiKey.state`, выводится из исхода (`lastResult` остаётся для
  совместимости): `ok` → `active`, `parked:*` → `parked`, `stale:*` → `dead`, `replaced` → `replaced`,
  `parked_expired` → `gave_up`, остальное → `failed`. Мёртвый ключ загрузчик не предлагает.
- **Права ключа** — `RobloxApiKey.scopes` (`game-pass:write`, `universe:write`, …) и
  `introspectedAt`: мост отдаёт права при любом исходе создания, след записывает их вместе с ключом.
  Сам ключ в событиях, логах и уведах не пишем никогда.
- **Игра, созданная ключом**, — строка `RobloxCreatedUniverse` (`robloxUserId`, `universeId`,
  `rootPlaceId`). Перед созданием новой игры ищем свою за последние 24 ч: сначала в памяти процесса,
  потом в базе. Перезапуск бота между «создали игру» и «создали пасс» больше не даёт вторую игру.
  Хранилище подключают процессы, которые создают пассы: TG-бот (он же мост для сайта) и ВК-бот.
- **Исходы ключа** — строка `RobloxKeyOutcome` на каждую попытку (`via`, `result`, ник, код). Запись —
  простой insert, без «прочитал → записал»: параллельные попытки больше не теряют счёт. `/key_stats`
  складывает старый JSON в `WbSyncCursor` (заморожен 12.12) и новые строки.

## Что видит клиент и что видит админ

Клиент: шаги выпуска ключа (инструкция `KeyCreate`, ЛК, квест в ботах), при отказе — одна понятная
причина и шаги «добавить строку тому же ключу» (`no-place.ts`, `gamepass-create-messages.ts`).
Админ: след в заметке заказа и аудит на каждый созданный пасс, `/key_stats` за 7 дней, состояние и
права ключа в базе.

## Известные дыры

- Шесть строк прав остались литералами в JSX инструкции (`KeyCreate.tsx`) и три — в текстах чата WB
  с пробелами («universe → write»); тест держит их число.
- Снимок клиента (ник, аккаунт, игра, пасс, ключ, связь) — `buyer-snapshot.ts`, ждёт ответа
  владельца по странице 3 мокапа ([roadmap](../roadmap.md)).
