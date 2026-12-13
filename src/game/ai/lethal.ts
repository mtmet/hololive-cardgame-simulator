// ============================================================
// 確定リーサルソルバー
// パフォーマンスステップの「センター/コラボから各1回」のアーツ列を
// 深さ2まで全列挙する。サイコロ等の上振れは数えず、防御側の公開軽減は
// 最大限使われる前提にするため、返すのは保守的な確定勝ち筋だけとなる。
// ============================================================
import type { OshiCard } from "../../data/types";
import { applyGameAction, type GameAction } from "../actions";
import { parseOshiReactive, type Op } from "../effects";
import {
  artBonusOf,
  availableArts,
  cardOf,
  damageTakenDeltaOf,
  effectiveMaxHp,
  evalCond,
  getStack,
  giftOf,
  isArtImmune,
  isDamageImmune,
  passiveOf,
  stackBloomLevels,
  stackColors,
  stackMatchesFilter,
  topCard,
  turnEffectActive,
} from "../engine";
import type {
  GameState,
  HolomenStack,
  PlayerId,
  StagePosition,
} from "../types";
import { enumerateTurnActions } from "./legalMoves";

const MAX_ATTACKS = 2;

function other(seat: PlayerId): PlayerId {
  return (1 - seat) as PlayerId;
}

function posKey(pos: StagePosition): string {
  return typeof pos === "string" ? pos : `back:${pos.back}`;
}

function stageEntries(s: GameState, seat: PlayerId) {
  const p = s.players[seat];
  const entries: { pos: StagePosition; stack: HolomenStack }[] = [];
  if (p.center) entries.push({ pos: "center", stack: p.center });
  if (p.collab) entries.push({ pos: "collab", stack: p.collab });
  p.back.forEach((stack, back) => entries.push({ pos: { back }, stack }));
  return entries;
}

/** 公開情報から分かる、1回のアーツが必ず与える最小ダメージ。 */
export function minimumGuaranteedArtDamage(
  s: GameState,
  seat: PlayerId,
  action: Extract<GameAction, { type: "useArts" }>,
): number {
  const attacker = getStack(s.players[seat], action.fromPos);
  const targetEntry = stageEntries(s, other(seat)).find(
    (entry) => posKey(entry.pos) === posKey(action.targetPos),
  );
  if (!attacker || !targetEntry) return 0;
  const art = availableArts(s, attacker)[action.artIndex];
  if (!art) return 0;

  // 印刷された基本打点と特攻だけを加点する。常時アーツ加算も、アーツ効果が
  // 先にエール/付与カードを動かして値を失わせる可能性があるため数えない。
  // 説明中のサイコロや条件分岐で加わる打点も一切足さない一方、マイナス変動
  // (160± の「このアーツ-100」等) は最悪値として必ず差し引く。
  let damage = parseInt(art.power, 10) || 0;
  let sawNegativeMod = false;
  for (const match of art.description.matchAll(/このアーツ-(\d+)/g)) {
    damage -= parseInt(match[1], 10);
    sawNegativeMod = true;
  }
  if (art.power.includes("±") && !sawNegativeMod) return 0;
  const targetColors = stackColors(s, targetEntry.stack);
  if (
    art.special_attack.target &&
    targetColors.includes(art.special_attack.target)
  )
    damage += parseInt(art.special_attack.power ?? "0", 10) || 0;
  const targetGift = giftOf(topCard(s, targetEntry.stack));
  if (targetGift.immuneFromBuzz && topCard(s, attacker).buzz) return 0;
  const immunity = targetGift.noArtDamageAtLeast;
  const source = { pos: action.fromPos, stack: attacker };
  const attackerBonus = artBonusOf(s, attacker);
  if (
    immunity &&
    evalCond(
      s,
      {
        player: other(seat),
        sourceStackId: targetEntry.stack.id,
        rest: [],
        label: "",
      },
      immunity.cond,
    )
  ) {
    // 防御側は数値軽減より先に閾値無効を適用できる。本文で変動する打点も確定勝ちに使わない。
    let beforeReductions =
      damage +
      Math.max(0, attackerBonus) +
      damageTakenDeltaOf(s, targetEntry, {
        art: true,
        noReduce: true,
        source,
      }) +
      Math.max(0, targetGift.artDamageTaken ?? 0);
    for (const mod of s.turnModifiers) {
      if (
        mod.stackId === attacker.id &&
        mod.specialAttack &&
        turnEffectActive(s, mod) &&
        targetColors.includes(mod.specialAttack.color)
      )
        beforeReductions += mod.specialAttack.value;
    }
    if (
      (beforeReductions >= immunity.n &&
        beforeReductions <= (immunity.max ?? Infinity)) ||
      art.power.includes("+") ||
      art.power.includes("±")
    )
      return 0;
  }
  damage += Math.min(0, attackerBonus);
  // 受けるダメージ修正は減少分だけを採用し、公開されている増加分には頼らない。
  damage += Math.min(
    0,
    damageTakenDeltaOf(s, targetEntry, {
      art: true,
      source,
    }),
  );
  damage += Math.min(0, targetGift.artDamageTaken ?? 0);

  // 公開されている「最初のアーツ軽減」とレベル限定軽減を反映する。
  for (const modifier of s.turnModifiers) {
    if (
      !turnEffectActive(s, modifier) ||
      modifier.stackId !== targetEntry.stack.id
    )
      continue;
    if (
      modifier.firstArtDamageReduce !== undefined &&
      (!modifier.firstArtDamagePos ||
        targetEntry.pos === modifier.firstArtDamagePos)
    )
      damage -= modifier.firstArtDamageReduce;
    if (
      modifier.artReduceFrom &&
      stackBloomLevels(s, attacker).includes(modifier.artReduceFrom.level)
    )
      damage -= modifier.artReduceFrom.value;
  }

  if (isDamageImmune(s, targetEntry) || isArtImmune(s, targetEntry)) return 0;

  // 装着カードの任意軽減は、条件が不成立かもしれなくても使用可能とみなす。
  for (const uid of targetEntry.stack.supports) {
    const card = cardOf(s, uid);
    if (card.cardType !== "support") continue;
    const passive = passiveOf(card);
    if (passive.noDamage) return 0;
    damage -= passive.damageReduce?.value ?? 0;
  }

  const defender = s.players[other(seat)];
  const oshi = cardOf(s, defender.oshiUid) as OshiCard;
  let reactiveReduce = 0;
  for (const skill of [oshi.oshiSkill, oshi.spOshiSkill]) {
    const reactive = parseOshiReactive(skill?.description);
    if (!reactive || reactive.when !== "damagedByOpp") continue;
    // 効果型・身代わり型の下限を一般に証明できないため確定打点を0とする。
    if (reactive.ops || reactive.redirect) return 0;
    reactiveReduce += reactive.reduce ?? 0;
  }
  damage -= reactiveReduce;

  // 盤面のサイコロ軽減は最良の目が出る前提。無効化の目があれば0。
  for (const { stack } of stageEntries(s, other(seat))) {
    const gift = giftOf(topCard(s, stack));
    if (gift.artImmuneAuras && gift.artImmuneAuras.length > 0) return 0;
    const reduce = gift.allyDamageDiceReduce;
    if (!reduce) continue;
    if (reduce.oddNegate) return 0;
    damage -= Math.max(reduce.oddReduce ?? 0, reduce.evenReduce ?? 0);
  }

  if (targetGift.noDamageSelf) return 0;
  return Math.max(0, damage);
}

/** 命令列から到達し得る最大の減るライフ軽減量を保守的に集計する。 */
function maxLifeLossReductionInOps(
  ops: readonly Op[],
  oshiName: string,
): number {
  const maxReduction = (branch: readonly Op[]) =>
    maxLifeLossReductionInOps(branch, oshiName);
  let total = 0;
  for (const op of ops) {
    if (op.t === "lifeLossMinus") total += op.n;
    else if (op.t === "if" || op.t === "ifElse") {
      const otherwise = op.t === "ifElse" ? op.else : [];
      // 推しの名前は攻撃列の途中でも変わらない。変動する条件は防御側に有利に見積もる。
      total +=
        op.cond.c === "oshiIs"
          ? maxReduction(op.cond.names.includes(oshiName) ? op.then : otherwise)
          : Math.max(maxReduction(op.then), maxReduction(otherwise));
    } else if (op.t === "optionalCost") total += maxReduction(op.then);
    else if (op.t === "chooseOps")
      total += Math.max(
        maxReduction(op.thenOps),
        maxReduction(op.elseOps ?? []),
      );
    else if (op.t === "dice")
      total += Math.max(
        0,
        ...op.branches.map((branch) => maxReduction(branch.ops)),
      );
  }
  return total;
}

const NON_DISRUPTIVE_POST_HIT_OPS = new Set<Op["t"]>([
  "lifeLossMinus",
  "draw",
  "setSource",
]);

/** 2発目以降の確定リーサルを覆し得る効果を含むか (回復・エール干渉・反撃等の保守判定)。 */
function hasDisruptivePostHitOp(ops: readonly Op[]): boolean {
  for (const op of ops) {
    if (NON_DISRUPTIVE_POST_HIT_OPS.has(op.t)) continue;
    if (op.t === "if" || op.t === "ifElse") {
      if (hasDisruptivePostHitOp(op.then)) return true;
      if (op.t === "ifElse" && hasDisruptivePostHitOp(op.else)) return true;
      continue;
    }
    if (op.t === "optionalCost") {
      if (hasDisruptivePostHitOp(op.then)) return true;
      continue;
    }
    if (op.t === "chooseOps") {
      if (hasDisruptivePostHitOp(op.thenOps)) return true;
      if (op.elseOps && hasDisruptivePostHitOp(op.elseOps)) return true;
      continue;
    }
    if (op.t === "dice") {
      if (op.branches.some((branch) => hasDisruptivePostHitOp(branch.ops)))
        return true;
      continue;
    }
    return true;
  }
  return false;
}

/** 非致死・非勝利の1発目の後に防御側誘発が盤面や2発目を変化させ得るか。 */
function hasPostHitDisruption(
  s: GameState,
  seat: PlayerId,
  target: AbstractTarget,
  allDefenderTargets: readonly AbstractTarget[],
  downed: boolean,
): boolean {
  const defenderId = other(seat);
  const defender = s.players[defenderId];
  if (downed) {
    const oshi = cardOf(s, defender.oshiUid) as OshiCard;
    for (const [skill, sp] of [
      [oshi.oshiSkill, false],
      [oshi.spOshiSkill, true],
    ] as const) {
      if (!skill) continue;
      if (sp ? defender.usedSpOshiSkill : defender.usedOshiSkillThisTurn)
        continue;
      const reactive = parseOshiReactive(skill.description);
      if (!reactive || reactive.when !== "downedOwn") continue;
      if (
        reactive.filter &&
        !stackMatchesFilter(s, target.stack, reactive.filter)
      )
        continue;
      if (hasDisruptivePostHitOp(reactive.ops)) return true;
    }
  }
  for (const holder of allDefenderTargets) {
    const posOk = (positions?: ("center" | "collab")[]) =>
      !positions ||
      (typeof holder.pos === "string" && positions.includes(holder.pos));
    const triggers = [
      ...giftOf(topCard(s, holder.stack)).triggers,
      ...holder.stack.supports.flatMap((uid) => {
        const card = cardOf(s, uid);
        return card.cardType === "support" ? passiveOf(card).triggers : [];
      }),
    ];
    for (const def of triggers) {
      if (def.selfTurnOnly) continue;
      if (!posOk(def.positions)) continue;
      if (def.event === "damaged" || def.event === "incomingDamage") {
        if (
          holder.stack.id === target.stack.id &&
          hasDisruptivePostHitOp(def.ops)
        )
          return true;
      } else if (def.event === "allyDamaged") {
        if (
          (!def.excludeSelf || holder.stack.id !== target.stack.id) &&
          hasDisruptivePostHitOp(def.ops)
        )
          return true;
      } else if (downed && def.event === "downed") {
        if (
          holder.stack.id === target.stack.id &&
          hasDisruptivePostHitOp(def.ops)
        )
          return true;
      } else if (downed && def.event === "allyDowned") {
        if (
          (!def.excludeSelf || holder.stack.id !== target.stack.id) &&
          (!def.subjectFilter ||
            stackMatchesFilter(s, target.stack, def.subjectFilter)) &&
          hasDisruptivePostHitOp(def.ops)
        )
          return true;
      }
    }
  }
  return false;
}

/** SPを温存した場合に失うライフと、このダウンにSPを使うことで守れる枚数。 */
function lifeLossOnDown(
  s: GameState,
  seat: PlayerId,
  target: AbstractTarget,
  allDefenderTargets: readonly AbstractTarget[],
): { lossWithoutSp: number; spSaving: number } {
  const defenderId = other(seat);
  const defender = s.players[defenderId];
  let reduction = 0;
  let spReduction = 0;

  const oshi = cardOf(s, defender.oshiUid) as OshiCard;
  for (const [skill, sp] of [
    [oshi.oshiSkill, false],
    [oshi.spOshiSkill, true],
  ] as const) {
    if (!skill) continue;
    if (sp ? defender.usedSpOshiSkill : defender.usedOshiSkillThisTurn)
      continue;
    const reactive = parseOshiReactive(skill.description);
    if (!reactive || reactive.when !== "downedOwn") continue;
    if (
      reactive.filter &&
      !stackMatchesFilter(s, target.stack, reactive.filter)
    )
      continue;
    const cut = maxLifeLossReductionInOps(reactive.ops, oshi.name);
    if (sp) spReduction = cut;
    else reduction += cut;
  }

  for (const holder of allDefenderTargets) {
    const posOk = (positions?: ("center" | "collab")[]) =>
      !positions ||
      (typeof holder.pos === "string" && positions.includes(holder.pos));
    const triggers = [
      ...giftOf(topCard(s, holder.stack)).triggers,
      ...holder.stack.supports.flatMap((uid) => {
        const card = cardOf(s, uid);
        return card.cardType === "support" ? passiveOf(card).triggers : [];
      }),
    ];
    for (const def of triggers) {
      if (def.selfTurnOnly) continue;
      if (!posOk(def.positions)) continue;
      if (def.event === "downed") {
        if (holder.stack.id !== target.stack.id) continue;
      } else if (def.event === "allyDowned") {
        if (def.excludeSelf && holder.stack.id === target.stack.id) continue;
        if (
          def.subjectFilter &&
          !stackMatchesFilter(s, target.stack, def.subjectFilter)
        )
          continue;
      } else {
        continue;
      }
      reduction += maxLifeLossReductionInOps(def.ops, oshi.name);
    }
  }

  const base = topCard(s, target.stack).lifeOnDown;
  const lossWithoutSp = Math.max(0, base - reduction);
  return { lossWithoutSp, spSaving: Math.min(lossWithoutSp, spReduction) };
}

interface AbstractTarget {
  pos: StagePosition;
  stack: HolomenStack;
  remainingHp: number;
}

interface SearchState {
  targets: AbstractTarget[];
  lifeWithoutSp: number;
  usedSources: Set<"center" | "collab">;
  bestSpSaving: number;
}

/**
 * このターンにアーツだけで確実に勝てる列を返す。mainでは
 * goPerformanceを適用して即座にperformanceへ入れる時だけ、その操作を先頭に置く。
 */
export function findLethalPlan(
  state: GameState,
  seat: PlayerId,
): GameAction[] | null {
  if (
    state.phase !== "playing" ||
    state.turnPlayer !== seat ||
    state.prompts.length > 0
  )
    return null;

  let s = state;
  const prefix: GameAction[] = [];
  if (s.step === "main") {
    const goPerformance: GameAction = { type: "goPerformance" };
    // 乱数や非公開領域の仮配置に依存するパフォーマンス開始時能力からは確定リーサルを作らない。
    const strippedUidToCard = { ...s.uidToCard };
    for (const uid of Object.keys(strippedUidToCard))
      if (uid.startsWith("hidden:")) delete strippedUidToCard[uid];
    const noRandom = (): never => {
      throw new Error("乱数に依存する手順");
    };
    try {
      s = applyGameAction(
        { ...s, uidToCard: strippedUidToCard },
        seat,
        goPerformance,
        noRandom,
      );
    } catch {
      return null;
    }
    if (s.phase === "finished")
      return s.winner === seat ? [goPerformance] : null;
    if (s.step !== "performance" || s.prompts.length > 0) return null;
    prefix.push(goPerformance);
  }
  if (s.step !== "performance") return null;

  const initial: SearchState = {
    targets: stageEntries(s, other(seat)).map(({ pos, stack }) => ({
      pos,
      stack,
      remainingHp: Math.max(0, effectiveMaxHp(s, stack) - stack.damage),
    })),
    lifeWithoutSp: s.players[other(seat)].life.length,
    usedSources: new Set(),
    bestSpSaving: 0,
  };

  // tacticalActions=true で usableArts + legalArtTargets を検証し、
  // 相手非公開領域を参照するアーツ効果を実行せずに合法攻撃だけを列挙する。
  const attacks = enumerateTurnActions(s, seat, true)
    .map((candidate) => candidate.action)
    .filter(
      (action): action is Extract<GameAction, { type: "useArts" }> =>
        action.type === "useArts",
    );

  const dfs = (current: SearchState, depth: number): GameAction[] | null => {
    if (depth >= MAX_ATTACKS) return null;
    for (const action of attacks) {
      if (current.usedSources.has(action.fromPos)) continue;
      const targetIndex = current.targets.findIndex(
        (target) => posKey(target.pos) === posKey(action.targetPos),
      );
      if (targetIndex < 0) continue;
      const damage = minimumGuaranteedArtDamage(s, seat, action);
      if (damage <= 0) continue;

      const nextTargets = current.targets.map((target) => ({ ...target }));
      const target = nextTargets[targetIndex];
      target.remainingHp -= damage;
      const usedSources = new Set(current.usedSources).add(action.fromPos);
      if (target.remainingHp <= 0) {
        const { lossWithoutSp, spSaving } = lifeLossOnDown(
          s,
          seat,
          target,
          current.targets,
        );
        const lifeWithoutSp = current.lifeWithoutSp - lossWithoutSp;
        // 防御側は、一連のダウンのうち最も多くライフを守れる1回にSPを使える。
        const bestSpSaving = Math.max(current.bestSpSaving, spSaving);
        nextTargets.splice(targetIndex, 1);
        if (lifeWithoutSp + bestSpSaving <= 0 || nextTargets.length === 0)
          return [action];
        // センターダウン後は相手がバックから新センターを選ぶため、その先の
        // 具体的なtargetPosを確定できない。次の決定時に再探索する。
        if (target.pos === "center") continue;
        // 非勝利ダウンで防御側の妨害/回復誘発が割り込むなら2発目を確定とみなさない。
        if (hasPostHitDisruption(s, seat, target, current.targets, true))
          continue;
        const tail = dfs(
          {
            targets: nextTargets,
            lifeWithoutSp,
            usedSources,
            bestSpSaving,
          },
          depth + 1,
        );
        if (tail) return [action, ...tail];
      } else {
        // 被弾時誘発(回復・エール戻し・反撃等)がある対象への2発目は確定とみなさない。
        if (hasPostHitDisruption(s, seat, target, current.targets, false))
          continue;
        const tail = dfs(
          {
            ...current,
            targets: nextTargets,
            usedSources,
          },
          depth + 1,
        );
        if (tail) return [action, ...tail];
      }
    }
    return null;
  };

  const plan = dfs(initial, 0);
  return plan ? [...prefix, ...plan] : null;
}
