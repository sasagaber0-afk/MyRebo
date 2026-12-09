import { useCallback, useRef, useState } from 'react';
import {
  applyLinkedMediaCommand,
  applyMediaCommand,
  buildMediaStateKey,
  type LinkedMediaTargetSpec,
  type MediaControlCommand,
  type MediaControlSource,
  type MediaPlaybackState,
} from '@shared/mediaPlayback';

export interface MediaCommandDispatchOptions {
  linkedTargets?: LinkedMediaTargetSpec[];
}

export function useMediaPlayback() {
  const [mediaStates, setMediaStates] = useState<Record<string, MediaPlaybackState>>({});
  const mediaStatesRef = useRef(mediaStates);
  mediaStatesRef.current = mediaStates;

  const dispatchMediaCommand = useCallback(
    (
      command: MediaControlCommand,
      source: MediaControlSource,
      opts?: MediaCommandDispatchOptions
    ) => {
      const key = buildMediaStateKey({
        paneId: command.paneId,
        documentId: command.documentId,
        slideId: command.slideId,
        elementId: command.elementId,
      });
      setMediaStates((prev) => {
        if (opts?.linkedTargets && opts.linkedTargets.length > 0) {
          return applyLinkedMediaCommand(prev, key, opts.linkedTargets, command, source);
        }
        return {
          ...prev,
          [key]: applyMediaCommand(prev[key], command, source),
        };
      });
    },
    []
  );

  const handleMediaCommand = useCallback(
    (command: MediaControlCommand, opts?: MediaCommandDispatchOptions) => {
      dispatchMediaCommand(command, 'operator', opts);
    },
    [dispatchMediaCommand]
  );

  const applyBoardMediaCommand = useCallback(
    (command: MediaControlCommand, opts?: MediaCommandDispatchOptions) => {
      dispatchMediaCommand(command, 'board', opts);
    },
    [dispatchMediaCommand]
  );

  const pruneDocumentMediaStates = useCallback((documentId: string) => {
    setMediaStates((prev) => {
      let changed = false;
      const next: Record<string, MediaPlaybackState> = {};
      for (const [k, st] of Object.entries(prev)) {
        if (st.documentId === documentId) {
          changed = true;
          continue;
        }
        next[k] = st;
      }
      return changed ? next : prev;
    });
  }, []);

  return {
    mediaStates,
    mediaStatesRef,
    handleMediaCommand,
    applyBoardMediaCommand,
    pruneDocumentMediaStates,
  };
}
