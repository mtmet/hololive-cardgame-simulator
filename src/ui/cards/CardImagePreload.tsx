import { useEffect, useState } from "react";
import { preloadImages, type PreloadProgress } from "./imagePreload";

/**
 * 画像が揃うまで ready=false を返す。urls は対戦ごとに一度だけ確定させること
 * (対戦中に増やすと待機画面へ戻ってしまう)。
 *
 * 完了は「どのurlsに対する完了か」で持つ。真偽値だと対象が入れ替わった瞬間に
 * 前回の完了が残り、揃っていない状態で盤面を出してしまう。
 */
export function useImagePreloadGate(urls: readonly string[] | null): {
  ready: boolean;
  progress: PreloadProgress;
  error: string | null;
  retry: () => void;
} {
  const [readyFor, setReadyFor] = useState<readonly string[] | null>(null);
  const [progress, setProgress] = useState<PreloadProgress>({
    loaded: 0,
    total: 0,
  });

  const [failure, setFailure] = useState<{
    urls: readonly string[];
    message: string;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!urls) return;
    const controller = new AbortController();
    void preloadImages(urls, {
      signal: controller.signal,
      onProgress: setProgress,
    }).then(
      () => {
        if (!controller.signal.aborted) setReadyFor(urls);
      },
      (error: Error) => {
        if (!controller.signal.aborted) {
          controller.abort();
          setFailure({ urls, message: error.message });
        }
      },
    );
    return () => controller.abort();
  }, [urls, attempt]);

  return {
    ready: urls !== null && readyFor === urls,
    progress,
    error: failure && failure.urls === urls ? failure.message : null,
    retry: () => {
      setFailure(null);
      setAttempt((value) => value + 1);
    },
  };
}

/** 先読み中に見せる待機画面。カードの空欄を出さないための繋ぎ。 */
export function CardImageLoading({
  progress,
  error,
  retry,
}: {
  progress: PreloadProgress;
  error: string | null;
  retry: () => void;
}) {
  if (error)
    return (
      <main className="app-loading">
        <div className="app-loading-panel">
          <p role="alert">{error}</p>
          <button onClick={retry}>画像を再読み込み</button>
        </div>
      </main>
    );
  const percent =
    progress.total > 0
      ? Math.round((progress.loaded / progress.total) * 100)
      : 0;
  return (
    <main className="app-loading">
      <div className="app-loading-panel">
        <span className="eyebrow">LOADING</span>
        <p>カード画像を読み込んでいます…</p>
        <div
          className="preload-bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-label="カード画像の読み込み"
        >
          <span style={{ width: `${percent}%` }} />
        </div>
        <p>
          {progress.loaded} / {progress.total}
        </p>
      </div>
    </main>
  );
}
