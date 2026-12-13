import type { GameState, PlayerId } from "../types";
import type { CandidateMove } from "./legalMoves";
import { orderTreeSearch, type TreeSearchConfig } from "./mcts";
import type { AiOptions } from "./types";

/** Expert はルート候補を段階的に選抜する。 */
export const EXPERT: TreeSearchConfig = {
  explore: 1.6,
  widenRate: 1.5,
  maxDepth: 48,
  rolloutActionLimit: 64,
  failureLimit: 3,
  baselineSamples: 4,
  valueScale: 3500,
  iterations: 2400,
  promptIterations: 960,
  priorDecay: 0.85,
  priorUniform: 0.15,
  widenBase: 8,
  rootCandidates: 32,
  ownedSimulation: true,
  maxTimeMs: 20_000,
};

export function orderExpert(
  view: GameState,
  seat: PlayerId,
  candidates: readonly CandidateMove[],
  options: AiOptions,
): CandidateMove[] {
  return orderTreeSearch(view, seat, candidates, options, EXPERT);
}
