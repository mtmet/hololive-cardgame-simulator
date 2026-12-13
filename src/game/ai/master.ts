import { applyGameAction, type GameAction } from "../actions";
import { stageCount } from "../engine";
import type { GameState, PlayerId, Prompt } from "../types";
import {
  activeSeatOf,
  enumerateCandidates,
  type CandidateMove,
} from "./legalMoves";
import { EXPERT } from "./expert";
import { orderTreeSearch, type TreeSearchConfig } from "./mcts";
import type { AiOptions } from "./types";
import { orderMasterPolicy } from "./masterPolicy";
import { masterValue } from "./masterValue";
import { orderOpeningHands } from "./masterOpening";

export const MASTER: TreeSearchConfig = {
  ...EXPERT,
  tacticalPicks: true,
  orderMoves: orderMasterPolicy,
  value: masterValue,
  finalistTurns: 4,
  rolloutActionLimit: 128,
};

const MAX_PREPARATIONS = 2;
const PROOF_ACTION_BUDGET = 240;
const PROOF_TIME_MS = 120;
const preparations = new Set<GameAction["type"]>([
  "bloom",
  "collab",
  "batonTouch",
  "useOshiSkill",
]);
// 相手の節点では全応答を検査する。この集合には選択肢を省略せず列挙できるものだけを置く。
const proofPrompts = new Set<Prompt["type"]>([
  "animationDelay",
  "reactiveSkill",
  "effectConfirm",
  "chooseCenter",
  "damageReplacementChoice",
  "ruleDownChoice",
  "ruleAbilityChoice",
  "triggerAbilityChoice",
]);
class NoRandomError extends Error {}

function noRandom(): never {
  throw new NoRandomError("乱数に依存する手順");
}

/** 公開盤面と自分の既知札だけで、今のターン中にエンジンが勝利まで到達する初手。 */
export function findMasterWin(
  view: GameState,
  seat: PlayerId,
  candidates: readonly CandidateMove[],
  deadline: number,
): GameAction | undefined {
  const enemy = view.players[1 - seat];
  if (
    view.phase !== "playing" ||
    view.turnPlayer !== seat ||
    // 観測には先頭の入力しか含まれず、背後の効果を確定できない。
    view.prompts.length > 0 ||
    (view.step !== "main" && view.step !== "performance") ||
    (enemy.life.length > 4 && stageCount(enemy) > 2 && enemy.deck.length > 0)
  )
    return;

  // 観測ビューの hidden: 位置には自分のデッキ構成を表す仮のカードIDが入る。
  // 枚数だけの移動 (コラボのホロパワー等) は可能だが、札の正体が必要な手順は失敗する。
  const base = { ...view, log: [], uidToCard: { ...view.uidToCard } };
  for (const uid of Object.keys(base.uidToCard))
    if (uid.startsWith("hidden:")) delete base.uidToCard[uid];

  let budget = PROOF_ACTION_BUDGET;
  function search(
    state: GameState,
    preps: number,
    depth: number,
    root?: readonly CandidateMove[],
  ): CandidateMove | undefined {
    if (depth > 24 || budget <= 0 || performance.now() >= deadline) return;
    const actor = activeSeatOf(state);
    if (actor === null || state.turn !== view.turn) return;
    const prompt = state.prompts[0];
    if (
      prompt &&
      !proofPrompts.has(prompt.type) &&
      !(actor === seat && prompt.type === "effectTarget")
    )
      return;

    let moves: readonly CandidateMove[];
    if (!prompt && state.step === "main" && preps === 0)
      moves = [{ action: { type: "goPerformance" } }];
    else {
      moves = root ?? enumerateCandidates(state, actor, noRandom);
      if (!prompt) {
        const attacks = moves.filter(
          ({ action }) =>
            action.type === "useArts" ||
            action.type === "goPerformance" ||
            (action.type === "endTurn" &&
              state.step === "performance" &&
              state.players[1 - seat].deck.length === 0),
        );
        moves =
          preps > 0
            ? [
                ...attacks,
                ...moves.filter(({ action }) => preparations.has(action.type)),
              ]
            : attacks;
      }
    }
    let legalOpponentMoves = 0;
    for (const move of moves) {
      if (--budget < 0 || performance.now() >= deadline) return;
      let next: GameState;
      try {
        next = applyGameAction(state, actor, move.action, noRandom);
      } catch (error) {
        // verify:true の不合法候補は合法な応答ではないので除外する。
        // ただし乱数依存や非公開カード参照で失敗した場合は証明できないので打ち切る。
        const unknownOrRandom =
          error instanceof NoRandomError ||
          (error instanceof Error &&
            (error.message.includes("hidden:") ||
              error.message.includes("未知のカードID") ||
              error.message.includes("不明なカード")));
        if (move.verify && !unknownOrRandom) continue;
        if (actor !== seat) return;
        continue;
      }
      if (actor !== seat) legalOpponentMoves++;
      let wins = false;
      try {
        wins =
          next.phase === "finished"
            ? next.winner === seat
            : !!search(
                next,
                preparations.has(move.action.type) ? preps - 1 : preps,
                depth + 1,
              );
      } catch {
        // 不明なカードを参照した・乱数を引いた枝からは証明できない。
      }
      if (actor === seat && wins) return move;
      if (actor !== seat && !wins) return;
    }
    return actor === seat
      ? undefined
      : legalOpponentMoves > 0
        ? moves[0]
        : undefined;
  }
  const maxPreps = view.step === "main" ? MAX_PREPARATIONS : 0;
  for (let preps = 0; preps <= maxPreps; preps++) {
    const win = search(base, preps, 0, candidates);
    if (win) return win.action;
  }
}

export function orderMaster(
  view: GameState,
  seat: PlayerId,
  candidates: readonly CandidateMove[],
  options: AiOptions,
): CandidateMove[] {
  if (
    view.phase === "setup" &&
    view.prompts[0]?.type === "mulliganChoice" &&
    candidates.length === 2
  )
    return orderOpeningHands(view, seat, candidates, options, MASTER);
  return orderTreeSearch(
    view,
    seat,
    candidates,
    options,
    MASTER,
    (state, player, moves, deadline) =>
      moves.length > 1
        ? findMasterWin(
            state,
            player,
            moves,
            Math.min(
              deadline,
              performance.now() +
                Math.min(PROOF_TIME_MS, (MASTER.maxTimeMs ?? Infinity) / 20),
            ),
          )
        : undefined,
  );
}
