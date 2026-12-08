import { useCallback, useRef, useState } from 'react';
import {
  applyMediaCommand,
  type MediaControlCommand,
  type MediaPlaybackState,
} from '@shared/mediaPlayback';

export function useMediaPlayback() {
  const [mediaStates, setMediaStates] = useState<Record<string, MediaPlaybackState>>({});
  const mediaStatesRef = useRef(mediaStates);
  mediaStatesRef.current = mediaStates;

  const handleMediaCommand = useCallback((command: MediaControlCommand) => {
    setMediaStates((prev) => ({
      ...prev,
      [command.elementId]: applyMediaCommand(prev[command.elementId], command, 'operator'),
    }));
  }, []);

  const applyBoardMediaCommand = useCallback((command: MediaControlCommand) => {
    setMediaStates((prev) => ({
      ...prev,
      [command.elementId]: applyMediaCommand(prev[command.elementId], command, 'board'),
    }));
  }, []);

  return {
    mediaStates,
    mediaStatesRef,
    handleMediaCommand,
    applyBoardMediaCommand,
  };
}
