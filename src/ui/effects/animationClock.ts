import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type RefObject,
} from "react";

/** 通常対戦は実時間。再生中は CSS の進み方と演出終了タイマーに同じ倍率を使う。 */
export const AnimationTimeScale = createContext(1);

type AnimationTimer = { due: number; callback: () => void; id?: number };

export class AnimationClock {
  private scale = 1;
  private realStart = 0;
  private animationStart = 0;
  private timers = new Set<AnimationTimer>();

  now() {
    return (
      this.animationStart + (performance.now() - this.realStart) / this.scale
    );
  }

  private schedule(timer: AnimationTimer) {
    timer.id = window.setTimeout(
      () => {
        this.timers.delete(timer);
        timer.callback();
      },
      Math.max(0, timer.due - this.now()) * this.scale,
    );
  }

  after(callback: () => void, milliseconds: number) {
    const timer: AnimationTimer = { due: this.now() + milliseconds, callback };
    this.timers.add(timer);
    this.schedule(timer);
    return () => {
      this.timers.delete(timer);
      window.clearTimeout(timer.id);
    };
  }

  setScale(scale: number) {
    if (this.scale === scale) return;
    // 演出中に倍率が変わっても、到着時刻と残り時間は同じ演出時計で扱う。
    this.animationStart = this.now();
    this.realStart = performance.now();
    this.scale = scale;
    for (const timer of this.timers) {
      window.clearTimeout(timer.id);
      this.schedule(timer);
    }
  }

  clear() {
    for (const timer of this.timers) window.clearTimeout(timer.id);
    this.timers.clear();
  }
}

export function useAnimationClock() {
  const scale = useContext(AnimationTimeScale);
  const [clock] = useState(() => new AnimationClock());
  useLayoutEffect(() => clock.setScale(scale), [clock, scale]);
  useLayoutEffect(() => () => clock.clear(), [clock]);
  return clock;
}

export function useReplayAnimationRate(
  container: RefObject<HTMLElement>,
  scale: number,
) {
  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const applyRate = () => {
      const board = root.querySelector(".game-screen");
      for (const animation of board?.getAnimations({ subtree: true }) ?? []) {
        if (animation.playbackRate !== 1 / scale)
          animation.playbackRate = 1 / scale;
      }
    };
    applyRate();
    if (scale === 1) return;
    const observer = new MutationObserver(applyRate);
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    root.addEventListener("transitionrun", applyRate);
    return () => {
      observer.disconnect();
      root.removeEventListener("transitionrun", applyRate);
    };
  }, [container, scale]);
}
