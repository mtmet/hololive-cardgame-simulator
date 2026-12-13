import type { GameAction } from "../actions";
import type { GameState, PlayerId } from "../types";
import type { AiOptions } from "./types";

export function repeatableAction(action: GameAction) {
  return (
    action.type === "useGiftAbility" ||
    action.type === "useOshiSkill" ||
    action.type === "playSupport"
  );
}

/** 任意コストの辞退や移動の往復で、同じメイン局面へ戻る手を区別する。実対戦では観測ビューだけを渡す。 */
export function mainPosition(s: GameState) {
  const { rev, log, uidToCard, uidToArtwork, pendingFxWait, ...rules } = s;
  return JSON.stringify(rules);
}

export class TriedMoves {
  private positions = new Map<string, Map<string, number>>();

  has(position: string, action: GameAction, rev: number) {
    const last = this.positions.get(position)?.get(JSON.stringify(action));
    return last !== undefined && last < rev;
  }

  record(position: string, action: GameAction, rev: number) {
    let moves = this.positions.get(position);
    if (!moves) {
      moves = new Map();
      this.positions.set(position, moves);
    }
    moves.set(JSON.stringify(action), rev);
  }
}

const histories = new WeakMap<
  AiOptions,
  { turn: number; seat: PlayerId; moves: TriedMoves }
>();

export function mainMoveHistory(
  view: GameState,
  seat: PlayerId,
  options: AiOptions,
) {
  let history = histories.get(options);
  if (!history || history.turn !== view.turn || history.seat !== seat) {
    history = { turn: view.turn, seat, moves: new TriedMoves() };
    histories.set(options, history);
  }
  return { moves: history.moves, position: mainPosition(view) };
}
