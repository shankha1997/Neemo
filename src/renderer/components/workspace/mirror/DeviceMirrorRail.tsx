import React from 'react';
import {
  BellRing,
  Camera,
  Circle,
  Download,
  RotateCw,
  Square,
  Sun,
  Undo2,
  Video,
  Volume1,
  Volume2
} from 'lucide-react';
import type { AndroidKeyCode } from '../../../../shared/mirror-types';

interface DeviceMirrorRailProps {
  disabled: boolean;
  isMirroring: boolean;
  isRecording: boolean;
  recordingSupported: boolean;
  onPressKey: (key: AndroidKeyCode) => void;
  onRotate: () => void;
  onExpandNotifications: () => void;
  onScreenshot: () => void;
  onToggleRecord: () => void;
  onPullFile: () => void;
}

export const DeviceMirrorRail: React.FC<DeviceMirrorRailProps> = ({
  disabled,
  isMirroring,
  isRecording,
  recordingSupported,
  onPressKey,
  onRotate,
  onExpandNotifications,
  onScreenshot,
  onToggleRecord,
  onPullFile
}) => {
  return (
    <div className="mirror-rail" aria-label="Device hardware controls">
      <div className="mirror-rail__group">
        <button
          type="button"
          className="mirror-rail__btn"
          title="Back (Right-click screen)"
          aria-label="Back"
          disabled={disabled}
          onClick={() => onPressKey('BACK')}
        >
          <Undo2 size={14} />
        </button>
        <button
          type="button"
          className="mirror-rail__btn"
          title="Home (Middle-click screen)"
          aria-label="Home"
          disabled={disabled}
          onClick={() => onPressKey('HOME')}
        >
          <Circle size={13} />
        </button>
        <button
          type="button"
          className="mirror-rail__btn"
          title="Recent apps"
          aria-label="Recents"
          disabled={disabled}
          onClick={() => onPressKey('APP_SWITCH')}
        >
          <Square size={12} />
        </button>
      </div>

      <div className="mirror-rail__sep" />

      <div className="mirror-rail__group">
        <button
          type="button"
          className="mirror-rail__btn"
          title="Volume up"
          aria-label="Volume up"
          disabled={disabled}
          onClick={() => onPressKey('VOLUME_UP')}
        >
          <Volume2 size={14} />
        </button>
        <button
          type="button"
          className="mirror-rail__btn"
          title="Volume down"
          aria-label="Volume down"
          disabled={disabled}
          onClick={() => onPressKey('VOLUME_DOWN')}
        >
          <Volume1 size={14} />
        </button>
        <button
          type="button"
          className="mirror-rail__btn"
          title="Wake screen"
          aria-label="Wake screen"
          disabled={disabled}
          onClick={() => onPressKey('WAKEUP')}
        >
          <Sun size={14} />
        </button>
        <button
          type="button"
          className="mirror-rail__btn"
          title="Rotate display"
          aria-label="Rotate display"
          disabled={disabled}
          onClick={onRotate}
        >
          <RotateCw size={14} />
        </button>
        <button
          type="button"
          className="mirror-rail__btn"
          title="Pull down notification shade"
          aria-label="Notification shade"
          disabled={disabled}
          onClick={onExpandNotifications}
        >
          <BellRing size={14} />
        </button>
      </div>

      <div className="mirror-rail__sep" />

      <div className="mirror-rail__group">
        <button
          type="button"
          className="mirror-rail__btn"
          title="Save screenshot (PNG)"
          aria-label="Save screenshot"
          disabled={!isMirroring && disabled}
          onClick={onScreenshot}
        >
          <Camera size={14} />
        </button>
        {recordingSupported && (
          <button
            type="button"
            className={`mirror-rail__btn${isRecording ? ' mirror-rail__btn--recording' : ''}`}
            title={isRecording ? 'Stop WebM recording' : 'Record screen to WebM'}
            aria-label={isRecording ? 'Stop recording' : 'Start recording'}
            disabled={!isMirroring}
            onClick={onToggleRecord}
          >
            <Video size={14} />
          </button>
        )}
        <button
          type="button"
          className="mirror-rail__btn"
          title="Pull file from device (/sdcard/...)"
          aria-label="Pull file from device"
          disabled={disabled}
          onClick={onPullFile}
        >
          <Download size={14} />
        </button>
      </div>
    </div>
  );
};

