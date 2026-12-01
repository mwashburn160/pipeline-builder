// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { StreamEvent } from '@/lib/api/client/stream';
import { formatAIError, streamEventError } from '@/lib/ai-errors';
import { formatJSON } from '@/lib/constants';

/** Per-invocation configuration for a single AI streaming generation run. */
interface AiStreamRun<TDone> {
  /**
   * Starts the SSE stream to consume, tied to `signal` (e.g.
   * `(signal) => api.streamPluginGeneration(prompt, provider, model, { signal })`).
   * The hook aborts `signal` when a newer run supersedes this one or the
   * component unmounts — the only way to stop a request that is between
   * events, since a generator acts on `.return()` only at its next event.
   */
  stream: (signal: AbortSignal) => AsyncGenerator<StreamEvent>;
  /** Called on the terminal `done` event with the typed payload. */
  onDone: (payload: TDone) => void;
  /**
   * Optional side-effect on each `partial` event, in addition to the preview
   * update the hook already performs (e.g. deriving a stage count).
   */
  onPartial?: (data: unknown) => void;
  /**
   * Optional handler for non-core event types (`analyzing`, `analyzed`,
   * `checking-plugins`, `missing-plugins`). Core types (`partial`/`done`/
   * `error`) are handled by the hook and never forwarded here.
   */
  onEvent?: (event: StreamEvent) => void;
  /** Optional side-effect on the stream's `error` event (its `code`), besides the error message the hook sets. */
  onError?: (event: StreamEvent) => void;
  /**
   * Optional cancellation guard. When `.current` is true the loop stops
   * consuming events and the hook skips all terminal setState calls (used when
   * the component unmounts or the user switches tabs mid-stream).
   */
  cancelledRef?: MutableRefObject<boolean>;
  /**
   * Optional extra cleanup run in `finally` (guarded by `cancelledRef`), e.g.
   * clearing an "analyzing" flag or the streaming preview.
   */
  onSettled?: () => void;
}

/** Return value of {@link useAiStreamGeneration}. */
export interface UseAiStreamGenerationResult {
  /** Whether a generation stream is currently in flight. */
  generating: boolean;
  /** Latest error message, or null. */
  error: string | null;
  /** Latest JSON preview string (from `partial`/`done`), or null. */
  preview: string | null;
  /** Set the error message (e.g. for client-side validation failures). */
  setError: (message: string | null) => void;
  /** Set the preview string directly (e.g. from a tab-specific `onDone`). */
  setPreview: (value: string | null) => void;
  /**
   * The last run settled with NEITHER a `done` event NOR an error (the stream
   * just ended — the provider produced nothing usable): its partial preview was
   * dropped, and nothing it streamed may be offered as a result. A run that
   * ended with an error is {@link failed} instead, so the review shows one
   * panel, never both. Reset by the next run.
   */
  incomplete: boolean;
  /**
   * The last run ended with an error (an `error` event, or a thrown failure):
   * `error` says what happened, and the tab offers Regenerate beside it. Its
   * partial preview was dropped too. Reset by the next run.
   */
  failed: boolean;
  /**
   * Stop the run in flight at the person's request (a Cancel button): its
   * request is aborted and it settles like one that never started — no error,
   * no "didn't finish" notice, no preview. A no-op with nothing in flight.
   */
  cancel: () => void;
  /**
   * Consume an SSE stream, driving generating/error/preview state. A newer call
   * supersedes the one in flight: the older request is aborted and nothing it
   * produces afterwards (events, `onDone`, `onSettled`) is applied. Stable
   * across renders.
   */
  generate: <TDone>(run: AiStreamRun<TDone>) => Promise<void>;
}

/**
 * Owns the shared generating/error/preview state and the SSE consumption loop
 * used by the AI generation tabs (prompt, git-url, plugin).
 *
 * `generate` sets `generating` true and clears error/preview up front, then
 * iterates the stream: `partial` updates the preview (plus optional
 * `onPartial`), `done` invokes the typed `onDone`, `error` sets the error, and
 * any other event type is forwarded to `onEvent`. Errors are caught into the
 * error state and `generating` is cleared in `finally` — both guarded by the
 * optional `cancelledRef` so a dead component is never updated.
 */
export function useAiStreamGeneration(): UseAiStreamGenerationResult {
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [incomplete, setIncomplete] = useState(false);
  const [failed, setFailed] = useState(false);

  // The run whose events may still be applied, and the controller of its
  // request (aborted when a newer run replaces it — a double-click on
  // Generate, or a retry — or the component unmounts).
  const currentRunRef = useRef<{ controller: AbortController; stopped?: boolean } | null>(null);
  useEffect(() => () => {
    currentRunRef.current?.controller.abort();
    currentRunRef.current = null;
  }, []);

  const generate = useCallback(async <TDone>(run: AiStreamRun<TDone>): Promise<void> => {
    const { onDone, onPartial, onEvent, onError, cancelledRef, onSettled } = run;
    currentRunRef.current?.controller.abort();
    const self: { controller: AbortController; stopped?: boolean } = { controller: new AbortController() };
    currentRunRef.current = self;
    const stream = run.stream(self.controller.signal);
    const isCancelled = () => (cancelledRef?.current ?? false) || currentRunRef.current !== self;

    setError(null);
    setGenerating(true);
    setPreview(null);
    setIncomplete(false);
    setFailed(false);
    let finished = false;
    let errored = false;

    try {
      for await (const event of stream) {
        if (isCancelled() || self.stopped) break; // unmounted/tab-switched/cancelled mid-stream — stop reading
        switch (event.type) {
          case 'partial':
            if (event.data) {
              setPreview(formatJSON(event.data));
              onPartial?.(event.data);
            }
            break;
          case 'done':
            if (event.data) {
              finished = true;
              onDone(event.data as TDone);
            }
            break;
          case 'error':
            // Read like an HTTP failure would: AI turned off, or a busy provider's wait.
            errored = true;
            setError(formatAIError(streamEventError(event, 'Generation failed'), 'Generation failed'));
            onError?.(event);
            break;
          default:
            onEvent?.(event);
        }
      }
    } catch (err: unknown) {
      // An aborted run (superseded, unmounted or cancelled) shows no abort error.
      if (!isCancelled() && !self.stopped) {
        errored = true;
        setError(formatAIError(err, 'Generation failed'));
      }
    } finally {
      if (!isCancelled()) {
        currentRunRef.current = null;
        setGenerating(false);
        // A partial is never a result: without `done` the preview is dropped.
        if (!finished) {
          setPreview(null);
          // A run the person cancelled is neither failed nor unfinished: it just stopped.
          if (errored) setFailed(true); else if (!self.stopped) setIncomplete(true);
        }
        onSettled?.();
      }
    }
  }, []);

  const cancel = useCallback(() => {
    const run = currentRunRef.current;
    if (!run) return;
    run.stopped = true;
    run.controller.abort();
  }, []);

  return { generating, error, preview, setError, setPreview, incomplete, failed, cancel, generate };
}
