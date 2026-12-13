import { applyGameAction } from "../actions";
import { mulliganRequired } from "../engine";
import type { GameState, PlayerId } from "../types";
import { determinize } from "./determinize";
import type { CandidateMove } from "./legalMoves";
import { orderMasterPolicy } from "./masterPolicy";
import { rolloutToTurn, type TreeSearchConfig } from "./mcts";
import { mulberry32, type AiOptions } from "./types";

/** 同じ相手の初手でキープ・引き直しを対にして進め、序盤6ターンの差を推定する。 */
export function orderOpeningHands(
  view: GameState,
  seat: PlayerId,
  candidates: readonly CandidateMove[],
  options: AiOptions,
  config: TreeSearchConfig,
) {
  const rankedMoves = orderMasterPolicy(view, seat, candidates, options.rng);
  if (
    view.turn !== 0 ||
    view.players.some((p) => p.center || p.hand.length !== 7)
  )
    return rankedMoves;
  const enemy = (1 - seat) as PlayerId;
  const base = { ...view, log: [] };
  // 先手のビューでは次の入力が隠されるが、後手の引き直しが続くことは公開ルール。
  if (seat === view.firstPlayer)
    base.prompts = [...view.prompts, { type: "mulliganChoice", player: enemy }];
  const deadline =
    performance.now() + Math.min(4000, (config.maxTimeMs ?? 20000) * 0.25);
  const maxPairs = Math.min(64, Math.floor(config.promptIterations / 4));
  let count = 0,
    mean = 0,
    squared = 0;
  for (
    let attempt = 0;
    attempt < maxPairs * 8 && count < maxPairs && performance.now() < deadline;
    attempt++
  ) {
    const det = determinize(base, seat, options.rng, options.opponentDeck);
    // 後手が引き直す時点で、先手はDebutを確保済み。
    if (seat !== view.firstPlayer && mulliganRequired(det, enemy)) continue;
    const seed = Math.floor(options.rng() * 0x1_0000_0000);
    const outcomes = [false, true].map((redraw) => {
      const next = applyGameAction(
        det,
        seat,
        { type: "resolveMulligan", redraw },
        mulberry32(seed),
      );
      return rolloutToTurn(
        next,
        seat,
        7,
        config,
        mulberry32(seed ^ 0x346ca78b),
        mulberry32(seed ^ 0xd21e5f87),
        deadline,
      );
    });
    const [keep, redraw] = outcomes;
    if (
      keep === undefined ||
      redraw === undefined ||
      performance.now() >= deadline
    )
      continue;
    const difference = redraw - keep,
      delta = difference - mean;
    count++;
    mean += delta / count;
    squared += delta * (difference - mean);
    if (
      count >= 12 &&
      Math.abs(mean) > 0.05 + 2.8 * Math.sqrt(squared / ((count - 1) * count))
    )
      break;
  }
  if (
    count < 8 ||
    Math.abs(mean) < Math.max(0.02, Math.sqrt(squared / (count * (count - 1))))
  )
    return rankedMoves;
  const redrawWins = mean > 0;
  const preferred = rankedMoves.find(
    ({ action }) =>
      action.type === "resolveMulligan" && action.redraw === redrawWins,
  )!;
  return [preferred, ...rankedMoves.filter((move) => move !== preferred)];
}
