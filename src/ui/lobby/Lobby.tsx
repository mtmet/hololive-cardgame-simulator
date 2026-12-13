import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { getCard } from "../../data/loader";
import { HomeFooter, HomeHeader, HomeHero, Icon } from "../common/Brand";
import cpuArt from "../../assets/cpu.svg";
import onlineArt from "../../assets/network.svg";
import "../../styles/home.css";
import { CardView } from "../cards/CardView";
import { downloadJson } from "../common/downloadJson";
import { MatchHistoryLibrary } from "./MatchHistoryLibrary";
import {
  createSavedDeckId,
  deckExportFileName,
  deckToJson,
  decksToJson,
  loadSavedDecks,
  parseDecksJson,
  SAVED_DECKS_STORAGE_KEY,
  saveSavedDecks,
  type SavedDeck,
} from "../../game/decks/storage";
import {
  ROOM_CODE_MAX_LENGTH,
  deckNameInputError,
  validateRoomCodeInput,
} from "../common/inputValidation";

const DeckBuilder = lazy(() =>
  import("../decks/DeckBuilder").then((module) => ({
    default: module.DeckBuilder,
  })),
);

type DeckBuilderState =
  | { mode: "create" }
  | { mode: "edit"; savedDeckId: string }
  | null;

function readSavedDecksSafely(): {
  decks: SavedDeck[];
  error: string | null;
} {
  try {
    return { decks: loadSavedDecks(), error: null };
  } catch (error) {
    return {
      decks: [],
      error:
        error instanceof Error
          ? error.message
          : "保存デッキを読み込めませんでした。",
    };
  }
}

/** デッキ管理・CPU対戦・オンライン対戦へのホーム画面。 */
export function Lobby() {
  const initialSaved = useMemo(() => readSavedDecksSafely(), []);
  const [savedDecks, setSavedDecks] = useState<SavedDeck[]>(initialSaved.decks);
  const [onlineRoom, setOnlineRoom] = useState("");
  const [onlineRoomTouched, setOnlineRoomTouched] = useState(false);
  const [building, setBuilding] = useState<DeckBuilderState>(null);
  const [storageError, setStorageError] = useState<string | null>(
    initialSaved.error,
  );
  const [storageLoadFailed, setStorageLoadFailed] = useState<boolean>(
    initialSaved.error !== null,
  );
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const importInputRef = useRef<HTMLInputElement>(null);

  // デッキ構築は先頭から開き、ホームへ戻るときはナビで選んだ位置を復元する。
  useEffect(() => {
    const section =
      !building && document.getElementById(window.location.hash.slice(1));
    if (section) section.scrollIntoView({ behavior: "instant" });
    else window.scrollTo({ top: 0, behavior: "instant" });
  }, [building]);

  useEffect(() => {
    const syncSavedDecks = (event: StorageEvent) => {
      if (event.key === null || event.key === SAVED_DECKS_STORAGE_KEY) {
        const next = readSavedDecksSafely();
        setSavedDecks(next.decks);
        setStorageError(next.error);
        setStorageLoadFailed(next.error !== null);
      }
    };
    window.addEventListener("storage", syncSavedDecks);
    return () => window.removeEventListener("storage", syncSavedDecks);
  }, []);

  const persistSavedDecks = (next: SavedDeck[]): boolean => {
    if (storageLoadFailed) {
      setStorageError(
        "既存の保存デッキを読み込めない状態のため、上書きによる消失を防ぐため保存を停止しています。ブラウザのストレージ設定を確認してください。",
      );
      return false;
    }
    try {
      saveSavedDecks(next);
      setSavedDecks(next);
      setStorageError(null);
      return true;
    } catch {
      setStorageError(
        "ブラウザの保存領域へ書き込めませんでした。空き容量やプライベートブラウズの設定を確認してください。",
      );
      return false;
    }
  };

  const editingSavedDeck =
    building?.mode === "edit"
      ? savedDecks.find((saved) => saved.id === building.savedDeckId)
      : undefined;

  if (building) {
    return (
      <Suspense
        fallback={
          <main className="app-loading" aria-busy="true" aria-live="polite">
            <div className="app-loading-panel">
              <span className="eyebrow">DECK BUILDER</span>
              <p>デッキ編集画面を読み込んでいます…</p>
            </div>
          </main>
        }
      >
        <DeckBuilder
          key={
            building.mode === "edit" ? building.savedDeckId : "new-saved-deck"
          }
          initialDeck={editingSavedDeck?.deck}
          saveError={storageError}
          onDone={(deck) => {
            if (!deck) {
              setBuilding(null);
              if (!storageLoadFailed) setStorageError(null);
              return;
            }
            const nameError = deckNameInputError(deck.name);
            if (nameError) {
              setStorageError(nameError);
              return;
            }
            const updatedAt = Date.now();
            const next =
              building.mode === "edit" && editingSavedDeck
                ? savedDecks.map((saved) =>
                    saved.id === editingSavedDeck.id
                      ? { ...saved, deck, updatedAt }
                      : saved,
                  )
                : [...savedDecks, { id: createSavedDeckId(), deck, updatedAt }];
            if (persistSavedDecks(next)) setBuilding(null);
          }}
        />
      </Suspense>
    );
  }

  const deleteSavedDeck = (saved: SavedDeck) => {
    if (!window.confirm("「" + saved.deck.name + "」を削除しますか？")) return;
    persistSavedDecks(savedDecks.filter((item) => item.id !== saved.id));
  };

  const deleteAllSavedDecks = () => {
    if (savedDecks.length === 0) return;
    if (
      !window.confirm(
        `保存済みデッキ${savedDecks.length}件をすべて削除しますか？この操作は取り消せません。`,
      )
    )
      return;
    persistSavedDecks([]);
  };

  const exportAllDecks = () => {
    const date = new Date().toISOString().slice(0, 10);
    downloadJson(
      `hololive-decks-${date}.json`,
      decksToJson(savedDecks.map((saved) => saved.deck)),
    );
  };

  const importDeckFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const imported: SavedDeck["deck"][] = [];
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      let text = "";
      try {
        text = await file.text();
      } catch {
        errors.push(`${file.name}: ファイルを読み込めませんでした`);
        continue;
      }
      const result = parseDecksJson(text);
      for (const deck of result.decks) {
        const nameError = deckNameInputError(deck.name);
        if (nameError) errors.push(`${file.name}: ${nameError}`);
        else imported.push(deck);
      }
      errors.push(...result.errors.map((error) => `${file.name}: ${error}`));
    }
    if (imported.length > 0) {
      const updatedAt = Date.now();
      const next = [
        ...savedDecks,
        ...imported.map((deck) => ({
          id: createSavedDeckId(),
          deck,
          updatedAt,
        })),
      ];
      if (!persistSavedDecks(next)) {
        setImportNotice(null);
        setImportErrors(errors);
        return;
      }
    }
    setImportNotice(
      imported.length > 0
        ? `${imported.length}件のデッキを読み込みました`
        : null,
    );
    setImportErrors(
      imported.length === 0 && errors.length === 0
        ? ["読み込めるデッキがありませんでした"]
        : errors,
    );
  };

  const onlineRoomValidation = validateRoomCodeInput(onlineRoom);
  const onlineRoomError = onlineRoomTouched
    ? onlineRoomValidation.ok
      ? null
      : onlineRoomValidation.error
    : null;

  const createDeck = () => {
    if (storageLoadFailed) return;
    setStorageError(null);
    setBuilding({ mode: "create" });
  };

  return (
    <div className="home-page" id="home">
      <HomeHeader onBuild={createDeck} buildDisabled={storageLoadFailed} />
      <main id="main-content" className="home-main" tabIndex={-1}>
        <HomeHero onBuild={createDeck} buildDisabled={storageLoadFailed} />
        <div className="home-content">
          <section className="home-play" id="play" aria-labelledby="play-title">
            <div className="play-heading">
              <div>
                <span className="eyebrow">MATCH</span>
                <h2 id="play-title">対戦モード</h2>
              </div>
            </div>
            <div className="play-options">
              <section
                className="play-card play-cpu"
                aria-labelledby="cpu-entry-title"
              >
                <div className="online-entry-inner">
                  <img className="mode-art" src={cpuArt} alt="" />
                  <div className="online-entry-copy">
                    <span className="play-tag">VS CPU</span>
                    <h2 id="cpu-entry-title">CPU対戦</h2>
                    <p>5段階の強さから選んでソロプレイ。</p>
                  </div>
                  <div className="online-entry-form online-entry-form--end">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        window.location.href = `${window.location.pathname}?cpu=1`;
                      }}
                    >
                      CPU対戦の設定
                      <Icon name="arrow" />
                    </button>
                  </div>
                </div>
              </section>

              <section
                className="play-card play-online"
                aria-labelledby="online-entry-title"
              >
                <div className="online-entry-inner">
                  <img className="mode-art" src={onlineArt} alt="" />
                  <div className="online-entry-copy">
                    <span className="play-tag">ONLINE</span>
                    <h2 id="online-entry-title">オンライン対戦</h2>
                    <p>同じ部屋コードで友達と対戦。</p>
                  </div>
                  <form
                    className="online-entry-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setOnlineRoomTouched(true);
                      if (!onlineRoomValidation.ok) return;
                      window.location.href = `${window.location.pathname}?room=${encodeURIComponent(onlineRoomValidation.room)}`;
                    }}
                  >
                    <input
                      id="home-room-code"
                      aria-label="部屋コード"
                      placeholder="部屋コードを入力"
                      autoCapitalize="none"
                      autoComplete="off"
                      spellCheck={false}
                      value={onlineRoom}
                      maxLength={ROOM_CODE_MAX_LENGTH}
                      aria-invalid={onlineRoomError !== null}
                      aria-describedby={
                        onlineRoomError ? "online-room-input-error" : undefined
                      }
                      onChange={(e) => {
                        setOnlineRoom(e.target.value);
                        setOnlineRoomTouched(true);
                      }}
                    />
                    <button
                      type="submit"
                      className="primary"
                      disabled={!onlineRoomValidation.ok}
                    >
                      部屋へ移動
                      <Icon name="arrow" />
                    </button>
                    {onlineRoomError && (
                      <p
                        id="online-room-input-error"
                        className="lobby-storage-error"
                        role="alert"
                      >
                        {onlineRoomError}
                      </p>
                    )}
                  </form>
                </div>
              </section>
            </div>
          </section>
          <section className="home-library" id="my-decks">
            <section
              className="lobby-section"
              aria-labelledby="player-settings-title"
            >
              <div className="section-heading">
                <div>
                  <span className="eyebrow">DECK LIBRARY</span>
                  <h2 id="player-settings-title">
                    マイデッキ{" "}
                    <span className="deck-total">{savedDecks.length}</span>
                  </h2>
                </div>
                <button
                  className="primary"
                  disabled={storageLoadFailed}
                  onClick={createDeck}
                >
                  <Icon name="plus" />
                  新しいデッキを作成
                </button>
              </div>

              <div className="saved-deck-library">
                <div className="saved-deck-library-heading">
                  <div>
                    <p>このブラウザに保存したデッキを表示しています。</p>
                  </div>
                  <div className="saved-deck-library-tools">
                    <button
                      type="button"
                      className="home-import"
                      disabled={storageLoadFailed}
                      onClick={() => importInputRef.current?.click()}
                    >
                      <Icon name="upload" />
                      JSONを読み込む
                    </button>
                    {savedDecks.length > 0 && (
                      <button type="button" onClick={exportAllDecks}>
                        すべて書き出す
                      </button>
                    )}
                    {savedDecks.length > 0 && (
                      <button
                        type="button"
                        className="danger"
                        onClick={deleteAllSavedDecks}
                      >
                        すべて削除
                      </button>
                    )}
                  </div>
                </div>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".json,application/json"
                  multiple
                  hidden
                  aria-label="デッキJSONファイルを選択"
                  onChange={(event) => {
                    const input = event.currentTarget;
                    void importDeckFiles(input.files).finally(() => {
                      input.value = "";
                    });
                  }}
                />
                {storageError && (
                  <p className="lobby-storage-error" role="alert">
                    {storageError}
                  </p>
                )}
                {importNotice && (
                  <p className="lobby-storage-notice" role="status">
                    {importNotice}
                  </p>
                )}
                {importErrors.length > 0 && (
                  <div className="lobby-storage-error" role="alert">
                    <ul>
                      {importErrors.slice(0, 8).map((error, index) => (
                        <li key={`${index}:${error}`}>{error}</li>
                      ))}
                    </ul>
                    {importErrors.length > 8 && (
                      <p>他{importErrors.length - 8}件のエラーがあります</p>
                    )}
                  </div>
                )}
                {savedDecks.length === 0 ? (
                  <div className="saved-deck-empty">
                    <span className="empty-deck-icon" aria-hidden="true">
                      <Icon name="cards" />
                      <span>
                        <Icon name="plus" />
                      </span>
                    </span>
                    <div>
                      <h3>保存済みデッキはありません</h3>
                      <p>
                        デッキを作成するか、JSONファイルを読み込んで追加してください。
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="saved-deck-list">
                    {savedDecks.map((saved) => (
                      <div key={saved.id} className="saved-deck-row">
                        <div className="saved-deck-art">
                          <CardView
                            cardId={saved.deck.oshiId}
                            artworkKey={saved.deck.artworks?.oshi}
                            size="sm"
                            lazy
                          />
                        </div>
                        <div className="saved-deck-summary">
                          <strong>{saved.deck.name}</strong>
                          <span>推し：{getCard(saved.deck.oshiId).name}</span>
                        </div>
                        <div className="saved-deck-actions">
                          <button
                            type="button"
                            aria-label={saved.deck.name + "を書き出し"}
                            onClick={() =>
                              downloadJson(
                                deckExportFileName(saved.deck),
                                deckToJson(saved.deck),
                              )
                            }
                          >
                            書き出し
                          </button>
                          <button
                            type="button"
                            aria-label={saved.deck.name + "を編集"}
                            onClick={() => {
                              setStorageError(null);
                              setBuilding({
                                mode: "edit",
                                savedDeckId: saved.id,
                              });
                            }}
                          >
                            編集
                          </button>
                          <button
                            type="button"
                            className="danger"
                            aria-label={saved.deck.name + "を削除"}
                            onClick={() => deleteSavedDeck(saved)}
                          >
                            削除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </section>
          <MatchHistoryLibrary />
        </div>
      </main>
      <HomeFooter />
    </div>
  );
}
