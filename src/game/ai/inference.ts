import type { DeckList, GameState, PlayerId } from "../types";
import { getCard } from "../../data/loader";
import { collectPendingArchiveRedirectUids } from "../view";

/** 相手のデッキ構成から判明済みの実体だけを引く。ログや過去の参照は数えない。 */
export function remainingOpponentCards(
  view: GameState,
  seat: PlayerId,
  deck: DeckList,
) {
  const player = view.players[seat];
  if (view.uidToCard[player.oshiUid] !== deck.oshiId)
    throw new Error("相手の推しとデッキ構成が一致しません。");

  const main = new Map(Object.entries(deck.main));
  const cheer = new Map(Object.entries(deck.cheer));
  const known = new Set([
    ...player.deck,
    ...player.hand,
    ...player.holoPower,
    ...player.archive,
    ...player.cheerDeck,
    ...player.life,
    ...(player.resolvingSupports ?? []),
  ]);
  for (const stack of [player.center, player.collab, ...player.back]) {
    if (!stack) continue;
    for (const uid of [...stack.cards, ...stack.supports, ...stack.yells])
      known.add(uid);
  }
  // ダウン処理中のスタックが先行能力で盤面から取り除かれても、
  // 未アーカイブの公開実体は ruleResolution.current に残る。
  const currentDown = view.ruleResolution?.current;
  if (currentDown && currentDown.player === seat) {
    for (const uid of [
      ...currentDown.cards,
      ...currentDown.supports,
      ...currentDown.yells,
    ]) {
      if (!uid.startsWith("history-")) known.add(uid);
    }
  }
  for (const prompt of view.prompts) {
    if (
      prompt.type === "cheerAssign" &&
      (prompt.targetPlayer ?? prompt.player) === seat
    )
      known.add(prompt.yellUid);
    if (prompt.type === "effectAttach" && prompt.player === seat)
      known.add(prompt.uid);
  }
  for (const uid of collectPendingArchiveRedirectUids(view, seat)) {
    if (!uid.startsWith("hidden")) known.add(uid);
  }
  for (const uid of known) {
    const cardId = view.uidToCard[uid];
    if (cardId === undefined) continue;
    const counts = getCard(cardId).cardType === "yell" ? cheer : main;
    const count = counts.get(cardId);
    if (!count)
      throw new Error(
        `公開カードが相手のデッキ構成と一致しません (${cardId})。`,
      );
    counts.set(cardId, count - 1);
  }
  const expand = (counts: Map<string, number>) =>
    [...counts].flatMap(([cardId, count]) => Array<string>(count).fill(cardId));
  return { main: expand(main), cheer: expand(cheer) };
}
