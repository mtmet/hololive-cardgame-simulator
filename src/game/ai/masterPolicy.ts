import type { Card, HolomenCard } from "../../data/types";
import type { GameAction } from "../actions";
import {
  availableArts,
  allStacks,
  canBloomOnto,
  canPayArtCost,
  cardOf,
  getStack,
  topCard,
} from "../engine";
import type { GameState, HolomenStack, PlayerId } from "../types";
import { scoreHeuristicAction } from "./heuristicPolicy";
import { artPower, cardValue, cheerNeed, remainingHp } from "./heuristics";
import type { CandidateMove } from "./legalMoves";
import { shuffledBy } from "./types";

function starterValue(card: HolomenCard, hand: Card[]) {
  const names = [card.name, ...card.extraNames];
  const first = hand.filter(
    (c): c is HolomenCard =>
      !card.cannotBloom &&
      c.cardType === "holomen" &&
      c.bloomLevel === "1st" &&
      [c.name, ...c.extraNames].some((n) => names.includes(n)),
  );
  const damage = (c: HolomenCard, energy: number) =>
    Math.max(
      0,
      ...c.arts
        .filter((art) => art.cost.length <= energy)
        .map((art) => parseInt(art.power, 10) || 0),
    );
  return (
    card.hp * 0.5 +
    damage(card, 1) +
    Math.max(0, ...first.map((c) => 40 + damage(c, 2) * 0.8 + c.hp / 6))
  );
}

function openingValue(hand: Card[]) {
  const basics = hand.filter(
    (card): card is HolomenCard =>
      card.cardType === "holomen" &&
      (card.bloomLevel === "Debut" || card.bloomLevel === "Spot"),
  );
  const centers = basics.filter((card) => card.bloomLevel === "Debut");
  if (!centers.length) return -500;
  const draw = hand.filter(
    (card) =>
      card.cardType === "support" && /ドロー|手札に加え/.test(card.description),
  ).length;
  return (
    Math.max(...centers.map((card) => starterValue(card, hand))) +
    Math.min(2, basics.length - 1) * 47 +
    Math.min(2, draw) * 24
  );
}

/** 初回の任意引き直し。既知のデッキ構成で引き直しと強制ペナルティを標本化する。 */
function preferRedraw(view: GameState, seat: PlayerId, rng: () => number) {
  const p = view.players[seat];
  const hand = p.hand.map((uid) => cardOf(view, uid));
  const pool = [...p.deck.map((uid) => cardOf(view, uid)), ...hand];
  let total = 0;
  for (let sample = 0; sample < 64; sample++) {
    for (let penalty = 0; penalty <= 6; penalty++) {
      const drawn = shuffledBy(pool, rng).slice(0, 7);
      const value = openingValue(drawn);
      if (value > -500 || penalty === 6) {
        total += value - 22 * penalty;
        break;
      }
    }
  }
  return total / 64 > openingValue(hand);
}

function readyDamage(s: GameState, stack: HolomenStack) {
  return Math.max(
    0,
    ...availableArts(s, stack)
      .filter((art) => canPayArtCost(s, stack, art.cost, art.description, art.name))
      .map((art) => artPower(s, stack, art)),
  );
}

// 現在の盤面で使える札を優先する。同じ2ndでも、進化元の有無で価値が変わる。
function keepValue(s: GameState, seat: PlayerId, uid: string) {
  const c = cardOf(s, uid);
  const p = s.players[seat];
  const stage = allStacks(p);
  if (c.cardType === "support")
    return (
      140 +
      (/ドロー|手札に加え/.test(c.description) && p.deck.length > 6 ? 100 : 0)
    );
  if (c.cardType !== "holomen") return cardValue(s, uid);
  if (c.bloomLevel === "Spot" || c.bloomLevel === "Debut")
    return (
      Math.max(40, 425 - 95 * stage.length) +
      c.hp / 3 +
      (c.collabEffect ? 65 : 0)
    );
  let value = 55 + c.hp / 4;
  for (const { stack } of stage) {
    if (stack.faceDown) continue;
    if (
      !canBloomOnto(s, uid, stack, {
        ignoreFirstTurns: true,
        ignoreEntered: true,
        ignoreBloomed: true,
      }).ok
    )
      continue;
    const upgraded = { ...stack, cards: [uid, ...stack.cards] };
    value = Math.max(
      value,
      275 + c.hp / 3 + readyDamage(s, upgraded) + (c.bloomEffect ? 65 : 0),
    );
  }
  return value;
}

function battleScore(s: GameState, seat: PlayerId, action: GameAction) {
  const p = s.players[seat];
  if (action.type === "resolvePlaceCenter") {
    const c = cardOf(s, action.handUid);
    if (c.cardType === "holomen")
      return starterValue(
        c,
        p.hand.map((uid) => cardOf(s, uid)),
      );
  }
  if (action.type === "resolveCheerAssign") {
    const prompt = s.prompts[0];
    if (prompt?.type === "cheerAssign") {
      const owner = prompt.targetPlayer ?? seat;
      const stack = getStack(s.players[owner], action.pos);
      const yell = cardOf(s, prompt.yellUid);
      if (stack && yell.cardType === "yell") {
        const immediate =
          action.pos === "center" ||
          action.pos === "collab" ||
          (!p.usedCollabThisTurn && !p.collab && !stack.resting);
        const withYell = { ...stack, yells: [...stack.yells, prompt.yellUid] };
        const gain = readyDamage(s, withYell) - readyDamage(s, stack);
        let nextGain = 0;
        if (owner === seat)
          for (const uid of p.hand) {
            if (
              !canBloomOnto(s, uid, stack, {
                ignoreFirstTurns: true,
                ignoreEntered: true,
                ignoreBloomed: true,
              }).ok
            )
              continue;
            const cards = [uid, ...stack.cards];
            nextGain = Math.max(
              nextGain,
              readyDamage(s, { ...withYell, cards }) -
                readyDamage(s, { ...stack, cards }),
            );
          }
        const score =
          (immediate ? 16 : 8) * gain +
          nextGain * 7 +
          cheerNeed(s, stack, yell.color) / 4 +
          (action.pos === "center" ? 110 : 0) -
          55 * stack.yells.length +
          Math.min(180, remainingHp(s, stack)) / 4;
        return owner === seat ? score : -score;
      }
    }
  }
  if (action.type === "playSupport" && !action.pos) {
    const card = cardOf(s, action.handUid);
    if (
      card.cardType === "support" &&
      /ドロー|デッキ.+手札に加え/.test(card.description) &&
      p.deck.length < Math.max(6, p.hand.length) &&
      p.hand.length >= 3
    )
      return -500;
  }
  if (action.type === "bloom") {
    const st = getStack(p, action.pos)!;
    const c = cardOf(s, action.handUid);
    if (c.cardType === "holomen") {
      const old = topCard(s, st);
      const gain =
        readyDamage(s, { ...st, cards: [action.handUid, ...st.cards] }) -
        readyDamage(s, st);
      return (
        (old.bloomLevel === c.bloomLevel && !c.bloomEffect ? 750 : 7500) +
        gain * 23 +
        (c.hp - old.hp) * 7 +
        (c.bloomEffect ? 700 : 0)
      );
    }
  }
  if (action.type === "resolveChooseCenter") {
    const st = p.back[action.backIndex];
    if (st)
      return (
        remainingHp(s, st) + 2 * readyDamage(s, st) - (st.resting ? 45 : 0)
      );
  }
  if (action.type === "collab") {
    const st = p.back[action.backIndex];
    const base = scoreHeuristicAction(s, seat, action);
    if (
      st &&
      base === 500 &&
      p.holoPower.length < 3 &&
      p.deck.length > 12 &&
      (remainingHp(s, st) >= 90 || !s.players[1 - seat].center)
    )
      return 1600 + remainingHp(s, st);
    if (!st) return base;
    const damage = readyDamage(s, st);
    const danger = Math.max(
      0,
      ...allStacks(s.players[1 - seat]).map(({ stack }) =>
        readyDamage(s, stack),
      ),
    );
    if (
      !damage &&
      !topCard(s, st).collabEffect &&
      remainingHp(s, st) <= danger &&
      p.holoPower.length > 0
    )
      return 300;
    if (damage || topCard(s, st).collabEffect)
      return (
        5800 +
        damage * 18 +
        (topCard(s, st).collabEffect ? 600 : 0) -
        (p.deck.length <= 4 ? 4500 : 0)
      );
    return base;
  }
  if (action.type === "batonTouch" && p.center) {
    const replacement = p.back[action.backIndex],
      center = p.center;
    const enemy = s.players[1 - seat];
    const threat = Math.max(
      0,
      ...allStacks(enemy).map(({ stack }) => readyDamage(s, stack)),
    );
    const attackGain = readyDamage(s, replacement) - readyDamage(s, center);
    const protect =
      remainingHp(s, center) <= threat &&
      remainingHp(s, replacement) > threat &&
      (topCard(s, center).lifeOnDown > 1 || center.yells.length > 1);
    const canCollab = !p.collab && !p.usedCollabThisTurn;
    if (protect && attackGain >= -30)
      return 3200 + attackGain * 15 + remainingHp(s, replacement);
    if (
      attackGain >= 30 &&
      (!canCollab ||
        p.back.some(
          (st, i) =>
            i !== action.backIndex && !st.resting && readyDamage(s, st) >= 30,
        ))
    )
      return 2900 + attackGain * 12;
    return 400;
  }
  return scoreHeuristicAction(s, seat, action);
}

/** センターとコラボの合法な攻撃を組にして、集中攻撃と別々のダウンを比較する。 */
function orderAttacks(
  s: GameState,
  seat: PlayerId,
  candidates: readonly CandidateMove[],
  rng: () => number,
): CandidateMove[] {
  const enemy = s.players[1 - seat];
  const lastMember = allStacks(enemy).length === 1;
  const attacks = shuffledBy(candidates, rng).flatMap((move) => {
    const a = move.action;
    if (a.type !== "useArts") return [];
    const target = getStack(enemy, a.targetPos)!;
    const src = s.players[seat][a.fromPos]!;
    const art = availableArts(s, src)[a.artIndex];
    return [
      {
        move,
        src,
        target,
        damage: artPower(s, src, art, target),
        hp: remainingHp(s, target),
        onDown: topCard(s, target).lifeOnDown,
        power: readyDamage(s, target),
        effect: Number(!!art.description),
      },
    ];
  });
  type Attack = (typeof attacks)[number];
  const value = (a: Attack, total: number) => {
    const down = total >= a.hp;
    return (
      4 * Math.min(total, a.hp) +
      6 * a.power * Math.min(1, total / Math.max(1, a.hp)) +
      (down ? 1800 * a.onDown + 10 * a.power + 600 : 0)
    );
  };
  const scored = attacks.map((a) => {
    let best = value(a, a.damage);
    for (const b of attacks) {
      if (b.src === a.src || (a.target === b.target && a.damage >= a.hp))
        continue;
      const combined = a.target === b.target;
      const score = combined
        ? value(a, a.damage + b.damage)
        : value(a, a.damage) + value(b, b.damage);
      const loss = combined
        ? Number(a.damage + b.damage >= a.hp) * a.onDown
        : Number(a.damage >= a.hp) * a.onDown +
          Number(b.damage >= b.hp) * b.onDown;
      best = Math.max(best, score + (loss >= enemy.life.length ? 50000 : 0));
    }
    if (a.damage >= a.hp && (a.onDown >= enemy.life.length || lastMember))
      best += 100000;
    return {
      move: a.move,
      score: best + value(a, a.damage) * 0.1 + a.effect,
    };
  });
  return [
    ...scored.sort((a, b) => b.score - a.score).map((e) => e.move),
    ...candidates.filter((c) => c.action.type !== "useArts"),
  ];
}

export function orderMasterPolicy(
  s: GameState,
  seat: PlayerId,
  candidates: readonly CandidateMove[],
  rng: () => number,
): CandidateMove[] {
  if (candidates.length < 2) return [...candidates];
  if (!s.prompts.length && s.step === "performance")
    return orderAttacks(s, seat, candidates, rng);
  const prompt = s.prompts[0];
  if (
    prompt?.type === "effectArchiveHand" ||
    prompt?.type === "effectPickCard" ||
    prompt?.type === "mulliganPenalty"
  ) {
    const removesOppCard =
      prompt.type === "effectPickCard" &&
      ((prompt.from === "stageSupports" &&
        prompt.supportOwner !== undefined &&
        prompt.supportOwner !== seat) ||
        (prompt.from === "stageYells" &&
          prompt.yellOwner !== undefined &&
          prompt.yellOwner !== seat));
    const givesOppCard =
      prompt.type === "effectPickCard" &&
      prompt.dest === "cheerAssign" &&
      prompt.cheerTargetPlayer !== undefined &&
      prompt.cheerTargetPlayer !== seat;
    const lowValueDest =
      prompt.type !== "effectPickCard" ||
      ["archive", "deck", "deckBottom", "cheerDeck"].includes(prompt.dest);
    const sign = lowValueDest
      ? removesOppCard
        ? 1
        : -1
      : givesOppCard
        ? -1
        : 1;
    const values = new Map<string, number>();
    const value = (uid: string) => {
      if (!values.has(uid)) values.set(uid, keepValue(s, seat, uid));
      return values.get(uid)!;
    };
    return shuffledBy(candidates, rng)
      .map((move) => ({
        move,
        score:
          "uids" in move.action
            ? sign * move.action.uids.reduce((sum, uid) => sum + value(uid), 0)
            : 0,
      }))
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.move);
  }
  if (s.prompts[0]?.type === "mulliganChoice") {
    const redraw = preferRedraw(s, seat, rng);
    return [...candidates].sort(
      (a, b) =>
        Number(
          b.action.type === "resolveMulligan" && b.action.redraw === redraw,
        ) -
        Number(
          a.action.type === "resolveMulligan" && a.action.redraw === redraw,
        ),
    );
  }
  return shuffledBy(candidates, rng)
    .map((move) => ({ move, score: battleScore(s, seat, move.action) }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.move);
}
