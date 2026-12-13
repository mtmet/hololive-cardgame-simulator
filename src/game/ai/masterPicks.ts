import {
  allStacks,
  canBloomOnto,
  canPayArtCost,
  cardMatchesFilter,
  cardOf,
  effectArchiveHandSelectionError,
  effectPickCardSelectionError,
  stageCount,
} from "../engine";
import type { GameState, PlayerId, Prompt } from "../types";
import { cardValue } from "./heuristics";
import type { CandidateMove } from "./legalMoves";

type CardChoice = Extract<
  Prompt,
  { type: "effectArchiveHand" | "effectPickCard" }
>;
const EXACT_LIMIT = 32; // Masterと同じルートの候補枠に全件収まる場合。

/** k枚の組合せ (順序指定なら順列) の総数が枠を超えた時点で打ち切る。 */
function smallSelections(
  cards: string[],
  min: number,
  max: number,
  ordered: boolean,
) {
  const out: string[][] = [];
  const selected: string[] = [];
  function choose(start: number, left: number): void {
    if (left === 0) {
      out.push([...selected]);
      return;
    }
    const end = ordered ? cards.length : cards.length - left + 1;
    for (let i = start; i < end && out.length <= EXACT_LIMIT; i++) {
      const uid = cards[i];
      if (ordered && selected.includes(uid)) continue;
      selected.push(uid);
      choose(ordered ? 0 : i + 1, left - 1);
      selected.pop();
    }
  }
  for (
    let k = min;
    k <= Math.min(max, cards.length) && out.length <= EXACT_LIMIT;
    k++
  )
    choose(0, k);
  return out.length <= EXACT_LIMIT ? out : null;
}

/** 盤面のエールで使える攻撃と、次のターンに育てられる進化先を別々に残す。 */
function tacticalOrders(
  s: GameState,
  seat: PlayerId,
  cards: string[],
  discard: boolean,
) {
  const stage = allStacks(s.players[seat]);
  const scores = cards.map((uid) => {
    const base = cardValue(s, uid);
    const card = cardOf(s, uid);
    let attack = base;
    let bloom = base;
    if (card.cardType === "holomen") {
      for (const { stack, pos } of stage) {
        if (
          !canBloomOnto(s, uid, stack, {
            ignoreFirstTurns: true,
            ignoreEntered: true,
            ignoreBloomed: true,
          }).ok
        )
          continue;
        bloom = Math.max(bloom, base + 2000 + 100 * stack.yells.length);
        if (
          s.turnPlayer !== seat ||
          !canBloomOnto(s, uid, stack).ok ||
          stack.resting ||
          stack.usedArtsThisTurn
        )
          continue;
        for (const art of card.arts)
          if (canPayArtCost(s, stack, art.cost, art.description, art.name))
            attack = Math.max(
              attack,
              base +
                2000 +
                (typeof pos === "string" ? 200 : 0) +
                (parseInt(art.power, 10) || 0),
            );
      }
    }
    return { uid, attack, bloom };
  });
  return (["attack", "bloom"] as const).map((key) =>
    [...scores]
      .sort((a, b) => (discard ? a[key] - b[key] : b[key] - a[key]))
      .map(({ uid }) => uid),
  );
}

export function masterCardChoices(
  s: GameState,
  seat: PlayerId,
  prompt: CardChoice,
  candidates: CandidateMove[],
): CandidateMove[] {
  const pick = prompt.type === "effectPickCard";
  const cards = pick
    ? prompt.uids.filter(
        (uid) =>
          !prompt.pickFilter ||
          cardMatchesFilter(s, seat, uid, prompt.pickFilter),
      )
    : (prompt.eligible ?? s.players[seat].hand);
  const min = pick
    ? prompt.zeroOrMin !== undefined
      ? 0
      : prompt.pickMin
    : prompt.count;
  const max = pick
    ? prompt.dest === "stage"
      ? Math.min(prompt.pickMax, Math.max(0, 6 - stageCount(s.players[seat])))
      : prompt.pickMax
    : (prompt.countMax ?? prompt.count);
  const ordered =
    pick &&
    !!(prompt.orderMatters || prompt.orderOnly || prompt.cheerTargetGroups);
  const choices = smallSelections(cards, min, max, ordered);
  const selections = choices ?? [];
  if (!choices) {
    const discard =
      !pick ||
      ["archive", "deck", "deckBottom", "cheerDeck"].includes(prompt.dest);
    for (const ranked of tacticalOrders(s, seat, cards, discard)) {
      const seenNames = new Set<string>();
      const distinct =
        pick && prompt.pickFilter?.distinctPick
          ? ranked.filter((uid) => {
              const name = cardOf(s, uid).name;
              if (seenNames.has(name)) return false;
              seenNames.add(name);
              return true;
            })
          : ranked;
      for (const size of new Set([
        min,
        Math.max(1, pick ? prompt.pickMin : min),
        max,
      ]))
        selections.push(distinct.slice(0, size));
    }
  }
  for (const { action } of candidates)
    if (
      action.type === "resolveEffectPickCard" ||
      action.type === "resolveEffectArchiveHand"
    )
      selections.push(action.uids);
  const seen = new Set<string>();
  const moves: CandidateMove[] = [];
  for (const uids of selections) {
    const key = JSON.stringify(ordered ? uids : [...uids].sort());
    if (seen.has(key)) continue;
    seen.add(key);
    const invalid = pick
      ? effectPickCardSelectionError(s, seat, prompt, uids)
      : effectArchiveHandSelectionError(s, seat, prompt, uids);
    if (!invalid)
      moves.push({
        action: {
          type: pick ? "resolveEffectPickCard" : "resolveEffectArchiveHand",
          uids,
        },
        verify: true,
      });
  }
  return moves;
}
