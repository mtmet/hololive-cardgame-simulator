import type { PlayerId } from "../../game/types";

/** 通常盤面は山のカード、枚数だけのコンパクト盤面はその表示枠を使う。 */
export function pileRect(player: PlayerId, zone: string): DOMRect | undefined {
  const pile = document.querySelector<HTMLElement>(
    `.board[data-player="${player}"] [data-zone="${zone}"]`,
  );
  if (!pile) return;
  const card = pile
    .querySelector<HTMLElement>(".card, .slot-empty")
    ?.getBoundingClientRect();
  return card?.width && card.height ? card : pile.getBoundingClientRect();
}
