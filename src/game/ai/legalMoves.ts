// ============================================================
// CPUの合法手列挙
// - 手番アクション: engineの可否判定関数を使って正確に列挙する
// - プロンプト解決: 全20種を網羅し、解決候補のGameActionを作る
// verify=true の候補は列挙が近似のため、採用前にクローンへの
// 試行適用 (tryAction) で最終確認する。verifyなしの候補は
// engineの検証と同条件で列挙しており、そのまま適用できる。
// ============================================================
import { cardNames } from "../../data/loader";
import { applyGameAction, type GameAction } from "../actions";
import type { CardFilter } from "../effects";
import type {
  GameState,
  HolomenStack,
  PlayerId,
  PlayerState,
  Prompt,
  StagePosition,
} from "../types";
import {
  canBatonTouch,
  availableArts,
  legalArtTargets,
  canBloom,
  canPlaySupport,
  canUseOshiSkill,
  cardOf,
  mulliganRequired,
  cardMatchesFilter,
  cheerAssignCandidates,
  effectPickCardSelectionError,
  findStackById,
  hasNoSwitch,
  stackColors,
  stageCount,
  effectTargetEntries,
  usableArts,
  usableGiftAbilities,
} from "../engine";
import { shuffledBy } from "./types";
import { masterCardChoices } from "./masterPicks";

export interface CandidateMove {
  action: GameAction;
  /** 列挙が近似のため、採用前にクローン検証が必要な候補 */
  verify?: boolean;
}

/** 現在行動すべき席 (プロンプト所有者、なければ手番プレイヤー) */
export function activeSeatOf(s: GameState): PlayerId | null {
  if (s.phase === "finished") return null;
  const prompt = s.prompts[0];
  if (prompt) return prompt.player;
  if (s.phase !== "playing") return null;
  return s.turnPlayer;
}

/** クローンに適用して合法かどうかだけを確かめる (元状態は変更しない) */
export function tryAction(
  s: GameState,
  seat: PlayerId,
  action: GameAction,
): boolean {
  try {
    // 合法性確認は結果を捨てる仮想適用なので、実対局の乱数を消費しない。
    applyGameAction(s, seat, action, () => 0.5);
    return true;
  } catch {
    return false;
  }
}

function stagePositions(p: PlayerState): StagePosition[] {
  const list: StagePosition[] = [];
  if (p.center) list.push("center");
  if (p.collab) list.push("collab");
  p.back.forEach((_, i) => list.push({ back: i }));
  return list;
}

/**
 * エールを cost 枚支払う選び方を、**中身が違うものだけ**列挙する。
 * 同じカードが複数付いていても選び分ける意味は無いので、カードIDの
 * 組合せで重複を潰し、CPUの分岐数を必要最小限に保つ。
 */
function distinctYellPayments(
  s: GameState,
  yells: string[],
  cost: number,
): string[][] {
  if (cost <= 0 || cost > yells.length) return [];
  const out: string[][] = [];
  const seen = new Set<string>();
  const pick = (start: number, chosen: string[]): void => {
    if (chosen.length === cost) {
      const key = chosen
        .map((u) => cardOf(s, u).id)
        .sort()
        .join("|");
      if (!seen.has(key)) {
        seen.add(key);
        out.push([...chosen]);
      }
      return;
    }
    for (let i = start; i <= yells.length - (cost - chosen.length); i++) {
      chosen.push(yells[i]!);
      pick(i + 1, chosen);
      chosen.pop();
    }
  };
  pick(0, []);
  return out;
}

// ------------------------------------------------------------
// 手番アクション (プロンプトなし・自分のターン)
// ------------------------------------------------------------

export function enumerateTurnActions(
  s: GameState,
  seat: PlayerId,
  tacticalActions = false,
): CandidateMove[] {
  if (
    s.phase !== "playing" ||
    s.turnPlayer !== seat ||
    s.prompts.length > 0 ||
    (s.step !== "main" && s.step !== "performance")
  )
    return [];
  const moves: CandidateMove[] = [];
  const p = s.players[seat];

  if (s.step === "main") {
    // 手札のDebut/Spotをステージに出す
    if (stageCount(p) < 6)
      for (const uid of p.hand) {
        const c = cardOf(s, uid);
        if (
          c.cardType === "holomen" &&
          (c.bloomLevel === "Debut" || c.bloomLevel === "Spot")
        )
          moves.push({ action: { type: "playHolomen", handUid: uid } });
      }

    // Bloom (手札の1st/2nd × ステージ各スタック)
    for (const uid of p.hand) {
      const c = cardOf(s, uid);
      if (
        c.cardType !== "holomen" ||
        (c.bloomLevel !== "1st" && c.bloomLevel !== "2nd")
      )
        continue;
      for (const pos of stagePositions(p))
        if (canBloom(s, uid, pos).ok)
          moves.push({ action: { type: "bloom", handUid: uid, pos } });
    }

    // コラボ (hasNoSwitch等の内部条件はverifyで確認)
    if (!p.usedCollabThisTurn && !p.collab && p.deck.length > 0)
      p.back.forEach((st, backIndex) => {
        if (!st.resting)
          moves.push({ action: { type: "collab", backIndex }, verify: true });
      });

    // バトンタッチ。どのエールをアーカイブするかでセンターに残る色が変わり、
    // 交代後のアーツの支払い可否まで変わるので、支払い方ごとに列挙する。
    p.back.forEach((_, backIndex) => {
      const check = canBatonTouch(s, backIndex);
      if (!check.ok) return;
      const payments = distinctYellPayments(
        s,
        p.center?.yells ?? [],
        check.cost,
      );
      if (payments.length <= 1) {
        // 選択の余地が無ければエンジンの既定 (先頭から) に任せる
        moves.push({ action: { type: "batonTouch", backIndex } });
        return;
      }
      for (const yellUids of payments)
        moves.push({ action: { type: "batonTouch", backIndex, yellUids } });
    });

    // サポート使用 (付与型は付け先ごとに列挙)
    for (const uid of p.hand) {
      const c = cardOf(s, uid);
      if (c.cardType !== "support" || !canPlaySupport(s, uid).ok) continue;
      const attaching =
        c.supportType === "ツール" ||
        c.supportType === "マスコット" ||
        c.supportType === "ファン";
      if (attaching) {
        for (const pos of stagePositions(p))
          moves.push({
            action: { type: "playSupport", handUid: uid, pos },
            verify: true,
          });
      } else {
        // 「状態を変えられないサポートは使えない」等の残り条件をverifyで確認
        moves.push({
          action: { type: "playSupport", handUid: uid },
          verify: true,
        });
      }
    }

    // 推しスキル
    for (const sp of [false, true] as const)
      if (canUseOshiSkill(s, sp).ok)
        moves.push({ action: { type: "useOshiSkill", sp } });

    // 起動型ギフト能力
    for (const ref of usableGiftAbilities(s, seat))
      moves.push({
        action: {
          type: "useGiftAbility",
          stackId: ref.stackId,
          index: ref.index,
          ...(ref.supportUid !== undefined
            ? { supportUid: ref.supportUid }
            : {}),
          ...(ref.archiveUid !== undefined
            ? { archiveUid: ref.archiveUid }
            : {}),
        },
      });

    moves.push({ action: { type: "goPerformance" } });
    // パフォーマンス開始時能力はどちらの操作でも発動し、移行後なら攻撃を見送ることもできる。
    if (!tacticalActions) moves.push({ action: { type: "endTurn" } });
  }

  if (s.step === "performance") {
    const opp = s.players[seat === 0 ? 1 : 0];
    for (const fromPos of ["center", "collab"] as const) {
      const usable = usableArts(s, fromPos);
      // 対象制限 (挑発/バック対象拡張/センター限定) はverifyで確認
      for (const artIndex of usable) {
        const source = p[fromPos]!;
        const targets = tacticalActions
          ? legalArtTargets(
              s,
              seat,
              source,
              availableArts(s, source)[artIndex],
            ).map((entry) => entry.pos)
          : stagePositions(opp);
        for (const targetPos of targets)
          moves.push({
            action: { type: "useArts", fromPos, artIndex, targetPos },
            verify: !tacticalActions,
          });
      }
    }
    moves.push({ action: { type: "endTurn" } });
  }

  return moves;
}

// ------------------------------------------------------------
// プロンプト解決候補
// ------------------------------------------------------------

/** k枚選ぶ代表的な組合せを作る (先頭k・ランダム数個。重複は除去) */
function pickSamples(
  eligible: readonly string[],
  min: number,
  max: number,
  rng: () => number,
  preserveOrder = false,
): string[][] {
  const kMin = Math.max(0, Math.min(min, eligible.length));
  const kMax = Math.max(kMin, Math.min(max, eligible.length));
  const seen = new Set<string>();
  const results: string[][] = [];
  const push = (uids: string[]) => {
    const key = (preserveOrder ? uids : [...uids].sort()).join(",");
    if (seen.has(key)) return;
    seen.add(key);
    results.push(uids);
  };
  push(eligible.slice(0, kMin));
  push(eligible.slice(0, kMax));
  for (let attempt = 0; attempt < 6; attempt++) {
    const k = kMin + Math.floor(rng() * (kMax - kMin + 1));
    push(shuffledBy(eligible, rng).slice(0, k));
  }
  return results;
}

/** 同じタグを共有するk枚の組合せ (「同じタグを持つホロメンX枚」用) */
function sameTagSamples(
  s: GameState,
  eligible: readonly string[],
  count: number,
  rng: () => number,
): string[][] {
  const byTag = new Map<string, string[]>();
  for (const uid of eligible) {
    const c = cardOf(s, uid);
    const tags = "tags" in c ? c.tags : [];
    for (const tag of tags) {
      const list = byTag.get(tag) ?? [];
      list.push(uid);
      byTag.set(tag, list);
    }
  }
  const results: string[][] = [];
  for (const members of byTag.values())
    if (members.length >= count) {
      results.push(members.slice(0, count));
      results.push(shuffledBy(members, rng).slice(0, count));
    }
  return results;
}

function effectTargetCandidates(
  s: GameState,
  prompt: Extract<Prompt, { type: "effectTarget" }>,
): CandidateMove[] {
  const chosenIds = new Set(prompt.chosen.map((c) => c.stackId));
  const chosenColors = prompt.distinctColors
    ? prompt.chosen.flatMap((c) => {
        const entry = findStackById(s, c.stackId);
        return entry ? stackColors(s, entry.stack) : [];
      })
    : [];
  return effectTargetEntries(s, prompt)
    .filter(
      (entry) => prompt.damageAllocation || !chosenIds.has(entry.stack.id),
    )
    .filter(
      (entry) =>
        !prompt.distinctColors ||
        !stackColors(s, entry.stack).some((c) => chosenColors.includes(c)),
    )
    .map((entry) => ({
      action: {
        type: "resolveEffectTarget",
        targetPlayer: entry.player,
        pos: entry.pos,
      },
    }));
}

/** pickGroups / sameNameGroups 条件を満たす合法な組合せを1件構築する。 */
function findGroupPick(
  s: GameState,
  seat: PlayerId,
  eligible: readonly string[],
  groups: readonly { filter: CardFilter; max: number }[],
  targetCount: number,
  sameNameGroups: readonly number[] | undefined,
  distinctPick: boolean,
): string[] | null {
  if (targetCount === 0) return [];
  if (eligible.length < targetCount) return null;
  const maxTotal = groups.reduce((sum, g) => sum + g.max, 0);
  if (targetCount > maxTotal) return null;
  const matchingGroups = eligible.map((uid) =>
    groups.flatMap((group, index) =>
      cardMatchesFilter(s, seat, uid, group.filter) ? [index] : [],
    ),
  );
  const counts = new Array<number>(groups.length).fill(0);
  const chosen: string[] = [];
  const usedNames = new Set<string>();
  let steps = 0;
  const STEP_LIMIT = 4000;

  const rec = (
    idx: number,
    commonNames: string[] | null,
  ): boolean => {
    if (chosen.length === targetCount) return true;
    if (idx >= eligible.length || chosen.length + (eligible.length - idx) < targetCount)
      return false;
    if (++steps > STEP_LIMIT) return false;

    const uid = eligible[idx]!;
    const card = cardOf(s, uid);
    if (!distinctPick || !usedNames.has(card.name)) {
      for (const g of matchingGroups[idx]!) {
        if (counts[g]! >= groups[g]!.max) continue;
        let nextCommon = commonNames;
        if (sameNameGroups?.includes(g)) {
          const names = cardNames(card);
          nextCommon =
            commonNames === null
              ? names
              : commonNames.filter((n) => names.includes(n));
          if (nextCommon.length === 0) continue;
        }
        counts[g]!++;
        chosen.push(uid);
        if (distinctPick) usedNames.add(card.name);
        if (rec(idx + 1, nextCommon)) return true;
        if (distinctPick) usedNames.delete(card.name);
        chosen.pop();
        counts[g]!--;
      }
    }
    return rec(idx + 1, commonNames);
  };

  return rec(0, null) ? [...chosen] : null;
}

/** cheerTargetGroups の各枠に順に適合するエールの組合せを1件構築する。 */
function findOrderedCheerGroupPick(
  s: GameState,
  seat: PlayerId,
  prompt: Extract<Prompt, { type: "effectPickCard" }>,
  eligible: readonly string[],
  targetCount: number,
): string[] | null {
  const groups = prompt.cheerTargetGroups;
  if (!groups || targetCount === 0) return targetCount === 0 ? [] : null;
  if (groups.length < targetCount || eligible.length < targetCount) return null;
  const chosen: string[] = [];
  const used = new Set<string>();
  const rec = (slot: number): boolean => {
    if (slot === targetCount)
      return effectPickCardSelectionError(s, seat, prompt, chosen) === null;
    const filter = groups[slot];
    for (const uid of eligible) {
      if (used.has(uid)) continue;
      if (
        cheerAssignCandidates(s, {
          type: "cheerAssign",
          player: seat,
          yellUid: uid,
          reason: "effect",
          ctx: prompt.ctx,
          filter,
          targetPlayer: prompt.cheerTargetPlayer,
        }).length === 0
      )
        continue;
      used.add(uid);
      chosen.push(uid);
      if (rec(slot + 1)) return true;
      chosen.pop();
      used.delete(uid);
    }
    return false;
  };
  return rec(0) ? [...chosen] : null;
}

/** dest==="cheerAssign" で移動制約 (requireYellTransfer / sameTarget / perTargetMax / distinctCheerTargets) を満たす選択を1件構築する。 */
function findValidCheerAssignPick(
  s: GameState,
  seat: PlayerId,
  prompt: Extract<Prompt, { type: "effectPickCard" }>,
  order: readonly string[],
  targetCount: number,
): string[] | null {
  if (targetCount === 0)
    return effectPickCardSelectionError(s, seat, prompt, []) === null
      ? []
      : null;
  if (order.length < targetCount) return null;
  const owner = s.players[prompt.yellOwner ?? seat];
  const originByUid = new Map<string, number>();
  if (prompt.from === "stageYells") {
    for (const { st } of stacksOf(owner))
      for (const u of st.yells) originByUid.set(u, st.id);
  }
  const canTransfer = (uid: string) => {
    const originId = originByUid.get(uid);
    const cands = cheerAssignCandidates(s, {
      type: "cheerAssign",
      player: seat,
      yellUid: uid,
      reason: "effect",
      ctx: prompt.ctx,
      filter: prompt.targetFilter,
      targetPlayer: prompt.cheerTargetPlayer,
    });
    return originId === undefined
      ? cands.length > 0
      : cands.some(({ stack }) => stack.id !== originId);
  };
  const prioritized = prompt.requireYellTransfer
    ? [...order.filter(canTransfer), ...order.filter((u) => !canTransfer(u))]
    : [...order];
  const chosen: string[] = [];
  let attempts = 0;
  const rec = (start: number): boolean => {
    if (attempts > 256) return false;
    if (chosen.length === targetCount) {
      attempts++;
      return effectPickCardSelectionError(s, seat, prompt, chosen) === null;
    }
    if (prioritized.length - start < targetCount - chosen.length) return false;
    for (let i = start; i < prioritized.length; i++) {
      chosen.push(prioritized[i]!);
      if (rec(i + 1)) return true;
      chosen.pop();
    }
    return false;
  };
  return rec(0) ? [...chosen] : null;
}

function effectPickCandidates(
  s: GameState,
  seat: PlayerId,
  prompt: Extract<Prompt, { type: "effectPickCard" }>,
  rng: () => number,
): CandidateMove[] {
  const eligible = prompt.uids.filter(
    (uid) =>
      !prompt.pickFilter || cardMatchesFilter(s, seat, uid, prompt.pickFilter),
  );
  const dedupeByName = (list: readonly string[]): string[] => {
    const names = new Set<string>();
    return list.filter((uid) => {
      const name = cardOf(s, uid).name;
      if (names.has(name)) return false;
      names.add(name);
      return true;
    });
  };
  const samplePool = prompt.pickFilter?.distinctPick
    ? dedupeByName(eligible)
    : eligible;
  const min = prompt.zeroOrMin !== undefined ? 0 : prompt.pickMin;
  const maxPick =
    prompt.dest === "stage"
      ? Math.min(prompt.pickMax, Math.max(0, 6 - stageCount(s.players[seat])))
      : prompt.pickMax;
  const preserveOrder = !!(
    prompt.orderMatters ||
    prompt.orderOnly ||
    prompt.cheerTargetGroups
  );
  const selections = pickSamples(
    samplePool,
    min,
    maxPick,
    rng,
    preserveOrder,
  ).filter(
    (uids) =>
      prompt.zeroOrMin === undefined ||
      uids.length === 0 ||
      uids.length >= prompt.zeroOrMin,
  );
  // distinctPick でも同名別カード (Debut と 1st/2nd など) を選べるよう、シャッフル順の重複除去も混ぜる
  if (prompt.pickFilter?.distinctPick && samplePool.length < eligible.length) {
    const altPool = dedupeByName(shuffledBy(eligible, rng));
    for (const sample of pickSamples(
      altPool,
      min,
      maxPick,
      rng,
      preserveOrder,
    )) {
      if (
        prompt.zeroOrMin === undefined ||
        sample.length === 0 ||
        sample.length >= prompt.zeroOrMin
      )
        selections.push(sample);
    }
  }
  if (prompt.pickGroups) {
    const reqMin = prompt.zeroOrMin ?? prompt.pickMin;
    const maxTarget = Math.min(maxPick, eligible.length);
    for (const order of [eligible, shuffledBy(eligible, rng)]) {
      for (let k = maxTarget; k >= reqMin; k--) {
        const picked = findGroupPick(
          s,
          seat,
          order,
          prompt.pickGroups,
          k,
          prompt.sameNameGroups,
          !!prompt.pickFilter?.distinctPick,
        );
        if (picked) {
          selections.push(picked);
          break;
        }
      }
    }
  }
  if (prompt.uidPickGroups) {
    const reqMin = prompt.zeroOrMin ?? prompt.pickMin;
    const groups = prompt.uidPickGroups;
    const groupSets = groups.map((g) => new Set(g.uids));
    // グループに属するUIDを先頭に並べて、制約のある選択を優先探索する
    const constrained = eligible.filter((u) =>
      groupSets.some((set) => set.has(u)),
    );
    const unconstrained = eligible.filter(
      (u) => !groupSets.some((set) => set.has(u)),
    );
    const ordered = [...constrained, ...unconstrained];
    const memberships = ordered.map((u) =>
      groupSets.reduce<number[]>((acc, set, gi) => {
        if (set.has(u)) acc.push(gi);
        return acc;
      }, []),
    );
    const names = ordered.map((u) => cardOf(s, u).name);
    // suffix[idx][gi] = ordered[idx..] のうちグループ gi に属する枚数
    const suffix: number[][] = Array.from(
      { length: ordered.length + 1 },
      () => groups.map(() => 0),
    );
    for (let i = ordered.length - 1; i >= 0; i--) {
      for (let gi = 0; gi < groups.length; gi++)
        suffix[i]![gi] = suffix[i + 1]![gi]!;
      for (const gi of memberships[i]!) suffix[i]![gi]++;
    }
    const distinct = !!prompt.pickFilter?.distinctPick;
    const groupCounts = groups.map(() => 0);
    const chosen: string[] = [];
    const chosenNames = new Set<string>();
    let nodes = 0;
    let found: string[] | null = null;
    const search = (idx: number): boolean => {
      if (nodes++ > 4000) return false;
      if (
        chosen.length >= reqMin &&
        chosen.length <= maxPick &&
        groups.every((g, gi) => groupCounts[gi]! >= g.pickMin) &&
        effectPickCardSelectionError(s, seat, prompt, chosen) === null
      ) {
        found = [...chosen];
        return true;
      }
      if (idx >= ordered.length || chosen.length >= maxPick) return false;
      if (chosen.length + (ordered.length - idx) < reqMin) return false;
      for (let gi = 0; gi < groups.length; gi++) {
        if (groupCounts[gi]! + suffix[idx]![gi]! < groups[gi]!.pickMin)
          return false;
      }
      const uid = ordered[idx]!;
      const name = names[idx]!;
      const mem = memberships[idx]!;
      const canInclude =
        (!distinct || !chosenNames.has(name)) &&
        mem.every((gi) => groupCounts[gi]! < groups[gi]!.pickMax);
      if (canInclude) {
        chosen.push(uid);
        if (distinct) chosenNames.add(name);
        for (const gi of mem) groupCounts[gi]++;
        if (search(idx + 1)) return true;
        for (const gi of mem) groupCounts[gi]--;
        if (distinct) chosenNames.delete(name);
        chosen.pop();
      }
      return search(idx + 1);
    };
    search(0);
    if (found) selections.push(found);
  }
  if (prompt.dest === "cheerAssign" && prompt.cheerTargetGroups) {
    const reqMin = prompt.zeroOrMin ?? prompt.pickMin;
    const maxTarget = Math.min(
      maxPick,
      eligible.length,
      prompt.cheerTargetGroups.length,
    );
    for (const order of [eligible, shuffledBy(eligible, rng)]) {
      for (let k = maxTarget; k >= reqMin; k--) {
        const picked = findOrderedCheerGroupPick(s, seat, prompt, order, k);
        if (picked) {
          selections.push(picked);
          break;
        }
      }
    }
  } else if (
    prompt.dest === "cheerAssign" &&
    (prompt.requireYellTransfer ||
      prompt.sameTarget ||
      prompt.perTargetMax !== undefined ||
      prompt.distinctCheerTargets)
  ) {
    const reqMin = prompt.zeroOrMin ?? prompt.pickMin;
    const maxTarget = Math.min(maxPick, eligible.length);
    for (const order of [eligible, shuffledBy(eligible, rng)]) {
      for (let k = maxTarget; k >= reqMin; k--) {
        const picked = findValidCheerAssignPick(s, seat, prompt, order, k);
        if (picked) {
          selections.push(picked);
          break;
        }
      }
    }
  }
  // グループ割当・同名制約はverify (クローン試行) が最終判定する
  return selections.map((uids) => ({
    action: { type: "resolveEffectPickCard", uids },
    verify: true,
  }));
}

function stacksOf(p: PlayerState): { pos: StagePosition; st: HolomenStack }[] {
  const list: { pos: StagePosition; st: HolomenStack }[] = [];
  if (p.center) list.push({ pos: "center", st: p.center });
  if (p.collab) list.push({ pos: "collab", st: p.collab });
  p.back.forEach((st, i) => list.push({ pos: { back: i }, st }));
  return list;
}

export function promptCandidates(
  s: GameState,
  seat: PlayerId,
  rng: () => number,
): CandidateMove[] {
  const prompt = s.prompts[0];
  if (!prompt || prompt.player !== seat) return [];
  const p = s.players[seat];
  switch (prompt.type) {
    case "mulliganChoice":
      return [
        ...(!mulliganRequired(s, seat)
          ? [{ action: { type: "resolveMulligan" as const, redraw: false } }]
          : []),
        { action: { type: "resolveMulligan", redraw: true } },
      ];
    case "liveStart":
      return [{ action: { type: "resolveLiveStart" } }];
    case "setupReveal":
      return [{ action: { type: "resolveSetupReveal" } }];
    case "animationDelay":
      return [{ action: { type: "resolveAnimationDelay" } }];
    case "placeCenter":
      return p.hand
        .filter((uid) => {
          const c = cardOf(s, uid);
          return c.cardType === "holomen" && c.bloomLevel === "Debut";
        })
        .map((uid) => ({
          action: { type: "resolvePlaceCenter", handUid: uid },
        }));
    case "placeBack": {
      const moves: CandidateMove[] = [];
      if (stageCount(p) < 6)
        for (const uid of p.hand) {
          const c = cardOf(s, uid);
          if (
            c.cardType === "holomen" &&
            (c.bloomLevel === "Debut" || c.bloomLevel === "Spot")
          )
            moves.push({
              action: { type: "resolvePlaceBackOne", handUid: uid },
            });
        }
      moves.push({ action: { type: "resolvePlaceBackDone" } });
      return moves;
    }
    case "mulliganPenalty":
      return pickSamples(p.hand, prompt.count, prompt.count, rng).map(
        (uids) => ({ action: { type: "resolveMulliganPenalty", uids } }),
      );
    case "cheerAssign":
      return cheerAssignCandidates(s, prompt).map(({ pos }) => ({
        action: { type: "resolveCheerAssign", pos },
      }));
    case "chooseCenter": {
      const hasActive = p.back.some((b) => !b.resting && !hasNoSwitch(s, b));
      return p.back
        .map((b, backIndex) => ({ b, backIndex }))
        .filter(({ b }) => !hasNoSwitch(s, b) && (!hasActive || !b.resting))
        .map(({ backIndex }) => ({
          action: { type: "resolveChooseCenter", backIndex },
        }));
    }
    case "ruleAbilityChoice":
      return prompt.choices.map((choice) => ({
        action: { type: "resolveRuleAbilityChoice", id: choice.id },
      }));
    case "ruleDownChoice":
      return prompt.choices.map((choice) => ({
        action: { type: "resolveRuleDownChoice", stackId: choice.stackId },
      }));
    case "triggerAbilityChoice":
      return prompt.abilities.map((ability) => ({
        action: { type: "resolveTriggerAbilityChoice", id: ability.id },
      }));
    case "damageReplacementChoice":
      return prompt.choices.map((choice) => ({
        action: { type: "resolveDamageReplacementChoice", id: choice.id },
      }));
    case "effectTarget":
      return effectTargetCandidates(s, prompt);
    case "effectPickCard":
      return effectPickCandidates(s, seat, prompt, rng);
    case "effectArchiveHand": {
      const eligible = prompt.eligible ?? p.hand;
      const max = prompt.countMax ?? prompt.count;
      const selections = prompt.sameTag
        ? [
            ...sameTagSamples(s, eligible, prompt.count, rng),
            ...pickSamples(eligible, prompt.count, max, rng),
          ]
        : pickSamples(eligible, prompt.count, max, rng);
      return selections.map((uids) => ({
        action: { type: "resolveEffectArchiveHand", uids },
        verify: true,
      }));
    }
    case "effectAttach": {
      const exclude = prompt.excludeStackId;
      return stacksOf(p)
        .filter(({ st }) => exclude === undefined || st.id !== exclude)
        .map(({ pos }) => ({
          action: { type: "resolveEffectAttach", pos },
          // 名称制限/汎用フィルタはverifyで確認
          verify: true,
        }));
    }
    case "effectConfirm": {
      const moves: CandidateMove[] = [
        { action: { type: "resolveEffectConfirm", yes: true }, verify: true },
        { action: { type: "resolveEffectConfirm", yes: false } },
      ];
      return moves;
    }
    case "reactiveSkill":
      return [
        { action: { type: "resolveReactiveSkill", use: true } },
        { action: { type: "resolveReactiveSkill", use: false } },
      ];
    case "declareDice":
      return [1, 2, 3, 4, 5, 6].map((value) => ({
        action: { type: "resolveDeclareDice", value },
      }));
    case "jankenHand":
      return (["rock", "scissors", "paper"] as const).map((hand) => ({
        action: { type: "resolveJankenHand", hand },
      }));
    default: {
      // プロンプト追加時にここでコンパイルエラーにする
      const exhaustive: never = prompt;
      throw new Error(`未対応のプロンプトです: ${(exhaustive as Prompt).type}`);
    }
  }
}

/** 現局面でCPU席が取れる候補一覧 (プロンプト優先) */
export function enumerateCandidates(
  s: GameState,
  seat: PlayerId,
  rng: () => number,
  tacticalPicks = false,
  tacticalActions = tacticalPicks,
): CandidateMove[] {
  const prompt = s.prompts[0];
  if (!prompt) return enumerateTurnActions(s, seat, tacticalActions);
  const moves = promptCandidates(s, seat, rng);
  if (
    tacticalPicks &&
    prompt.player === seat &&
    (prompt.type === "effectPickCard" || prompt.type === "effectArchiveHand")
  )
    return masterCardChoices(s, seat, prompt, moves);
  return moves;
}
