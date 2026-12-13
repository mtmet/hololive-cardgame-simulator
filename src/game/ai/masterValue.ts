import {
  allStacks,
  artBonusOf,
  artCostCheck,
  availableArts,
  canBloomOnto,
  cardOf,
  effectiveMaxHp,
  topCard,
} from "../engine";
import type { GameState, PlayerId } from "../types";
import weights from "./masterWeights.json";
import { artPower, evaluate, remainingHp } from "./heuristics";

/** 各特徴は片席の量。両席の差を使うため、視点を交換すると予測も反転する。 */
function sideFeatures(s: GameState, pid: PlayerId) {
  const p = s.players[pid];
  const entries = allStacks(p);
  const life = p.life.length;
  const enemy = s.players[1 - pid];
  let readyCount = 0,
    growth = 0;
  let centerHp = 0,
    frontDamage = 0,
    highest = 0,
    second = 0,
    potential = 0;
  let hp = 0,
    yells = 0,
    attached = 0,
    developed = 0,
    exposedLife = 0;
  const levels = new Map<string, Set<string>>();
  for (const { pos, stack } of entries) {
    const top = topCard(s, stack);
    const remaining = Math.max(0, effectiveMaxHp(s, stack) - stack.damage);
    hp += remaining;
    yells += Math.min(4, stack.yells.length);
    attached += stack.supports.length;
    developed +=
      top.bloomLevel === "2nd" ? 2 : Number(top.bloomLevel === "1st");
    if (pos === "center") centerHp = remaining;
    if (typeof pos === "string" && remaining < 100)
      exposedLife = Math.max(
        exposedLife,
        (top.lifeOnDown * (100 - remaining)) / 100,
      );
    for (const name of [top.name, ...top.extraNames]) {
      const set = levels.get(name) ?? new Set<string>();
      set.add(top.bloomLevel);
      levels.set(name, set);
    }
    let ready = 0,
      next = 0;
    const bonus = artBonusOf(s, stack);
    for (const art of availableArts(s, stack)) {
      const power = Math.max(0, (parseInt(art.power, 10) || 0) + bonus);
      const cost = artCostCheck(s, stack, art.cost, art.description, art.name);
      if (cost.ok) ready = Math.max(ready, power);
      if (cost.ok || cost.missing?.length === 1) next = Math.max(next, power);
    }
    if (ready >= highest) {
      second = highest;
      highest = ready;
    } else second = Math.max(second, ready);
    if (typeof pos === "string") frontDamage += ready;
    potential = Math.max(potential, next);
    if (ready > 0) readyCount++;
    for (const uid of p.hand) {
      if (
        !canBloomOnto(s, uid, stack, {
          ignoreFirstTurns: true,
          ignoreEntered: true,
          ignoreBloomed: true,
        }).ok
      )
        continue;
      const raised = { ...stack, cards: [uid, ...stack.cards] };
      for (const art of availableArts(s, raised))
        if (artCostCheck(s, raised, art.cost, art.description, art.name).ok)
          growth = Math.max(growth, artPower(s, raised, art) - ready);
    }
  }
  let liveBloom = 0,
    basic = 0,
    support = 0;
  for (const uid of p.hand) {
    const c = cardOf(s, uid);
    if (c.cardType === "support") support++;
    if (c.cardType !== "holomen") continue;
    if (c.bloomLevel === "Debut" || c.bloomLevel === "Spot") basic++;
    else if (
      [c.name, ...c.extraNames].some((name) => {
        const base = levels.get(name);
        return (
          base?.has("1st") ||
          base?.has(c.bloomLevel === "2nd" ? "2nd" : "Debut")
        );
      })
    )
      liveBloom++;
  }
  const pressure = highest + 0.65 * second;
  let exposure = 0;
  for (const target of [enemy.center, enemy.collab]) {
    if (!target) continue;
    const ratio = Math.min(
      1.5,
      pressure / Math.max(20, remainingHp(s, target)),
    );
    exposure = Math.max(exposure, ratio * topCard(s, target).lifeOnDown);
  }
  return {
    life,
    lastLife: Number(life === 1),
    centerHp: centerHp / 100,
    stageHp: hp / 200,
    bodies: Math.min(3, entries.length),
    lone: Number(entries.length === 1),
    highest: highest / 100,
    second: second / 100,
    frontDamage: frontDamage / 100,
    potential: potential / 100,
    exposedLife,
    developed,
    yells,
    attached,
    liveBloom: Math.min(3, liveBloom),
    basic: Math.min(3, basic),
    support: Math.min(4, support),
    hand: Math.min(10, p.hand.length) / 5,
    holoPower: Math.min(6, p.holoPower.length) / 3,
    deckLow: Math.max(0, 10 - p.deck.length) / 5,
    deckEmpty: Number(!p.deck.length),
    attacking: Number(s.turnPlayer === pid),
    growth: growth / 100,
    exposure,
    finish:
      allStacks(enemy).length === 1 || enemy.life.length <= 1 ? exposure : 0,
    tempoThreat: s.turnPlayer === pid ? exposure : 0,
    manyReady: Math.min(3, readyCount),
    deckMid: Math.min(25, p.deck.length) / 10,
    deckCritical: Math.max(0, 4 - p.deck.length) / 4,
    middleLife: Number(life <= 3),
    noCenter: Number(!p.center),
  };
}

export type MasterFeatures = ReturnType<typeof sideFeatures>;
export function masterFeatures(s: GameState, seat: PlayerId): MasterFeatures {
  const own = sideFeatures(s, seat),
    enemy = sideFeatures(s, (1 - seat) as PlayerId);
  for (const key of Object.keys(own) as (keyof MasterFeatures)[])
    own[key] -= enemy[key];
  return own;
}

/** 勝敗の尺度に揃え、自己対戦の予測と、合法な攻撃機会を含む盤面評価を合わせる。 */
export function masterValue(s: GameState, seat: PlayerId): number {
  if (s.phase === "finished")
    return s.winner === null ? 0 : s.winner === seat ? 1 : -1;
  const features = masterFeatures(s, seat);
  let logOdds = 0;
  for (const key of Object.keys(features) as (keyof MasterFeatures)[])
    logOdds += weights[key] * features[key];
  const learned = Math.tanh(logOdds / 2);
  const board = Math.tanh(evaluate(s, seat, "deep") / 6200);
  return 0.6 * learned + 0.4 * board;
}
