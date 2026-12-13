// ============================================================
// Expert と Master の情報集合モンテカルロ木探索 (IS-MCTS)
// 反復ごとに非公開領域を補い、PUCTと段階的拡張で有望な枝を深く読む。
// ルートでは同じ条件で候補を比較し、平均評価の低い半分を段階的に落とす。
// ============================================================
import {
  advanceSimulation,
  applyGameAction,
  type GameAction,
} from "../actions";
import { cloneSimulationState, type OwnedSimulationState } from "./cloneState";
import type { GameState, PlayerId } from "../types";
import { determinize } from "./determinize";
import { evaluate } from "./heuristics";
import { orderHeuristic } from "./heuristicPolicy";
import {
  activeSeatOf,
  enumerateCandidates,
  type CandidateMove,
} from "./legalMoves";
import { findLethalPlan } from "./lethal";
import { TriedMoves, mainPosition, repeatableAction } from "./moveHistory";
import { mulberry32, type AiOptions } from "./types";

/**
 * 探索量。1反復のコストは「木を降りる適用 + 葉のプレイアウト」で、
 * 木が深まるほどプレイアウトが短くなるため反復あたりの費用は逓減する。
 */
export interface TreeSearchConfig {
  iterations: number;
  /** 効果の選択など、プロンプトを解決する判断の反復数。 */
  promptIterations: number;
  /** PUCTの探索係数。 */
  explore: number;
  /** 定石順位に付ける事前確率の減衰率と、一様分布を混ぜる割合。 */
  priorDecay: number;
  priorUniform: number;
  /** 展開幅は widenBase + widenRate × √訪問数。 */
  widenBase: number;
  widenRate: number;
  maxDepth: number;
  rolloutActionLimit: number;
  failureLimit: number;
  baselineSamples: number;
  /** 深い盤面評価と基準線の差を勝敗と比較できる尺度に変換する。 */
  valueScale: number;
  rootCandidates: number;
  horizonTurns?: number;
  maxTimeMs: number;
  ownedSimulation: boolean;
  tacticalPicks?: boolean;
  orderMoves?: typeof orderHeuristic;
  value?: (s: GameState, seat: PlayerId) => number;
  finalistTurns?: number;
}

interface Edge {
  action: GameAction;
  verify?: boolean;
  /** ルールベース順位から作った事前確率 */
  prior: number;
  visits: number;
  /** seat視点の価値の総和 (相手節点でも符号は反転させず貯める) */
  total: number;
  /** determinizationで合法として現れた回数 (ISMCTSの availability) */
  available: number;
  /**
   * 適用に連続して失敗した回数。determinizationによって合法性が変わるだけの
   * 枝は次の反復で復活させたいので即座には捨てず、成功したら0へ戻す。
   * 上限に達した枝は列挙の近似が外れた候補として選択から外す。
   */
  failures: number;
  child: Node | null;
}

interface Node {
  visits: number;
  /** actionKey → 枝 */
  edges: Map<string, Edge>;
}

class DiscardSimulation extends Error {}

function actionKey(action: GameAction): string {
  return JSON.stringify(action);
}

/** 配り直しで同じ仮UIDが別のカードになる。深い枝の統計はカード種別で共有する。 */
function sampledActionKey(state: GameState, action: GameAction): string {
  const id = (uid: string) => state.uidToCard[uid] ?? uid;
  if ("handUid" in action)
    return JSON.stringify({ ...action, handUid: id(action.handUid) });
  if ("uids" in action)
    return JSON.stringify({ ...action, uids: action.uids.map(id) });
  return actionKey(action);
}

function newNode(): Node {
  return { visits: 0, edges: new Map() };
}

function tryApply(
  state: GameState,
  actor: PlayerId,
  action: GameAction,
  rng: () => number,
  config?: TreeSearchConfig,
  verify = false,
): GameState | null {
  try {
    if (config?.ownedSimulation && !verify)
      return advanceSimulation(
        state as OwnedSimulationState,
        actor,
        action,
        rng,
      );
    return applyGameAction(state, actor, action, rng);
  } catch {
    // 所有コピーを直接進めた標本は、途中まで動いた可能性があるため全体を捨てる。
    if (config?.ownedSimulation && !verify) throw new DiscardSimulation();
    // determinize後だけ不合法になる近似候補は、この反復では無かったものとして扱う。
    return null;
  }
}

function rankedCandidates(
  state: GameState,
  actor: PlayerId,
  rng: () => number,
  config: TreeSearchConfig,
  inTree = false,
): CandidateMove[] {
  return (config.orderMoves ?? orderHeuristic)(
    state,
    actor,
    enumerateCandidates(
      state,
      actor,
      rng,
      inTree && config.tacticalPicks,
      !!config.tacticalPicks,
    ),
    rng,
  );
}

/** ルールベース順位rank (0始まり) の事前確率。合計が1になるよう正規化する。 */
function priorOf(
  rank: number,
  count: number,
  config: TreeSearchConfig,
): number {
  const decay = config.priorDecay;
  const norm = (1 - decay) / (1 - decay ** count);
  const uniform = config.priorUniform;
  return (1 - uniform) * decay ** rank * norm + uniform / count;
}

/**
 * 葉の価値。基準線との差を[-1,1]へ潰す。
 *
 * 基準線は「何もせずルールベース方策に任せた場合の到達点」(referenceBaseline)。
 * 盤面の絶対的な優劣ではなく「既定の指し方より良くなったか」を測るため、
 * 値は0付近に集まり、tanhが飽和せず手の差を保てる。q=0を「既定と同等」と
 * 解釈できるので、未訪問の枝の初期評価もそのまま0で済む。
 *
 * ルート局面をそのまま基準線にすると、ルート (自分のメイン中) だけ
 * evaluateのattackTempo項が乗り、葉 (相手ターン明け) には乗らないため、
 * 全葉が一様に大きな負の差を持ってtanhの端に張り付いてしまう。
 * 基準線を葉と同じ地点まで進めることでこのずれをなくす。
 */
function leafValue(
  state: GameState,
  seat: PlayerId,
  baseline: number,
  config: TreeSearchConfig,
): number {
  if (state.phase === "finished")
    return state.winner === null ? 0 : state.winner === seat ? 1 : -1;
  if (config.value) return config.value(state, seat);
  // 終局 (±1) が必ず最上/最下になるよう、非終局は少し内側に収める。
  return (
    0.95 *
    Math.tanh((evaluate(state, seat, "deep") - baseline) / config.valueScale)
  );
}

/**
 * 葉からルールベース方策で進め、stopTurnに達した地点を返す。
 * 木の深さに関係なく同じ絶対ターンで止まるため、全葉の比較地点が揃う。
 */
function rollout(
  state: GameState,
  rng: () => number,
  stopTurn: number,
  config: TreeSearchConfig,
  deadline = Infinity,
  gameRng = rng,
): GameState {
  let current = state;
  const tried = config.finalistTurns ? new TriedMoves() : null;
  for (let step = 0; step < config.rolloutActionLimit; step++) {
    if (
      deadline !== Infinity &&
      step % 8 === 0 &&
      performance.now() >= deadline
    )
      break;
    if (current.phase === "finished" || current.turn >= stopTurn) break;
    if (config.finalistTurns && current.log.length > 1)
      current.log = current.log.slice(-1);
    const actor = activeSeatOf(current);
    if (actor === null) break;
    let next: GameState | null = null;
    let position: string | null = null;
    const rev = current.rev;
    for (const candidate of rankedCandidates(current, actor, rng, config)) {
      if (tried && repeatableAction(candidate.action)) {
        position ??= mainPosition(current);
        if (tried.has(position, candidate.action, rev)) continue;
      }
      next = tryApply(
        current,
        actor,
        candidate.action,
        gameRng,
        config,
        candidate.verify,
      );
      if (next) {
        if (tried && position && repeatableAction(candidate.action))
          tried.record(position, candidate.action, rev);
        break;
      }
    }
    if (!next) break;
    current = next;
  }
  return current;
}

/** 呼び出し元が占有する局面を同じターンまで進め、完走した標本だけを採点する。 */
export function rolloutToTurn(
  state: GameState,
  seat: PlayerId,
  stopTurn: number,
  config: TreeSearchConfig,
  policyRng: () => number,
  gameRng: () => number,
  deadline: number,
) {
  try {
    const end = rollout(state, policyRng, stopTurn, config, deadline, gameRng);
    if (end.phase !== "finished" && end.turn < stopTurn) return;
    return leafValue(end, seat, 0, config);
  } catch (error) {
    if (!(error instanceof DiscardSimulation)) throw error;
  }
}

/**
 * 価値の基準線。determinizeした局面をルールベース方策のまま葉の地点まで
 * 進め、その評価値を平均する。決定ごとに1回だけ求め、同一ターンで部分木を
 * 引き継ぐ間は引き継いだ統計と尺度を揃えるため据え置く。
 */
function referenceBaseline(
  base: GameState,
  seat: PlayerId,
  options: AiOptions,
  stopTurn: number,
  config: TreeSearchConfig,
  deadline = Infinity,
): number {
  let total = 0;
  let counted = 0;
  let rootTotal = 0;
  for (let sample = 0; sample < config.baselineSamples; sample++) {
    if (performance.now() >= deadline) break;
    const det = determinize(base, seat, options.rng, options.opponentDeck);
    rootTotal += evaluate(det, seat, "deep");
    let settled: GameState;
    try {
      settled = rollout(det, options.rng, stopTurn, config, deadline);
    } catch (error) {
      if (error instanceof DiscardSimulation) continue;
      throw error;
    }
    // 終局した標本は評価値が±WIN_SCOREなので、基準線には数えない。
    if (settled.phase === "finished") continue;
    total += evaluate(settled, seat, "deep");
    counted++;
  }
  // 既定の指し方が必ず決着する局面では、ルート評価値で代用する。
  // どちらへ転ぶ局面でも葉の終局値 (±1) が支配するので影響は小さい。
  return counted > 0 ? total / counted : rootTotal / config.baselineSamples;
}

/**
 * この節点でこの反復に使える枝を返す (無ければ作る)。
 * 段階的拡張により、訪問数が少ない節点ではルールベース上位だけを候補にする。
 */
function edgesFor(
  node: Node,
  ranked: readonly CandidateMove[],
  config: TreeSearchConfig,
  sampled?: GameState,
): Edge[] {
  const width =
    config.widenBase + Math.floor(config.widenRate * Math.sqrt(node.visits));
  const allowed: Edge[] = [];
  const distinct = sampled ? new Set<string>() : null;
  const prompt = sampled?.prompts[0];
  const context = sampled
    ? JSON.stringify([
        sampled.turn,
        sampled.step,
        prompt?.player ?? sampled.turnPlayer,
        prompt?.type,
        prompt && "ctx" in prompt ? prompt.ctx?.label : "",
      ])
    : "";
  ranked.forEach((candidate, rank) => {
    const key = sampled
      ? context + sampledActionKey(sampled, candidate.action)
      : actionKey(candidate.action);
    if (distinct?.has(key)) return;
    distinct?.add(key);
    let edge = node.edges.get(key);
    if (!edge) {
      if (rank >= width) return;
      edge = {
        action: candidate.action,
        prior: priorOf(rank, ranked.length, config),
        visits: 0,
        total: 0,
        available: 0,
        failures: 0,
        child: null,
      };
      node.edges.set(key, edge);
    } else if (edge.failures >= config.failureLimit && edge.visits === 0)
      return;
    else if (edge.visits === 0 && rank >= width) return;
    // 探索した枝も未探索の枝も、合法として現れた回数を数える (ISMCTS)。
    edge.available++;
    // この標本で列挙された実体を使い、以前の標本のUIDを適用しない。
    if (sampled) edge.action = candidate.action;
    edge.verify = candidate.verify;
    allowed.push(edge);
  });
  return allowed;
}

/** PUCT。actorが自分でなければ、seat視点の価値を反転して最小化する。 */
function selectEdge(
  allowed: readonly Edge[],
  actor: PlayerId,
  seat: PlayerId,
  config: TreeSearchConfig,
): Edge | null {
  const sign = actor === seat ? 1 : -1;
  let best: Edge | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const edge of allowed) {
    // 未訪問はq=0 (価値はルート基準の差なので「変化なし」が中立)。
    const q = edge.visits > 0 ? (sign * edge.total) / edge.visits : 0;
    const score =
      q +
      (config.explore * edge.prior * Math.sqrt(edge.available)) /
        (1 + edge.visits);
    if (score > bestScore) {
      bestScore = score;
      best = edge;
    }
  }
  return best;
}

/**
 * 1反復。木を降りて新しい葉を作り、プレイアウトの価値を経路へ戻す。
 * rootRankedはルート枝の並び (driverが渡した候補) で、深い節点では
 * その局面で列挙し直す。
 */
function simulate(
  root: Node,
  rootState: GameState,
  seat: PlayerId,
  stopTurn: number,
  rootRanked: readonly CandidateMove[],
  baseline: number,
  rng: () => number,
  config: TreeSearchConfig,
  deadline = Infinity,
  gameRng = rng,
): number | undefined {
  try {
    const visitedNodes: Node[] = [root];
    const visitedEdges: Edge[] = [];
    let node = root;
    let state = config.ownedSimulation
      ? cloneSimulationState(rootState)
      : rootState;

    for (let depth = 0; depth < config.maxDepth; depth++) {
      if (
        deadline !== Infinity &&
        depth % 8 === 0 &&
        performance.now() >= deadline
      )
        return;
      if (state.phase === "finished" || state.turn >= stopTurn) break;
      // 仮想対局の古い演出ログは以降のルール判定で読まれない。最新IDは維持する。
      if (config.finalistTurns && state.log.length > 1)
        state.log = state.log.slice(-1);
      const actor = activeSeatOf(state);
      if (actor === null) break;
      const ranked =
        depth === 0
          ? rootRanked
          : rankedCandidates(state, actor, rng, config, true);
      if (ranked.length === 0) break;

      let allowed = edgesFor(
        node,
        ranked,
        config,
        depth > 0 && config.finalistTurns ? state : undefined,
      );
      let chosen: Edge | null = null;
      let advanced: GameState | null = null;
      // 適用に失敗した枝はこの反復だけ外して選び直す。determinizationが違えば
      // 合法になりうるので、枝そのものは残す。
      while (allowed.length > 0) {
        const edge = selectEdge(allowed, actor, seat, config);
        if (!edge) break;
        const next = tryApply(
          state,
          actor,
          edge.action,
          gameRng,
          config,
          edge.verify,
        );
        if (next) {
          edge.failures = 0;
          chosen = edge;
          advanced = next;
          break;
        }
        edge.failures++;
        allowed = allowed.filter((item) => item !== edge);
      }
      if (!chosen || !advanced) {
        if (config.finalistTurns && depth === 0) return -1;
        break;
      }

      visitedEdges.push(chosen);
      const expanded = chosen.child === null;
      chosen.child ??= newNode();
      node = chosen.child;
      visitedNodes.push(node);
      state = advanced;
      // 新しい葉を作ったら、そこからはプレイアウトに任せる。
      if (expanded) break;
    }

    const settled = rollout(state, rng, stopTurn, config, deadline, gameRng);
    // 時間切れで同じターンまで読み切れなかった標本は統計へ混ぜない。
    if (deadline !== Infinity && performance.now() >= deadline) return;
    const value = leafValue(settled, seat, baseline, config);
    for (const visited of visitedNodes) visited.visits++;
    for (const edge of visitedEdges) {
      edge.visits++;
      edge.total += config.finalistTurns ? value - baseline : value;
    }
    if (visitedEdges.length > 0) return value;
  } catch (error) {
    if (!(error instanceof DiscardSimulation)) throw error;
  }
}

/**
 * 同じ隠しカード配置で各候補を試し、平均値の低い半分を段階的に落とす。
 * 根では prior に任せず全候補へ試行を割り当てる。枝の先は通常の PUCT で
 * 手順・相手の応手を改善するため、単純な定石プレイアウトの比較ではない。
 */
function rootRepresentatives(
  base: GameState,
  rankedMoves: readonly CandidateMove[],
  config: TreeSearchConfig,
): CandidateMove[] {
  // 同一カードの別コピーも合法候補としては残すが、初回の探索枠を独占させない。
  const representatives: CandidateMove[] = [];
  const seen = new Set<string>();
  for (const candidate of rankedMoves) {
    const key = JSON.stringify(candidate.action, (field, value: unknown) =>
      field === "handUid" && typeof value === "string"
        ? (base.uidToCard[value] ?? value)
        : value,
    );
    if (seen.has(key)) continue;
    seen.add(key);
    representatives.push(candidate);
  }
  const limit = config.rootCandidates;
  // 種類ごとに1手は残し、Bloomや付与先の多さで交代・スキル・パスを締め出さない。
  const kinds = new Set<GameAction["type"]>();
  const diverse = representatives.filter((candidate) => {
    if (kinds.has(candidate.action.type)) return false;
    kinds.add(candidate.action.type);
    return true;
  });
  const selected = new Set(diverse);
  for (const candidate of representatives) {
    if (selected.size >= limit) break;
    selected.add(candidate);
  }
  return representatives.filter((candidate) => selected.has(candidate));
}

function raceRoot(
  root: Node,
  base: GameState,
  seat: PlayerId,
  stopTurn: number,
  rankedMoves: readonly CandidateMove[],
  baseline: number,
  options: AiOptions,
  config: TreeSearchConfig,
  iterations: number,
  deadline: number,
): CandidateMove[] {
  const alive = rootRepresentatives(base, rankedMoves, config);
  const eliminated: CandidateMove[] = [];
  let remaining = iterations;
  const score = (candidate: CandidateMove): number => {
    const edge = root.edges.get(actionKey(candidate.action));
    return edge?.visits ? edge.total / edge.visits : -Infinity;
  };
  while (alive.length > 0 && remaining >= alive.length) {
    const rounds = Math.max(1, Math.ceil(Math.log2(alive.length)));
    const samples = Math.max(
      1,
      Math.floor(remaining / (rounds * alive.length)),
    );
    for (let sample = 0; sample < samples; sample++) {
      if (performance.now() >= deadline) break;
      const det = determinize(base, seat, options.rng, options.opponentDeck);
      const seed = Math.floor(options.rng() * 0x1_0000_0000);
      for (const candidate of alive) {
        if (performance.now() >= deadline) break;
        simulate(
          root,
          det,
          seat,
          stopTurn,
          [candidate],
          baseline,
          mulberry32(seed),
          config,
          deadline,
        );
        remaining--;
      }
    }
    alive.sort((a, b) => score(b) - score(a));
    if (performance.now() >= deadline || alive.length <= 2) break;
    eliminated.unshift(...alive.splice(Math.ceil(alive.length / 2)));
  }
  const searched = new Set([...alive, ...eliminated]);
  return [
    ...alive,
    ...eliminated,
    ...rankedMoves.filter((candidate) => !searched.has(candidate)),
  ];
}

/** 同じ相手札・乱数で全候補を試した組だけを比較。少数の有望手は次の攻防まで読み直す。 */
function raceFinalists(
  base: GameState,
  seat: PlayerId,
  rankedMoves: readonly CandidateMove[],
  options: AiOptions,
  config: TreeSearchConfig,
  iterations: number,
  deadline: number,
): CandidateMove[] {
  const alive = rootRepresentatives(base, rankedMoves, config);
  if (alive.length === 1) return [...rankedMoves];
  const eliminated: CandidateMove[] = [];
  let root = newNode();
  let remaining = iterations;
  const totals = new Map<CandidateMove, number>();
  let turns = config.horizonTurns ?? 2;
  const rank = () =>
    alive.sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0));
  const run = (maxBatches: number, until: number) => {
    let completed = 0;
    while (completed < maxBatches && remaining >= alive.length) {
      if (performance.now() >= until) break;
      const det = determinize(base, seat, options.rng, options.opponentDeck);
      const seed = Math.floor(options.rng() * 0x1_0000_0000);
      const batch: number[] = [];
      const anchor = config.value?.(det, seat) ?? 0;
      let aborted = false;
      for (const candidate of alive) {
        const value = simulate(
          root,
          det,
          seat,
          base.turn + turns,
          [candidate],
          anchor,
          mulberry32(seed),
          config,
          until,
          mulberry32(seed ^ 0xbdf1a3c9),
        );
        remaining--;
        if (performance.now() >= until) return completed;
        if (value === undefined) {
          aborted = true;
          break;
        }
        batch.push(value);
      }
      if (aborted) continue;
      completed++;
      const mean = batch.reduce((sum, v) => sum + v, 0) / batch.length;
      alive.forEach((candidate, i) =>
        totals.set(candidate, (totals.get(candidate) ?? 0) + batch[i] - mean),
      );
    }
    return completed;
  };
  const now = performance.now();
  const until = (share: number) => now + (deadline - now) * share;
  let batches = 0;
  // 最初に現在のターンだけをすばやく比較する。遅い端末でも攻撃機会を見落としにくい。
  turns = 1;
  batches += run(2, until(0.12));
  turns = config.horizonTurns ?? 2;
  root = newNode();
  for (const [target, share] of [
    [8, 0.25],
    [4, 0.43],
    [2, 0.65],
  ] as const) {
    if (alive.length <= target) continue;
    batches += run(
      Math.max(2, Math.floor((iterations * 0.16) / alive.length)),
      until(share),
    );
    rank();
    eliminated.unshift(...alive.splice(target));
  }
  batches += run(
    Math.max(0, Math.floor((remaining - iterations * 0.35) / alive.length)),
    until(0.65),
  );
  const near = new Map(
    alive.map((move) => [move, (totals.get(move) ?? 0) / Math.max(1, batches)]),
  );
  totals.clear();
  turns = batches > 0 ? config.finalistTurns! : (config.horizonTurns ?? 2);
  root = newNode();
  const farBatches = run(Infinity, deadline);
  // 返しまでの比較を残し、長い読みが少数の幸運な展開だけで決まることを避ける。
  const farWeight = batches ? (0.45 * farBatches) / (farBatches + 8) : 1;
  for (const move of alive)
    totals.set(
      move,
      (1 - farWeight) * near.get(move)! +
        (farWeight * (totals.get(move) ?? 0)) / Math.max(1, farBatches),
    );
  rank();
  const searched = new Set([...alive, ...eliminated]);
  return [
    ...alive,
    ...eliminated,
    ...rankedMoves.filter((move) => !searched.has(move)),
  ];
}

export function orderTreeSearch(
  view: GameState,
  seat: PlayerId,
  candidates: readonly CandidateMove[],
  options: AiOptions,
  config: TreeSearchConfig,
  findWin: (
    view: GameState,
    seat: PlayerId,
    candidates: readonly CandidateMove[],
    deadline: number,
  ) => GameAction | undefined = (view, seat) => findLethalPlan(view, seat)?.[0],
): CandidateMove[] {
  const deadline = performance.now() + config.maxTimeMs;
  const rankedMoves = (config.orderMoves ?? orderHeuristic)(
    view,
    seat,
    candidates,
    options.rng,
  );

  // この難易度のソルバーが詰みを確認したらモンテカルロ探索を省く。
  const winningMove = findWin(view, seat, candidates, deadline);
  if (winningMove) {
    const key = actionKey(winningMove);
    const lethalMove = candidates.find(
      (candidate) => actionKey(candidate.action) === key,
    );
    if (lethalMove)
      return [lethalMove, ...rankedMoves.filter((item) => item !== lethalMove)];
  }

  // 選択の余地がない局面と、盤面評価の材料が乏しいゲーム準備中は探索しない。
  if (rankedMoves.length <= 1 || view.phase !== "playing") return rankedMoves;

  const iterations = view.prompts.length
    ? config.promptIterations
    : config.iterations;

  // 「自分のターン + 相手の返し」を読む。ログは評価に関与せず
  // クローンコストだけ増やすので空にする。
  const stopTurn = view.turn + (config.horizonTurns ?? 2);
  const base: GameState = { ...view, log: [] };
  if (config.finalistTurns)
    return raceFinalists(
      base,
      seat,
      rankedMoves,
      options,
      config,
      iterations,
      deadline,
    );
  const baseline = referenceBaseline(
    base,
    seat,
    options,
    stopTurn,
    config,
    deadline,
  );
  return raceRoot(
    newNode(),
    base,
    seat,
    stopTurn,
    rankedMoves,
    baseline,
    options,
    config,
    iterations,
    deadline,
  );
}
