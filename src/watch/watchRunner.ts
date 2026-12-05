import type { DomainHealthService } from "../server/domainHealthService.js";
import type { WatchStore } from "./store.js";
import {
  runWatch,
  type DomainWatchResult,
  type WatchServiceOptions,
} from "./watchService.js";

export interface WatchRunState {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  /** Results of the last finished run. */
  results: DomainWatchResult[] | null;
  error: string | null;
}

export interface WatchRunner {
  /** Starts a run in the background; false if one is already running. */
  start(): boolean;
  state(): WatchRunState;
  /** Resolves when the current run (if any) is finished. For the scheduler and tests. */
  idle(): Promise<void>;
}

/**
 * One watch run at a time, in the background. Used by both the "Run now"
 * button and the interval scheduler, so they can never overlap.
 */
export function createWatchRunner(
  store: WatchStore,
  service: DomainHealthService,
  options: WatchServiceOptions & { now?: () => number } = {},
): WatchRunner {
  const now = options.now ?? Date.now;
  let current: Promise<void> | null = null;
  const state: WatchRunState = {
    running: false,
    startedAt: null,
    finishedAt: null,
    results: null,
    error: null,
  };

  return {
    start() {
      if (state.running) return false;
      state.running = true;
      state.startedAt = new Date(now()).toISOString();
      state.finishedAt = null;
      state.error = null;
      current = runWatch(store, service, options)
        .then((results) => {
          state.results = results;
        })
        .catch((error: unknown) => {
          state.error = error instanceof Error ? error.message : String(error);
        })
        .finally(() => {
          state.running = false;
          state.finishedAt = new Date(now()).toISOString();
        });
      return true;
    },
    state() {
      return { ...state };
    },
    async idle() {
      await current;
    },
  };
}
