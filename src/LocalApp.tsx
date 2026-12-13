import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getCard } from "./data/loader";
import { applyGameAction, type GameAction } from "./game/actions";
import { activeSeatOf } from "./game/ai/legalMoves";
import {
  pickRandomDeck,
  resolveFirstPlayer,
  type TurnOrderChoice,
} from "./game/ai/setup";
import { requestAiWorkerPlan } from "./game/ai/workerClient";
import { AI_LEVELS, type AiLevel, type PlannedMove } from "./game/ai/types";
import type { AiWorkerRequest } from "./game/ai/workerProtocol";
import {
  createSavedDeckId,
  loadSavedDecks,
  SAVED_DECKS_STORAGE_KEY,
} from "./game/decks/storage";
import { sampleDecks, validateDeck } from "./game/decks/rules";
import { createGame, setAnimationWaitsEnabled } from "./game/engine";
import type { DeckList, GameState, PlayerId } from "./game/types";
import {
  clearCpuMatch,
  CPU_MATCH_STORAGE_KEY,
  CpuSaveConflictError,
  cpuMatchCardSignatures,
  loadCpuMatch,
  writeCpuMatch,
  type CpuMatchConfig as MatchConfig,
  type SavedCpuMatch,
} from "./game/matches/cpuStorage";
import { gameViewFor } from "./game/view";
import {
  CardImageLoading,
  useImagePreloadGate,
} from "./ui/cards/CardImagePreload";
import { LiveGameScreen } from "./ui/board/LiveGameScreen";
import { startReplay } from "./game/engine/replay";
import { useCompletedReview } from "./ui/board/useCompletedReview";
import { useCompactGameLayout } from "./ui/board/useCompactGameLayout";
import { BackToHome, Icon } from "./ui/common/Brand";
import { matchImageUrls } from "./ui/cards/imagePreload";

// ============================================================
// CPU対戦モード (?cpu=1)
// サーバーを使わず、この画面がローカルの審判 (applyGameAction) を回す。
// 人間は seat0、CPUは seat1。CPUの入力は game/ai/driver が作る。
// ============================================================

const HUMAN_SEAT: PlayerId = 0;
const CPU_SEAT: PlayerId = 1;
const PLAYER_NAME = "プレイヤー";
const CPU_NAME = "CPU";
/** 動きを減らす設定で使う、CPU操作間の目標間隔。 */
const REDUCED_MOTION_CPU_INTERVAL_MS = 200;

const LEVEL_LABELS: Record<AiLevel, string> = {
  master: "Master",
  expert: "Expert",
  hard: "Hard",
  normal: "Normal",
  easy: "Easy",
};

function randomAiSeed(): number {
  const seedArray = new Uint32Array(1);
  crypto.getRandomValues(seedArray);
  return seedArray[0];
}

function createAiWorker(): Worker {
  return new Worker(new URL("./game/ai/ai.worker.ts", import.meta.url), {
    type: "module",
  });
}

export default function LocalApp() {
  const history = useCompletedReview();
  const compact = useCompactGameLayout();
  const [savedMatch, setSavedMatch] = useState(() => loadCpuMatch());
  const savedRawRef = useRef(savedMatch.raw);
  const runningSaveRef = useRef<SavedCpuMatch | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [config, setConfig] = useState<MatchConfig | null>(null);
  const [game, setGame] = useState<GameState | null>(null);
  const [actionError, setActionError] = useState<{
    id: number;
    message: string;
  } | null>(null);
  const gameRef = useRef<GameState | null>(game);
  gameRef.current = game;
  const aiWorkerRef = useRef<Worker | null>(null);
  const aiMatchIdRef = useRef(0);
  const workerRequestIdRef = useRef(0);
  // 対戦で使う両デッキの画像が揃ってから盤面を出す。
  const gateUrls = useMemo(
    () => (config ? matchImageUrls([config.playerDeck, config.cpuDeck]) : null),
    [config],
  );
  const { ready: imagesReady, ...imageLoading } = useImagePreloadGate(gateUrls);
  const humanView = useMemo(
    () => (game ? gameViewFor(game, HUMAN_SEAT) : null),
    [game],
  );

  // オンライン対戦と同じ進行 (LIVE START・サイコロ等の演出完了待ち) にする
  useEffect(() => {
    setAnimationWaitsEnabled(true);
  }, []);

  // 画面を離れた時は実行中の深い探索も直ちに中止する。
  useEffect(
    () => () => {
      aiWorkerRef.current?.terminate();
      aiMatchIdRef.current++;
      aiWorkerRef.current = null;
    },
    [],
  );

  const reportError = (message: string) =>
    setActionError((current) => ({ id: (current?.id ?? 0) + 1, message }));

  const stopMatch = () => {
    aiWorkerRef.current?.terminate();
    aiWorkerRef.current = null;
    aiMatchIdRef.current++;
    runningSaveRef.current = null;
    gameRef.current = null;
    setGame(null);
    setActionError(null);
  };

  const refreshSave = () => {
    const next = loadCpuMatch();
    savedRawRef.current = next.raw;
    setSavedMatch(next);
    return next;
  };

  const handleConflict = () => {
    stopMatch();
    refreshSave();
    setSaveError(null);
    setSaveNotice(
      "別のタブで保存データが変更されました。設定画面から再開してください。",
    );
  };

  // Reactの状態更新関数内で保存・操作を実行しない。StrictModeでも各操作は一度だけ確定する。
  const persistGame = (next: GameState): boolean => {
    const record = runningSaveRef.current;
    if (!record) return false;
    const updated = { ...record, game: next, updatedAt: Date.now() };
    runningSaveRef.current = updated;
    try {
      savedRawRef.current = writeCpuMatch(updated, savedRawRef.current);
      if (next.phase === "finished") {
        // 終局を先に保存してから削除する。削除に失敗しても未終了の対戦を復元しない。
        clearCpuMatch(savedRawRef.current);
        savedRawRef.current = null;
      }
      setSavedMatch({
        save: next.phase === "finished" ? null : updated,
        raw: savedRawRef.current,
        error: null,
      });
      setSaveError(null);
    } catch (error) {
      if (error instanceof CpuSaveConflictError) {
        handleConflict();
        return false;
      }
      setSaveError(
        "最新の進行を保存できませんでした。ブラウザーの保存許可・空き容量を確認してください。このまま閉じると未保存の操作が失われます。",
      );
    }
    return true;
  };
  const commitGame = (next: GameState) => {
    if (!persistGame(next)) return;
    history.record(next, HUMAN_SEAT);
    gameRef.current = next;
    setGame(next);
  };

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== null && event.key !== CPU_MATCH_STORAGE_KEY) return;
      if (event.storageArea !== window.localStorage) return;
      if (
        window.localStorage.getItem(CPU_MATCH_STORAGE_KEY) ===
        savedRawRef.current
      )
        return;
      if (gameRef.current) handleConflict();
      else refreshSave();
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  useEffect(() => {
    if (!game || !saveError) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [!!game, saveError]);

  const configureAi = (cfg: MatchConfig, seed: number) => {
    // CPUから見た相手=人間側のデッキ。デッキリストは既知として探索に使う
    // (山札の順序・手札の中身は知らない)。
    const matchId = aiMatchIdRef.current + 1;
    let worker: Worker | null = null;
    try {
      worker = createAiWorker();
      const request: AiWorkerRequest = {
        type: "configure",
        matchId,
        level: cfg.level,
        seed,
        opponentDeck: cfg.playerDeck,
      };
      worker.postMessage(request);
    } catch (error) {
      worker?.terminate();
      const message = "CPU Workerを開始できませんでした。";
      console.error(message, error);
      if (gameRef.current) reportError(message);
      else setSaveError(message);
      return false;
    }
    aiWorkerRef.current?.terminate();
    aiWorkerRef.current = worker;
    aiMatchIdRef.current = matchId;
    workerRequestIdRef.current = 0;
    return true;
  };

  const beginMatch = (cfg: MatchConfig, first: PlayerId) => {
    const seed = randomAiSeed();
    const next = createGame(
      [structuredClone(cfg.playerDeck), structuredClone(cfg.cpuDeck)],
      [PLAYER_NAME, CPU_NAME],
      first,
    );
    if (!configureAi(cfg, seed)) return;
    startReplay(next);
    setConfig(cfg);
    setActionError(null);
    setSaveNotice(null);
    runningSaveRef.current = {
      sessionId: createSavedDeckId(),
      updatedAt: Date.now(),
      config: structuredClone(cfg),
      aiSeed: seed,
      game: next,
      cardSignatures: cpuMatchCardSignatures(next),
    };
    commitGame(next);
  };

  const startMatch = (cfg: MatchConfig) => {
    const latest = loadCpuMatch();
    if (latest.raw !== savedRawRef.current) {
      refreshSave();
      setSaveNotice(
        "保存データが変更されました。内容を確認してから対戦を開始してください。",
      );
      return;
    }
    if (
      latest.raw &&
      !window.confirm(
        "保存されている対戦を削除して、新しい対戦を開始しますか？",
      )
    )
      return;
    beginMatch(cfg, resolveFirstPlayer(cfg.turnOrder));
  };

  const resumeMatch = () => {
    const latest = loadCpuMatch();
    if (latest.raw !== savedRawRef.current || !latest.save) {
      refreshSave();
      setSaveNotice("保存データを読み直しました。内容を確認してください。");
      return;
    }
    const saved = latest.save;
    if (!configureAi(saved.config, saved.aiSeed)) return;
    setConfig(saved.config);
    setActionError(null);
    setSaveNotice(null);
    // 思考中の探索は保存しない。現在の局面からCPUが合法手を再計画する。
    runningSaveRef.current = { ...saved, sessionId: createSavedDeckId() };
    commitGame(saved.game);
  };

  const discardSave = () => {
    if (!window.confirm("保存されているCPU対戦を削除しますか？")) return;
    try {
      clearCpuMatch(savedRawRef.current);
      refreshSave();
      setSaveError(null);
      setSaveNotice(null);
    } catch (error) {
      refreshSave();
      setSaveNotice(
        error instanceof CpuSaveConflictError
          ? error.message
          : "保存データを削除できませんでした。ブラウザーの保存設定を確認してください。",
      );
    }
  };

  // 同じ設定で再戦する (ランダム選択の場合は先攻を再抽選)
  const rematch = () => {
    const cfg = config;
    if (!cfg) return;
    beginMatch(cfg, resolveFirstPlayer(cfg.turnOrder));
  };

  const mayLeave = () => {
    const current = gameRef.current;
    if (!current) return true;
    if (!persistGame(current)) return false;
    // 最新の書き込みが成功したかを同期的に確認する (setState反映前でも正しく判定)。
    const stored = loadCpuMatch();
    if (current.phase === "finished" && !stored.save) return true;
    if (
      stored.save?.sessionId === runningSaveRef.current?.sessionId &&
      stored.save?.game.rev === current.rev
    )
      return true;
    return window.confirm(
      "最新の進行を保存できていません。未保存の操作を破棄して戻りますか？",
    );
  };
  const exitMatch = () => {
    if (!mayLeave()) return;
    stopMatch();
    refreshSave();
  };

  // 人間 (seat0) の操作。オンラインの「サーバーへ送る」の代わりに
  // その場で審判 (applyGameAction) を通し、拒否は同じUXで通知する。
  const sendAction = (action: GameAction) => {
    const current = gameRef.current;
    if (!current) return;
    try {
      commitGame(applyGameAction(current, HUMAN_SEAT, action));
    } catch (error) {
      reportError(
        error instanceof Error ? error.message : "操作を実行できません",
      );
    }
  };

  // CPUドライバループ: revが進むたびに次の一手を計画する。
  // 計算時間を目標操作間隔から差し引き、残り時間だけ待って適用する。
  // 発火時にrevが変わっていたら破棄。
  useEffect(() => {
    if (!game || !imagesReady) return;
    const worker = aiWorkerRef.current;
    if (!worker) return;
    if (activeSeatOf(game) !== CPU_SEAT) return;

    // Workerの計算時間を操作間隔から差し引く。
    const planningStartedAt = performance.now();
    const matchId = aiMatchIdRef.current;
    let cancelled = false;
    const ownsMatch = () => !cancelled && aiMatchIdRef.current === matchId;
    let timer: number | null = null;
    const schedule = (planned: PlannedMove | null) => {
      if (!ownsMatch()) return;
      if (!planned) {
        failPlanning(new Error("CPUの手番に行動計画がありません。"));
        return;
      }
      const reducedMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      const targetIntervalMs = reducedMotion
        ? Math.min(REDUCED_MOTION_CPU_INTERVAL_MS, planned.delayMs)
        : planned.delayMs;
      const planningElapsedMs = performance.now() - planningStartedAt;
      const remainingDelayMs = Math.max(
        0,
        targetIntervalMs - planningElapsedMs,
      );
      timer = window.setTimeout(() => {
        if (!ownsMatch()) return;
        const current = gameRef.current;
        if (
          aiMatchIdRef.current !== matchId ||
          !current ||
          current.rev !== game.rev
        )
          return;
        try {
          commitGame(applyGameAction(current, CPU_SEAT, planned.action));
        } catch (error) {
          console.error("CPUの行動適用に失敗しました", planned.action, error);
          reportError("CPUが行動できません。対戦を中断して再開してください。");
        }
      }, remainingDelayMs);
    };
    const failPlanning = (error: unknown) => {
      if (!ownsMatch()) return;
      console.error("CPUの行動計画に失敗しました", error);
      reportError("CPUが行動できません。対戦を中断して再開してください。");
    };

    const requestId = ++workerRequestIdRef.current;
    const request: AiWorkerRequest = {
      type: "plan",
      matchId,
      requestId,
      // ログは意思決定に使わず長期戦ほど増えるため、Worker転送から除外する。
      state: { ...game, log: [], replay: undefined },
      seat: CPU_SEAT,
    };
    const cancelRequest = requestAiWorkerPlan(worker, request, {
      planned: schedule,
      failed: (error) => {
        if (!ownsMatch()) return;
        worker.terminate();
        aiWorkerRef.current = null;
        failPlanning(error);
      },
    });
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      cancelRequest();
    };
  }, [game, imagesReady]);

  const levelLabel = LEVEL_LABELS[config?.level ?? "normal"];
  const returnHome = () => {
    if (mayLeave()) window.location.href = window.location.pathname;
  };

  const banner = (
    <div className="online-banner online-connected">
      <span className="online-room">CPU対戦</span>
      {game && <span className="online-status">{levelLabel}</span>}
      {game && (
        <span className="online-status">
          {saveError ? "未保存" : "保存済み"}
        </span>
      )}
      <button type="button" onClick={returnHome}>
        ホームへ戻る
      </button>
    </div>
  );

  if (!game)
    return (
      <LocalSetup
        initial={config ?? savedMatch.save?.config ?? null}
        onStart={startMatch}
      >
        {(savedMatch.raw !== null ||
          savedMatch.error ||
          saveNotice ||
          saveError) && (
          <section className="cpu-resume-card" aria-label="CPU対戦の保存データ">
            {savedMatch.save && (
              <>
                <strong>中断した対戦があります</strong>
                <p>
                  {savedMatch.save.config.playerDeck.name} / CPU：
                  {savedMatch.save.config.cpuDeck.name}
                </p>
                <p>
                  {LEVEL_LABELS[savedMatch.save.config.level]} ·{" "}
                  {savedMatch.save.game.phase === "setup"
                    ? "対戦準備中"
                    : `ターン ${savedMatch.save.game.turn}`}{" "}
                  ·{" "}
                  {new Date(savedMatch.save.updatedAt).toLocaleString("ja-JP")}
                </p>
                <button className="primary" onClick={resumeMatch}>
                  続きから再開
                </button>
              </>
            )}
            {savedMatch.error && <p role="alert">{savedMatch.error}</p>}
            {saveNotice && <p role="status">{saveNotice}</p>}
            {saveError && <p role="alert">{saveError}</p>}
            {savedMatch.raw !== null && (
              <button onClick={discardSave}>保存データを削除</button>
            )}
          </section>
        )}
      </LocalSetup>
    );

  // 画像が揃うまで盤面を出さない (空欄のカードを表示しないため)。
  if (!imagesReady) return <CardImageLoading {...imageLoading} />;

  return (
    <>
      {!compact && banner}
      {saveError && (
        <div className="cpu-save-error" role="alert">
          <span>{saveError}</span>
          <button
            onClick={() => {
              if (gameRef.current) persistGame(gameRef.current);
            }}
          >
            保存を再試行
          </button>
        </div>
      )}
      <LiveGameScreen
        key={game.matchId}
        game={humanView!}
        review={history.review}
        reviewSaveError={history.saveError}
        sendAction={sendAction}
        actionError={actionError}
        seat={HUMAN_SEAT}
        onExit={exitMatch}
        onHome={returnHome}
        onRematch={game.phase === "finished" ? rematch : undefined}
        exitLabel={
          game.phase === "finished" ? "設定へ戻る" : "中断して設定へ戻る"
        }
      />
    </>
  );
}

// ------------------------------------------------------------
// セットアップ画面 (デッキ・CPUデッキ・難易度・手番)
// ------------------------------------------------------------

const DECK_RANDOM = "random";

function LocalSetup({
  initial,
  onStart,
  children,
}: {
  children?: ReactNode;
  initial: MatchConfig | null;
  onStart: (config: MatchConfig) => void;
}) {
  const [samples] = useState(() => sampleDecks());
  const readSavedDecksSafely = () => {
    try {
      return { decks: loadSavedDecks(), error: null as string | null };
    } catch (error) {
      return {
        decks: [],
        error:
          error instanceof Error
            ? error.message
            : "保存デッキを読み込めませんでした。",
      };
    }
  };
  const initialSaved = useMemo(() => readSavedDecksSafely(), []);
  const [savedDecks, setSavedDecks] = useState(initialSaved.decks);
  const [storageError, setStorageError] = useState<string | null>(
    initialSaved.error,
  );
  const choices = [
    ...samples.map((deck, index) => ({ key: String(index), deck })),
    ...savedDecks.map(({ id, deck }) => ({ key: `saved-${id}`, deck })),
  ];
  // 対戦中に保存デッキが編集・削除されても、再戦では対戦時の構成を選べる。
  const previousKey = (deck: DeckList, key: string) => {
    const saved = JSON.stringify(deck);
    const existing = choices.find(
      (choice) => JSON.stringify(choice.deck) === saved,
    );
    if (existing) return existing.key;
    choices.push({ key, deck });
    return key;
  };
  const initialPlayer =
    initial && !initial.playerDeckRandom
      ? previousKey(initial.playerDeck, "match-player")
      : DECK_RANDOM;
  const initialCpu =
    initial && !initial.cpuDeckRandom
      ? previousKey(initial.cpuDeck, "match-cpu")
      : DECK_RANDOM;
  const [playerDeckKey, setPlayerDeckKey] = useState(initialPlayer);
  const [cpuDeckKey, setCpuDeckKey] = useState(initialCpu);
  const decks = choices.map((choice) => choice.deck);
  const validDecks = decks.filter((deck) => validateDeck(deck).ok);
  const [level, setLevel] = useState<AiLevel>(initial?.level ?? "normal");
  const [turnOrder, setTurnOrder] = useState<TurnOrderChoice>(
    initial?.turnOrder ?? "random",
  );

  // 別タブでのデッキ作成・編集に追従する
  useEffect(() => {
    const syncSavedDecks = (event: StorageEvent) => {
      if (event.key === null || event.key === SAVED_DECKS_STORAGE_KEY) {
        const next = readSavedDecksSafely();
        setSavedDecks(next.decks);
        setStorageError(next.error);
      }
    };
    window.addEventListener("storage", syncSavedDecks);
    return () => window.removeEventListener("storage", syncSavedDecks);
  }, []);

  const effectivePlayerDeckKey =
    playerDeckKey === DECK_RANDOM ||
    choices.some((choice) => choice.key === playerDeckKey)
      ? playerDeckKey
      : DECK_RANDOM;
  const effectiveCpuDeckKey =
    cpuDeckKey === DECK_RANDOM ||
    choices.some((choice) => choice.key === cpuDeckKey)
      ? cpuDeckKey
      : DECK_RANDOM;

  const selectedPlayerDeck =
    effectivePlayerDeckKey === DECK_RANDOM
      ? null
      : choices.find((choice) => choice.key === effectivePlayerDeckKey)?.deck;
  const playerDeckOk =
    effectivePlayerDeckKey === DECK_RANDOM
      ? validDecks.length > 0
      : !!selectedPlayerDeck && validateDeck(selectedPlayerDeck).ok;
  // 抽選対象はサンプルデッキも含めた有効な選択肢すべて (validDecks) にする
  const selectedCpuDeck =
    effectiveCpuDeckKey === DECK_RANDOM
      ? null
      : choices.find((choice) => choice.key === effectiveCpuDeckKey)?.deck;
  const cpuDeckOk =
    effectiveCpuDeckKey === DECK_RANDOM
      ? validDecks.length > 0
      : !!selectedCpuDeck && validateDeck(selectedCpuDeck).ok;

  const start = () => {
    if (!playerDeckOk || !cpuDeckOk) return;
    const playerDeck =
      effectivePlayerDeckKey === DECK_RANDOM
        ? pickRandomDeck(validDecks)
        : selectedPlayerDeck;
    const cpuDeck =
      effectiveCpuDeckKey === DECK_RANDOM
        ? pickRandomDeck(validDecks)
        : selectedCpuDeck;
    if (!playerDeck || !cpuDeck) return;
    onStart({
      playerDeck,
      cpuDeck,
      level,
      turnOrder,
      playerDeckRandom: effectivePlayerDeckKey === DECK_RANDOM,
      cpuDeckRandom: effectiveCpuDeckKey === DECK_RANDOM,
    });
  };

  return (
    <main className="lobby-shell">
      <section className="lobby lobby-join setup-cpu">
        <BackToHome />
        <header className="lobby-hero">
          <span className="eyebrow">VS CPU</span>
          <h1>CPU対戦</h1>
          <p className="lobby-note">
            使用するデッキとCPUの強さ、先攻・後攻を設定してください。
          </p>
        </header>

        {storageError && (
          <p className="lobby-storage-error" role="alert">
            {storageError}
          </p>
        )}
        {children}
        <div className="lobby-setup-grid">
          <label className="control-card">
            <span>使用デッキ</span>
            <select
              value={effectivePlayerDeckKey}
              onChange={(e) => setPlayerDeckKey(e.target.value)}
            >
              <option value={DECK_RANDOM} disabled={validDecks.length === 0}>
                ランダム (下の一覧から抽選)
              </option>
              {choices.map(({ key, deck: d }) => {
                const invalid = !validateDeck(d).ok;
                return (
                  <option key={key} value={key} disabled={invalid}>
                    {d.name} (推し：{getCard(d.oshiId).name})
                    {invalid ? " — 使用不可" : ""}
                  </option>
                );
              })}
            </select>
          </label>
          <label className="control-card">
            <span>CPUのデッキ</span>
            <select
              value={effectiveCpuDeckKey}
              onChange={(e) => setCpuDeckKey(e.target.value)}
            >
              <option value={DECK_RANDOM} disabled={validDecks.length === 0}>
                ランダム (下の一覧から抽選)
              </option>
              {choices.map(({ key, deck: d }) => {
                const invalid = !validateDeck(d).ok;
                return (
                  <option key={key} value={key} disabled={invalid}>
                    {d.name} (推し：{getCard(d.oshiId).name})
                    {invalid ? " — 使用不可" : ""}
                  </option>
                );
              })}
            </select>
          </label>
          <label className="control-card">
            <span>
              CPUの強さ
              <span className="level-meter" aria-hidden="true">
                {AI_LEVELS.map((value, i) => (
                  <i
                    key={value}
                    className={
                      i < AI_LEVELS.length - AI_LEVELS.indexOf(level)
                        ? "lit"
                        : undefined
                    }
                  />
                ))}
              </span>
            </span>
            <select
              value={level}
              onChange={(e) => setLevel(e.target.value as AiLevel)}
            >
              {AI_LEVELS.map((value) => (
                <option key={value} value={value}>
                  {LEVEL_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="control-card">
            <span>手番</span>
            <select
              value={turnOrder}
              onChange={(e) => setTurnOrder(e.target.value as TurnOrderChoice)}
            >
              <option value="random">ランダム</option>
              <option value="first">先攻</option>
              <option value="second">後攻</option>
            </select>
          </label>
        </div>

        <div className="lobby-actions">
          <button
            className="primary"
            disabled={!playerDeckOk || !cpuDeckOk}
            onClick={start}
          >
            対戦開始 <Icon name="arrow" />
          </button>
        </div>
        {validDecks.length === 0 &&
          (effectivePlayerDeckKey === DECK_RANDOM ||
            effectiveCpuDeckKey === DECK_RANDOM) && (
            <p className="setup-deck-note">
              抽選できるデッキがありません。デッキを作成してください。
            </p>
          )}
      </section>
    </main>
  );
}
