import { Api } from "telegram";
import { GOOD_REACTIONS, reactionsNeedCleanup, tidyChannelReactions } from "../channel-reactions";

const some = (...emojis: string[]) => new Api.ChatReactionsSome({ reactions: emojis.map((emoticon) => new Api.ReactionEmoji({ emoticon })) });

function client(availableReactions?: Api.TypeChatReactions) {
  const sent: Api.messages.SetChatAvailableReactions[] = [];
  const fullChat = Object.assign(Object.create(Api.ChannelFull.prototype), { availableReactions });
  const tg = {
    getInputEntity: async () => new Api.InputPeerEmpty(),
    invoke: async (r: unknown) => {
      if (r instanceof Api.messages.SetChatAvailableReactions) { sent.push(r); return {}; }
      return { fullChat };
    },
  };
  return { tg: tg as never, sent };
}

describe("channel reactions", () => {
  test("bad reactions are replaced with our set", async () => {
    const { tg, sent } = client(some("❤", "🖕", "🤡"));
    await tidyChannelReactions(tg, "-1001");
    const set = sent[0].availableReactions as Api.ChatReactionsSome;
    expect(set.reactions.map((r) => (r as Api.ReactionEmoji).emoticon)).toEqual([...GOOD_REACTIONS]);
    expect(reactionsNeedCleanup(GOOD_REACTIONS)).toBe(false);
  });

  test("everything allowed counts as bad", async () => {
    const { tg, sent } = client(new Api.ChatReactionsAll({}));
    await tidyChannelReactions(tg, "-1001");
    expect(sent).toHaveLength(1);
  });

  test("the owner's own clean set and switched-off reactions stay", async () => {
    for (const allowed of [some("❤", "🎄"), new Api.ChatReactionsNone(), undefined]) {
      const { tg, sent } = client(allowed);
      await tidyChannelReactions(tg, "-1001");
      expect(sent).toHaveLength(0);
    }
  });

  test("no channel configured — no calls", async () => {
    const { tg, sent } = client(some("🖕"));
    expect(await tidyChannelReactions(tg, undefined)).toBe("канал не настроен");
    expect(sent).toHaveLength(0);
  });
});
