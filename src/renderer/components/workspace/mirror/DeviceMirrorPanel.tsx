import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  Camera,
  Check,
  Copy,
  Download,
  ExternalLink,
  LoaderCircle,
  PictureInPicture2,
  Minus,
  MonitorSmartphone,
  Play,
  Plus,
  SlidersHorizontal,
  Square,
  Terminal,
  Upload,
  Volume2,
  VolumeX
} from 'lucide-react';
import type { AgentVisualEffect, AndroidKeyCode, LogcatPriority, VideoCodec } from '../../../../shared/mirror-types';
import { mapClientPointToDevice, mapDevicePointToOverlayCss } from '../../../../shared/mirror/coordinate-mapper';
import type { MobileDevice } from '../../../../shared/types';
import { useHubActions } from '../../../context/ProjectHubContext';
import { setConnectModalOpen, useMcpState } from '../../../store/mcp';
import {
  arrayBufferToBase64,
  clearLogcat,
  isDeviceMirroring,
  registerFramePortListener,
  registerSnapshotProvider,
  runDeviceShellCommand,
  selectMirrorDevice,
  startLogcat,
  startMirroring,
  stopLogcat,
  stopMirroring,
  updateStreamProfile,
  useMirrorState
} from '../../../store/mirror';
import { Badge, Button, Dialog, IconButton } from '../../ui';
import type { WorkerControlOutbound } from './decode-worker-runtime';
import { DeviceMirrorRail } from './DeviceMirrorRail';
import { WebAudioPlayer } from './web-audio-player';

interface WorkerStats {
  readonly fps: number;
  readonly decodeLatencyMs: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly droppedFrames: number;
  readonly codec: VideoCodec;
}

const ZOOM_KEY = 'neemo.mirror.zoom';
const ZOOM_STEPS = [0.25, 0.35, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2] as const;
const BEZEL_PX = 8;
const STAGE_PADDING_PX = 16;
const RAIL_SPACE_PX = 50;

const KEY_CODE_MAP: Record<string, number> = {
  Enter: 66,
  Backspace: 67,
  Delete: 112,
  Tab: 61,
  Escape: 111,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  Home: 122,
  End: 123,
  PageUp: 92,
  PageDown: 93,
  ' ': 62,
  ',': 55,
  '.': 56,
  '-': 69,
  '=': 70,
  '/': 76,
  ';': 74,
  "'": 75,
  '@': 77
};

function mapDomKeyToAndroidKeyCode(key: string): number | null {
  if (key in KEY_CODE_MAP) return KEY_CODE_MAP[key]!;
  if (key.length === 1) {
    const upper = key.toUpperCase().charCodeAt(0);
    if (upper >= 65 && upper <= 90) return upper - 65 + 29;
    if (upper >= 48 && upper <= 57) return upper - 48 + 7;
  }
  return null;
}

function readInitialZoom(): number | 'fit' {
  try {
    const raw = globalThis.localStorage?.getItem(ZOOM_KEY);
    if (!raw || raw === 'fit') return 'fit';
    const n = Number.parseFloat(raw);
    return Number.isFinite(n) && n >= 0.25 && n <= 2.5 ? n : 'fit';
  } catch {
    return 'fit';
  }
}

interface DeviceMirrorPanelProps {
  devices: readonly MobileDevice[];
  /** Set in the pop-out window: the panel shows this device only. */
  lockedDeviceId?: string;
}

interface ScreenshotPreview {
  readonly url: string;
  readonly data: Uint8Array;
  readonly fileName: string;
  readonly widthPx: number;
  readonly heightPx: number;
}

export const DeviceMirrorPanel: React.FC<DeviceMirrorPanelProps> = ({ devices, lockedDeviceId }) => {
  const popout = Boolean(lockedDeviceId);
  const { toast } = useHubActions();
  const mirror = useMirrorState();
  const mcp = useMcpState();

  const readyDevices = useMemo(() => devices.filter(d => d.state === 'device'), [devices]);
  const selectedDevice = useMemo(() => {
    if (lockedDeviceId) return devices.find(d => d.serial === lockedDeviceId) ?? null;
    if (mirror.selectedDeviceId) {
      const exact = devices.find(d => d.serial === mirror.selectedDeviceId);
      if (exact) return exact;
    }
    return readyDevices[0] ?? devices[0] ?? null;
  }, [devices, readyDevices, mirror.selectedDeviceId, lockedDeviceId]);

  const deviceId = selectedDevice?.serial ?? null;
  const isReady = selectedDevice?.state === 'device';
  const session = deviceId ? mirror.sessionsByDevice[deviceId] ?? null : null;
  const details = deviceId ? mirror.detailsByDevice[deviceId] ?? null : null;
  const metrics = deviceId ? mirror.metricsByDevice[deviceId] ?? null : null;
  const mirroring = isDeviceMirroring(mirror, deviceId);
  const starting = Boolean(deviceId && mirror.startingDeviceId === deviceId);
  // The app window's panel stands aside while this device is mirrored in its own window.
  const poppedElsewhere = Boolean(!popout && deviceId && mirror.poppedOutDeviceIds.includes(deviceId));

  const [hasFrame, setHasFrame] = useState(false);
  const [workerStats, setWorkerStats] = useState<WorkerStats>({
    fps: 0,
    decodeLatencyMs: 0,
    widthPx: 0,
    heightPx: 0,
    droppedFrames: 0,
    codec: mirror.profile.codec
  });
  const [zoom, setZoom] = useState<number | 'fit'>(readInitialZoom);
  const [hudVisible, setHudVisible] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'logcat' | 'shell'>('logcat');
  const [logcatFilter, setLogcatFilter] = useState<LogcatPriority | 'ALL'>('ALL');
  const [logcatSearch, setLogcatSearch] = useState('');
  const [shellInput, setShellInput] = useState('');
  const [qualityOpen, setQualityOpen] = useState(false);
  const [audioMuted, setAudioMuted] = useState(false);
  const [audioVolume, setAudioVolume] = useState(1);
  const [dragOver, setDragOver] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [pullPromptOpen, setPullPromptOpen] = useState(false);
  const [pullRemotePath, setPullRemotePath] = useState('/sdcard/Download/');
  const [stageSize, setStageSize] = useState({ width: 420, height: 560 });
  const [shot, setShot] = useState<ScreenshotPreview | null>(null);
  const [shotBusy, setShotBusy] = useState(false);
  const [shotCopied, setShotCopied] = useState(false);
  const portDeviceRef = useRef<string | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const screenRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const qualityPopRef = useRef<HTMLDivElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const transferredCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioPlayerRef = useRef<WebAudioPlayer | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const pendingSnapResolvers = useRef(
    new Map<
      string,
      (res: { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; widthPx: number; heightPx: number; buffer: ArrayBuffer | null }) => void
    >()
  );
  const outputSizeRef = useRef<{ widthPx: number; heightPx: number } | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const gestureRef = useRef<{ deviceId: string; rect: DOMRect; w: number; h: number } | null>(null);
  const lastMoveSentAtRef = useRef(0);
  const pendingMoveRef = useRef<PointerEvent | null>(null);
  const moveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelAccRef = useRef<{ dx: number; dy: number; x: number; y: number } | null>(null);
  const wheelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const recordingSupported = typeof MediaRecorder !== 'undefined';

  // Auto-select first ready device if current selection disappears.
  useEffect(() => {
    if (lockedDeviceId) return;
    if (!mirror.selectedDeviceId && readyDevices[0]) {
      selectMirrorDevice(readyDevices[0].serial);
    } else if (mirror.selectedDeviceId && !devices.some(d => d.serial === mirror.selectedDeviceId) && readyDevices[0]) {
      selectMirrorDevice(readyDevices[0].serial);
    }
  }, [devices, readyDevices, mirror.selectedDeviceId, lockedDeviceId]);

  // Close quality popover on outside click.
  useEffect(() => {
    if (!qualityOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (qualityPopRef.current && !qualityPopRef.current.contains(e.target as Node)) {
        setQualityOpen(false);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    return () => window.removeEventListener('mousedown', onDocDown);
  }, [qualityOpen]);

  // Observe stage size for accurate Fit zoom math.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setStageSize(prev => (prev.width === r.width && prev.height === r.height ? prev : { width: r.width, height: r.height }));
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Ensure decode worker cleanly disposes only on panel unmount.
  useEffect(() => {
    audioPlayerRef.current = new WebAudioPlayer();
    return () => {
      if (moveTimerRef.current) clearTimeout(moveTimerRef.current);
      if (wheelTimerRef.current) clearTimeout(wheelTimerRef.current);
      workerRef.current?.postMessage({ type: 'dispose' });
      workerRef.current?.terminate();
      workerRef.current = null;
      transferredCanvasRef.current = null;
      audioPlayerRef.current?.dispose();
      audioPlayerRef.current = null;
    };
  }, []);

  const ensureWorker = useCallback((): Worker => {
    if (workerRef.current) return workerRef.current;
    const worker = new Worker(new URL('./mirror-decode.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<WorkerControlOutbound>) => {
      const msg = event.data;
      if (msg.type === 'stats') {
        setWorkerStats(prev =>
          prev.fps === msg.fps &&
          prev.widthPx === msg.widthPx &&
          prev.heightPx === msg.heightPx &&
          prev.decodeLatencyMs === msg.decodeLatencyMs &&
          prev.codec === msg.codec
            ? prev
            : {
                fps: msg.fps,
                decodeLatencyMs: msg.decodeLatencyMs,
                widthPx: msg.widthPx,
                heightPx: msg.heightPx,
                droppedFrames: msg.droppedFrames,
                codec: msg.codec
              }
        );
        if (msg.widthPx > 0) setHasFrame(true);
      } else if (msg.type === 'first-frame') {
        setHasFrame(true);
      } else if (msg.type === 'keyframe-needed') {
        if (deviceId) void window.projectHubAPI.mirrorRequestKeyframe(deviceId);
      } else if (msg.type === 'audio-pcm') {
        audioPlayerRef.current?.enqueuePcm(msg.sampleRate, msg.channels, msg.channelBuffers);
      } else if (msg.type === 'snapshot-result') {
        const resolver = pendingSnapResolvers.current.get(msg.requestId);
        if (resolver) {
          pendingSnapResolvers.current.delete(msg.requestId);
          resolver({ mimeType: msg.mimeType, widthPx: msg.widthPx, heightPx: msg.heightPx, buffer: msg.buffer });
        }
      }
    };
    workerRef.current = worker;
    if (outputSizeRef.current) {
      worker.postMessage({ type: 'set-output-size', ...outputSizeRef.current });
    }
    return worker;
  }, [deviceId]);

  const attachPortToWorker = useCallback(
    (port: MessagePort) => {
      const canvas = canvasRef.current;
      if (!canvas) {
        port.close();
        return;
      }
      const worker = ensureWorker();
      setHasFrame(false);
      if (transferredCanvasRef.current !== canvas) {
        const offscreen = canvas.transferControlToOffscreen();
        transferredCanvasRef.current = canvas;
        worker.postMessage({ type: 'init', canvas: offscreen, port, codec: mirror.profile.codec }, [offscreen, port]);
      } else {
        worker.postMessage({ type: 'attach-port', port }, [port]);
      }
    },
    [ensureWorker, mirror.profile.codec]
  );

  const requestWorkerSnapshot = useCallback(
    async (maxWidth?: number, quality = 0.92, mimeType: 'image/png' | 'image/jpeg' | 'image/webp' = 'image/png') => {
      if (!workerRef.current || !transferredCanvasRef.current) {
        return { mimeType, widthPx: 0, heightPx: 0, buffer: null as ArrayBuffer | null };
      }
      const requestId = crypto.randomUUID();
      return await new Promise<{ mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; widthPx: number; heightPx: number; buffer: ArrayBuffer | null }>(
        resolve => {
          const timer = setTimeout(() => {
            pendingSnapResolvers.current.delete(requestId);
            resolve({ mimeType, widthPx: 0, heightPx: 0, buffer: null });
          }, 900);
          pendingSnapResolvers.current.set(requestId, res => {
            clearTimeout(timer);
            resolve(res);
          });
          workerRef.current!.postMessage({
            type: 'capture-snapshot',
            requestId,
            ...(maxWidth !== undefined ? { maxWidth } : {}),
            quality,
            mimeType
          });
        }
      );
    },
    []
  );

  // Wire MessagePort + Snapshot responder whenever active device changes; resume if session already live!
  useEffect(() => {
    if (!deviceId) return;
    setHasFrame(false);
    portDeviceRef.current = null;
    const unsubPort = registerFramePortListener(deviceId, port => {
      portDeviceRef.current = deviceId;
      attachPortToWorker(port);
    });
    const unsubSnap = registerSnapshotProvider(deviceId, req =>
      requestWorkerSnapshot(req.maxWidth, req.quality ?? 0.85, 'image/jpeg')
    );

    return () => {
      unsubPort();
      unsubSnap();
    };
  }, [deviceId, attachPortToWorker, requestWorkerSnapshot]);

  // Take the stream for this window when the device is mirroring and no port has
  // arrived yet: on open, after a pop-out window closes, or once sessions load.
  useEffect(() => {
    if (!deviceId || !mirroring || poppedElsewhere) return;
    if (portDeviceRef.current === deviceId) return;
    void window.projectHubAPI.mirrorAttachPort(deviceId);
  }, [deviceId, mirroring, poppedElsewhere]);

  // Another window took the stream: this window's port is gone.
  useEffect(() => {
    if (poppedElsewhere) {
      portDeviceRef.current = null;
      setHasFrame(false);
    }
  }, [poppedElsewhere]);

  // Safety net: request keyframe every 2.5s if stream is active but waiting for first frame.
  useEffect(() => {
    if (!deviceId || !mirroring || hasFrame || poppedElsewhere) return;
    const id = window.setInterval(() => {
      void window.projectHubAPI.mirrorRequestKeyframe(deviceId);
    }, 2500);
    return () => clearInterval(id);
  }, [deviceId, mirroring, hasFrame, poppedElsewhere]);

  useEffect(() => {
    if (!mirroring) {
      portDeviceRef.current = null;
      setHasFrame(false);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
        mediaRecorderRef.current.stop();
        setIsRecording(false);
      }
    }
  }, [mirroring]);

  // Start/stop live logcat when drawer is open on logcat tab.
  useEffect(() => {
    if (!drawerOpen || drawerTab !== 'logcat' || !deviceId || !isReady) return;
    void startLogcat(deviceId);
    return () => {
      void stopLogcat(deviceId);
    };
  }, [drawerOpen, drawerTab, deviceId, isReady]);

  const displayW = workerStats.widthPx || details?.display.widthPx || 1080;
  const displayH = workerStats.heightPx || details?.display.heightPx || 2400;
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

  const phoneSize = useMemo(() => {
    const aspect = displayW / Math.max(1, displayH);
    const bezel = 2 * BEZEL_PX;
    const availW = Math.max(120, stageSize.width - 2 * STAGE_PADDING_PX - RAIL_SPACE_PX - bezel);
    const availH = Math.max(160, stageSize.height - 2 * STAGE_PADDING_PX - bezel);
    let fitH = availH;
    let fitW = fitH * aspect;
    if (fitW > availW) {
      fitW = availW;
      fitH = fitW / aspect;
    }

    const screenW = zoom === 'fit' ? fitW : (displayW * zoom) / dpr;
    const screenH = zoom === 'fit' ? fitH : (displayH * zoom) / dpr;
    const effectiveZoom = zoom === 'fit' ? (fitW * dpr) / Math.max(1, displayW) : zoom;
    return {
      width: Math.round(screenW + bezel),
      height: Math.round(screenH + bezel),
      screenW,
      screenH,
      zoomLabel: `${Math.round(effectiveZoom * 100)}%`,
      effectiveZoom
    };
  }, [displayW, displayH, stageSize, zoom, dpr]);

  useEffect(() => {
    const nextW = Math.max(64, Math.round(phoneSize.screenW * dpr));
    const nextH = Math.max(64, Math.round(phoneSize.screenH * dpr));
    outputSizeRef.current = { widthPx: nextW, heightPx: nextH };
    workerRef.current?.postMessage({ type: 'set-output-size', widthPx: nextW, heightPx: nextH });
  }, [phoneSize.screenW, phoneSize.screenH, dpr]);

  const updateZoom = useCallback((next: number | 'fit') => {
    setZoom(next);
    try {
      globalThis.localStorage?.setItem(ZOOM_KEY, String(next));
    } catch {
      /* ignore */
    }
  }, []);

  const zoomIn = () => {
    const next = ZOOM_STEPS.find(s => s > phoneSize.effectiveZoom + 0.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!;
    updateZoom(next);
  };

  const zoomOut = () => {
    const next = [...ZOOM_STEPS].reverse().find(s => s < phoneSize.effectiveZoom - 0.01) ?? ZOOM_STEPS[0]!;
    updateZoom(next);
  };

  // Native pointer & wheel listeners on `.mirror-screen` for zero React latency at 120Hz.
  useEffect(() => {
    const el = screenRef.current;
    if (!el) return;

    const sendPointer = (ev: PointerEvent, action: 'down' | 'move' | 'up' | 'cancel') => {
      const g = gestureRef.current;
      if (!g) return;
      const pt = mapClientPointToDevice(ev.clientX, ev.clientY, g.rect, g.w, g.h);
      window.projectHubAPI.mirrorSendTouch({
        deviceId: g.deviceId,
        action,
        pointerId: ev.pointerId,
        xPx: pt.xPx,
        yPx: pt.yPx,
        screenWidthPx: g.w,
        screenHeightPx: g.h,
        pressure: action === 'up' || action === 'cancel' ? 0 : 1
      });
    };

    const flushMove = () => {
      moveTimerRef.current = null;
      const ev = pendingMoveRef.current;
      pendingMoveRef.current = null;
      if (!ev || activePointerIdRef.current !== ev.pointerId) return;
      lastMoveSentAtRef.current = performance.now();
      sendPointer(ev, 'move');
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (!deviceId || !mirroring || !hasFrame) return;
      el.focus({ preventScroll: true });
      gestureRef.current = {
        deviceId,
        rect: el.getBoundingClientRect(),
        w: displayW,
        h: displayH
      };
      if (ev.button === 2) {
        void window.projectHubAPI.mirrorPressAndroidKey(deviceId, 'BACK');
        return;
      }
      if (ev.button === 1) {
        ev.preventDefault();
        void window.projectHubAPI.mirrorPressAndroidKey(deviceId, 'HOME');
        return;
      }
      if (ev.button !== 0 || activePointerIdRef.current !== null) return;
      activePointerIdRef.current = ev.pointerId;
      el.setPointerCapture(ev.pointerId);
      sendPointer(ev, 'down');
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (activePointerIdRef.current !== ev.pointerId) return;
      pendingMoveRef.current = ev;
      if (moveTimerRef.current) return;
      const wait = 8 - (performance.now() - lastMoveSentAtRef.current);
      if (wait <= 0) flushMove();
      else moveTimerRef.current = setTimeout(flushMove, wait);
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (activePointerIdRef.current !== ev.pointerId) return;
      if (moveTimerRef.current) {
        clearTimeout(moveTimerRef.current);
        flushMove();
      }
      activePointerIdRef.current = null;
      sendPointer(ev, ev.type === 'pointercancel' ? 'cancel' : 'up');
      gestureRef.current = null;
    };

    const onWheel = (ev: WheelEvent) => {
      if (!deviceId || !mirroring) return;
      ev.preventDefault();
      const unit = ev.deltaMode === 1 ? 1 : 1 / 100;
      const acc = wheelAccRef.current ?? { dx: 0, dy: 0, x: ev.clientX, y: ev.clientY };
      acc.dx += ev.deltaX * unit;
      acc.dy += ev.deltaY * unit;
      acc.x = ev.clientX;
      acc.y = ev.clientY;
      wheelAccRef.current = acc;
      if (wheelTimerRef.current) return;
      wheelTimerRef.current = setTimeout(() => {
        wheelTimerRef.current = null;
        const a = wheelAccRef.current;
        wheelAccRef.current = null;
        if (!a || !screenRef.current) return;
        const rect = screenRef.current.getBoundingClientRect();
        const pt = mapClientPointToDevice(a.x, a.y, rect, displayW, displayH);
        window.projectHubAPI.mirrorSendScroll({
          deviceId,
          xPx: pt.xPx,
          yPx: pt.yPx,
          screenWidthPx: displayW,
          screenHeightPx: displayH,
          hScroll: Math.max(-1, Math.min(1, -a.dx)),
          vScroll: Math.max(-1, Math.min(1, -a.dy))
        });
      }, 16);
    };

    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerUp);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerup', onPointerUp);
      el.removeEventListener('pointercancel', onPointerUp);
      el.removeEventListener('wheel', onWheel);
    };
  }, [deviceId, mirroring, hasFrame, displayW, displayH]);

  const handleStartMirror = async () => {
    if (!selectedDevice || selectedDevice.state !== 'device') return;
    try {
      await startMirroring(selectedDevice.serial, selectedDevice.connection);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to start Device Mirror', 'error');
    }
  };

  const handleStopMirror = async () => {
    if (!deviceId) return;
    await stopMirroring(deviceId);
  };

  const handleScreenshot = async () => {
    if (!selectedDevice || shotBusy) return;
    setShotBusy(true);
    try {
      let data: Uint8Array;
      let widthPx: number;
      let heightPx: number;
      const snap = mirroring && hasFrame ? await requestWorkerSnapshot(undefined, 1.0, 'image/png') : null;
      if (snap?.buffer) {
        data = new Uint8Array(snap.buffer);
        widthPx = snap.widthPx;
        heightPx = snap.heightPx;
      } else {
        const adbSnap = await window.projectHubAPI.mirrorScreenshot(selectedDevice.serial);
        data = Uint8Array.from(atob(adbSnap.dataBase64), c => c.charCodeAt(0));
        widthPx = adbSnap.widthPx;
        heightPx = adbSnap.heightPx;
      }
      const url = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
      const fileName = `${selectedDevice.name.replace(/\s+/g, '_')}-${Date.now()}.png`;
      setShotCopied(false);
      setShot(prev => {
        if (prev) URL.revokeObjectURL(prev.url);
        return { url, data, widthPx, heightPx, fileName };
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Screenshot failed', 'error');
    } finally {
      setShotBusy(false);
    }
  };

  const closeShot = useCallback(() => {
    setShot(prev => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, []);

  const copyShot = async () => {
    if (!shot) return;
    try {
      await window.projectHubAPI.mirrorCopyImage(shot.data);
      setShotCopied(true);
      toast('Screenshot copied to the clipboard', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not copy the screenshot', 'error');
    }
  };

  const saveShot = async () => {
    if (!shot) return;
    const res = await window.projectHubAPI.mirrorSaveBinary({
      defaultName: shot.fileName,
      filters: [{ name: 'PNG Image', extensions: ['png'] }],
      data: shot.data
    });
    if (!res.canceled && res.path) toast(`Saved screenshot to ${res.path}`, 'success');
  };

  const handlePopOut = () => {
    if (!selectedDevice) return;
    void window.projectHubAPI.mirrorPopOut(selectedDevice.serial, `${selectedDevice.name} · Device Mirror`);
  };

  const handleToggleRecord = async () => {
    if (!selectedDevice || !recordingSupported || !canvasRef.current) return;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }
    const stream = canvasRef.current.captureStream(60);
    recordedChunksRef.current = [];
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
    const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 12_000_000 });
    rec.ondataavailable = ev => {
      if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
    };
    rec.onstop = async () => {
      const blob = new Blob(recordedChunksRef.current, { type: mimeType });
      const buf = await blob.arrayBuffer();
      const res = await window.projectHubAPI.mirrorSaveBinary({
        defaultName: `${selectedDevice.name.replace(/\s+/g, '_')}-${Date.now()}.webm`,
        filters: [{ name: 'WebM Video', extensions: ['webm'] }],
        data: new Uint8Array(buf)
      });
      if (!res.canceled && res.path) toast(`Saved recording to ${res.path}`, 'success');
      recordedChunksRef.current = [];
    };
    rec.start(250);
    mediaRecorderRef.current = rec;
    setIsRecording(true);
  };

  const handlePullSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deviceId || !pullRemotePath.trim()) return;
    setPullPromptOpen(false);
    try {
      const res = await window.projectHubAPI.mirrorPullFile(deviceId, pullRemotePath.trim());
      if (!res.canceled && res.result) {
        toast(res.result.message || 'Pulled file from device', 'success');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Pull failed', 'error');
    }
  };

  const handleKeyDown = async (e: React.KeyboardEvent) => {
    if (!deviceId || !mirroring) return;
    if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase() === 'v') {
        e.preventDefault();
        try {
          const text = await navigator.clipboard.readText();
          await window.projectHubAPI.mirrorClipboardToDevice(deviceId, text, true);
        } catch {
          /* clipboard read denied */
        }
      }
      return;
    }
    const code = mapDomKeyToAndroidKeyCode(e.key);
    if (code === null) return;
    e.preventDefault();
    e.stopPropagation();
    window.projectHubAPI.mirrorSendKey({
      deviceId,
      action: 'down',
      keyCode: code,
      repeat: e.repeat ? 1 : 0,
      metaState: e.shiftKey ? 1 : 0
    });
  };

  const handleKeyUp = (e: React.KeyboardEvent) => {
    if (!deviceId || !mirroring || e.ctrlKey || e.metaKey) return;
    const code = mapDomKeyToAndroidKeyCode(e.key);
    if (code === null) return;
    window.projectHubAPI.mirrorSendKey({
      deviceId,
      action: 'up',
      keyCode: code,
      repeat: 0,
      metaState: e.shiftKey ? 1 : 0
    });
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (!deviceId || !e.dataTransfer.files.length) return;
    for (const file of Array.from(e.dataTransfer.files)) {
      const localPath = window.projectHubAPI.getPathForDroppedFile(file);
      if (!localPath) continue;
      if (file.name.toLowerCase().endsWith('.apk')) {
        toast(`Installing ${file.name}…`, 'info');
        window.projectHubAPI
          .mirrorInstallApk(deviceId, localPath)
          .then(res => toast(res.message || `Installed ${file.name}`, 'success'))
          .catch(err => toast(err instanceof Error ? err.message : `Failed to install ${file.name}`, 'error'));
      } else {
        const remote = `/sdcard/Download/${file.name}`;
        toast(`Pushing ${file.name}…`, 'info');
        window.projectHubAPI
          .mirrorPushFile(deviceId, localPath, remote)
          .then(res => toast(res.message || `Pushed to ${remote}`, 'success'))
          .catch(err => toast(err instanceof Error ? err.message : `Failed to push ${file.name}`, 'error'));
      }
    }
  };

  const mappedEffects = useMemo(() => {
    if (!deviceId || mcp.visualEffects.length === 0) return [];
    const list = mcp.visualEffects.filter((fx: AgentVisualEffect) => fx.deviceId === deviceId);
    if (list.length === 0) return [];
    const wCss = phoneSize.screenW;
    const hCss = phoneSize.screenH;
    return list.map(fx => {
      const p1 = mapDevicePointToOverlayCss(fx.x ?? displayW / 2, fx.y ?? displayH / 2, wCss, hCss, displayW, displayH);
      const p2 =
        fx.x2 !== undefined && fx.y2 !== undefined
          ? mapDevicePointToOverlayCss(fx.x2, fx.y2, wCss, hCss, displayW, displayH)
          : undefined;
      let box: { left: number; top: number; width: number; height: number } | undefined;
      if (fx.bounds) {
        const tl = mapDevicePointToOverlayCss(fx.bounds[0], fx.bounds[1], wCss, hCss, displayW, displayH);
        const br = mapDevicePointToOverlayCss(fx.bounds[2], fx.bounds[3], wCss, hCss, displayW, displayH);
        box = {
          left: tl.cssX,
          top: tl.cssY,
          width: Math.max(4, br.cssX - tl.cssX),
          height: Math.max(4, br.cssY - tl.cssY)
        };
      }
      return {
        id: fx.effectId,
        kind: fx.kind,
        x: Math.round(p1.cssX),
        y: Math.round(p1.cssY),
        ...(p2 ? { x2: Math.round(p2.cssX), y2: Math.round(p2.cssY) } : {}),
        ...(box ? { box } : {}),
        ...(fx.label ? { label: fx.label } : {})
      };
    });
  }, [deviceId, mcp.visualEffects, phoneSize.screenW, phoneSize.screenH, displayW, displayH]);

  const filteredLogcat = useMemo(() => {
    if (!deviceId) return [];
    const raw = mirror.logcatByDevice[deviceId] ?? [];
    const q = logcatSearch.trim().toLowerCase();
    return raw.filter(entry => {
      if (logcatFilter !== 'ALL' && entry.priority !== logcatFilter) return false;
      if (q && !`${entry.tag} ${entry.message}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [deviceId, mirror.logcatByDevice, logcatFilter, logcatSearch]);

  const shellLines = deviceId ? mirror.shellOutputByDevice[deviceId] ?? [] : [];
  const effectiveFps = workerStats.fps || metrics?.fps || 0;
  const phase: 'nodevice' | 'popped' | 'idle' | 'starting' | 'live' | 'error' = !selectedDevice
    ? 'nodevice'
    : poppedElsewhere
      ? 'popped'
      : session?.status === 'error'
      ? 'error'
      : mirroring || starting
        ? hasFrame
          ? 'live'
          : 'starting'
        : 'idle';

  const statusTone = phase === 'live' ? 'success' : phase === 'starting' ? 'warning' : phase === 'error' ? 'danger' : 'neutral';
  const statusLabel =
    phase === 'popped' ? 'Popped out' : phase === 'live' ? 'Live' : phase === 'starting' ? 'Connecting' : phase === 'error' ? 'Stopped' : phase === 'nodevice' ? 'No device' : 'Idle';

  return (
    <section className="mirror-pane" aria-label="Device Mirror">
      {/* Toolbar */}
      <header className="mirror-bar">
        <div className="mirror-bar__row">
          <div className="mirror-bar__left">
            <Badge tone={statusTone}>{statusLabel}</Badge>
            {popout ? (
              <span className="mirror-bar__device" title={selectedDevice?.serial}>
                {selectedDevice?.name ?? 'Waiting for device…'}
              </span>
            ) : devices.length > 0 ? (
              <select
                className="mirror-device-select"
                value={deviceId ?? ''}
                aria-label="Select mirrored device"
                onChange={e => selectMirrorDevice(e.target.value || null)}
              >
                {devices.map(d => (
                  <option key={d.serial} value={d.serial}>
                    {d.name} ({d.connection === 'wifi' ? 'Wi-Fi' : d.connection === 'emulator' ? 'Emulator' : 'USB'})
                  </option>
                ))}
              </select>
            ) : (
              <span className="mirror-bar__empty-title">Device Mirror</span>
            )}
            {selectedDevice?.androidVersion && (
              <span className="mirror-bar__meta">Android {selectedDevice.androidVersion}</span>
            )}
          </div>
          <div className="mirror-bar__actions">
            {selectedDevice && !popout && (
              <IconButton label="Pop out into its own window" size="sm" onClick={handlePopOut}>
                <PictureInPicture2 size={14} />
              </IconButton>
            )}
            {selectedDevice &&
              (mirroring ? (
                <Button size="sm" variant="danger" icon={<Square size={11} />} onClick={handleStopMirror}>
                  Stop
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Play size={11} />}
                  disabled={!isReady || starting}
                  loading={starting}
                  onClick={handleStartMirror}
                >
                  Mirror
                </Button>
              ))}
          </div>
        </div>

        <div className="mirror-bar__row mirror-bar__tools">
          {selectedDevice ? (
            <div className="mirror-zoom" aria-label="Mirror zoom">
              <button type="button" className="mirror-zoom__btn" aria-label="Zoom out" title="Zoom out" onClick={zoomOut}>
                <Minus size={12} />
              </button>
              <button
                type="button"
                className="mirror-zoom__val"
                title="Click for 100% pixel-perfect scale"
                onClick={() => updateZoom(1)}
              >
                {phoneSize.zoomLabel}
              </button>
              <button type="button" className="mirror-zoom__btn" aria-label="Zoom in" title="Zoom in" onClick={zoomIn}>
                <Plus size={12} />
              </button>
              <button
                type="button"
                className={`mirror-zoom__fit${zoom === 'fit' ? ' is-active' : ''}`}
                onClick={() => updateZoom('fit')}
              >
                Fit
              </button>
            </div>
          ) : (
            <span />
          )}

          <div className="mirror-bar__right">
          {/* Stream quality popover */}
          <div className="mirror-pop-wrap" ref={qualityPopRef}>
            <IconButton
              label="Stream quality preset"
              size="sm"
              active={qualityOpen}
              onClick={() => setQualityOpen(o => !o)}
            >
              <SlidersHorizontal size={14} />
            </IconButton>
            {qualityOpen && (
              <div className="mirror-pop" role="dialog" aria-label="Stream quality settings">
                <div className="mirror-pop__title">Stream quality</div>
                <div className="mirror-pop__row">
                  <span>Max resolution</span>
                  <div className="mirror-pop__pills">
                    {[
                      { v: 0, l: 'Native' },
                      { v: 1920, l: '1080p' },
                      { v: 1600, l: '900p' },
                      { v: 1280, l: '720p' }
                    ].map(opt => (
                      <button
                        key={opt.v}
                        type="button"
                        className={mirror.profile.maxSize === opt.v ? 'is-on' : ''}
                        onClick={() => updateStreamProfile({ maxSize: opt.v })}
                      >
                        {opt.l}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="mirror-pop__row">
                  <span>Codec</span>
                  <div className="mirror-pop__pills">
                    {(['h264', 'h265', 'av1'] as const).map(c => (
                      <button
                        key={c}
                        type="button"
                        className={mirror.profile.codec === c ? 'is-on' : ''}
                        onClick={() => updateStreamProfile({ codec: c })}
                      >
                        {c.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="mirror-pop__row">
                  <span>Target FPS</span>
                  <div className="mirror-pop__pills">
                    {[30, 60, 90, 120].map(f => (
                      <button
                        key={f}
                        type="button"
                        className={mirror.profile.targetFps === f ? 'is-on' : ''}
                        onClick={() => updateStreamProfile({ targetFps: f })}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="mirror-pop__row">
                  <span>Bitrate</span>
                  <div className="mirror-pop__pills">
                    {[
                      { v: 0, l: 'Auto' },
                      { v: 6, l: '6 Mb' },
                      { v: 12, l: '12 Mb' },
                      { v: 20, l: '20 Mb' }
                    ].map(b => (
                      <button
                        key={b.v}
                        type="button"
                        className={mirror.profile.bitrateMbps === b.v ? 'is-on' : ''}
                        onClick={() => updateStreamProfile({ bitrateMbps: b.v })}
                      >
                        {b.l}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="mirror-pop__check">
                  <input
                    type="checkbox"
                    checked={mirror.profile.audioEnabled}
                    onChange={e => updateStreamProfile({ audioEnabled: e.target.checked })}
                  />
                  <span>Route phone audio to PC (Opus)</span>
                </label>
                {mirroring && (
                  <div className="mirror-pop__note">Stop & restart mirroring to apply codec or audio changes.</div>
                )}
              </div>
            )}
          </div>

          <IconButton
            label="Toggle stream telemetry HUD"
            size="sm"
            active={hudVisible}
            onClick={() => setHudVisible(v => !v)}
          >
            <Activity size={14} />
          </IconButton>
          <IconButton
            label="Logcat & Quick ADB Shell"
            size="sm"
            active={drawerOpen}
            onClick={() => setDrawerOpen(o => !o)}
          >
            <Terminal size={14} />
          </IconButton>
          <IconButton
            label={mcp.status?.running ? `MCP Ready (${mcp.status.url})` : 'Connect AI Tools via MCP'}
            size="sm"
            active={Boolean(mcp.status?.running)}
            onClick={() => setConnectModalOpen(true)}
          >
            <Bot size={14} />
          </IconButton>

          {mirroring && mirror.profile.audioEnabled && (
            <div className="mirror-vol">
              <button
                type="button"
                className="mirror-vol__btn"
                title={audioMuted ? 'Unmute' : 'Mute'}
                onClick={() => {
                  const next = !audioMuted;
                  setAudioMuted(next);
                  audioPlayerRef.current?.setMuted(next);
                }}
              >
                {audioMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={audioMuted ? 0 : audioVolume}
                aria-label="Audio volume"
                onChange={e => {
                  const v = Number.parseFloat(e.target.value);
                  setAudioVolume(v);
                  audioPlayerRef.current?.setVolume(v);
                  if (v > 0 && audioMuted) {
                    setAudioMuted(false);
                    audioPlayerRef.current?.setMuted(false);
                  }
                }}
              />
            </div>
          )}
          </div>
        </div>
      </header>

      {/* Main viewport stage */}
      <div
        ref={stageRef}
        className={`mirror-stage${dragOver ? ' is-drag-over' : ''}`}
        onDragOver={e => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          if (!dragOver) setDragOver(true);
        }}
        onDragLeave={e => {
          if (e.relatedTarget instanceof Node && stageRef.current?.contains(e.relatedTarget)) return;
          setDragOver(false);
        }}
        onDrop={handleDrop}
      >
        {!selectedDevice ? (
          <div className="mirror-empty">
            <div className="mirror-empty__icon">
              <MonitorSmartphone size={24} />
            </div>
            <div className="mirror-empty__title">Device Mirror</div>
            <div className="mirror-empty__desc">
              Plug in an Android phone with USB debugging, pair via QR code on the left, or start an emulator to mirror its live screen here.
            </div>
            <div className="mirror-empty__note">Physical screen stays ON automatically while mirroring.</div>
          </div>
        ) : (
          <div className="mirror-stage__center">
            <div
              className={`mirror-phone${phase === 'idle' ? ' is-idle' : ''}`}
              style={{ width: phoneSize.width, height: phoneSize.height }}
            >
              <div
                ref={screenRef}
                className="mirror-screen"
                tabIndex={0}
                onContextMenu={e => e.preventDefault()}
                onKeyDown={handleKeyDown}
                onKeyUp={handleKeyUp}
              >
                <canvas ref={canvasRef} className="mirror-canvas" />

                {/* Live AI Agent visual overlay (tap pulse, swipe vector, highlight box) */}
                {mappedEffects.length > 0 && (
                  <svg
                    className="mirror-overlay"
                    width={phoneSize.screenW}
                    height={phoneSize.screenH}
                    viewBox={`0 0 ${Math.max(1, Math.round(phoneSize.screenW))} ${Math.max(1, Math.round(phoneSize.screenH))}`}
                    aria-hidden="true"
                  >
                    {mappedEffects.map(fx => (
                      <g key={fx.id}>
                        {fx.box && (
                          <rect
                            className="mirror-overlay__box"
                            x={fx.box.left}
                            y={fx.box.top}
                            width={fx.box.width}
                            height={fx.box.height}
                            rx={6}
                          />
                        )}
                        {(fx.kind === 'swipe' || fx.kind === 'scroll') && fx.x2 !== undefined && fx.y2 !== undefined ? (
                          <>
                            <line className="mirror-overlay__line" x1={fx.x} y1={fx.y} x2={fx.x2} y2={fx.y2} />
                            <circle className="mirror-overlay__dot" cx={fx.x} cy={fx.y} r={5} />
                            <circle className="mirror-overlay__ring" cx={fx.x2} cy={fx.y2} r={14} />
                          </>
                        ) : (
                          <>
                            <circle className="mirror-overlay__ring" cx={fx.x} cy={fx.y} r={16} />
                            <circle className="mirror-overlay__dot" cx={fx.x} cy={fx.y} r={4} />
                          </>
                        )}
                        {fx.label && (
                          <g transform={`translate(${Math.min(phoneSize.screenW - 96, fx.x + 12)}, ${Math.max(18, fx.y - 10)})`}>
                            <rect className="mirror-overlay__tag-bg" width={92} height={18} rx={4} />
                            <text className="mirror-overlay__tag-txt" x={6} y={13}>
                              {fx.label.slice(0, 14)}
                            </text>
                          </g>
                        )}
                      </g>
                    ))}
                  </svg>
                )}

                {/* Connecting / idle / error overlays */}
                {phase === 'popped' && (
                  <div className="mirror-overlay-msg">
                    <ExternalLink size={20} />
                    <span>Mirroring in a separate window</span>
                    <div className="mirror-overlay-msg__actions">
                      <Button size="sm" variant="secondary" onClick={handlePopOut}>
                        Show window
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => deviceId && void window.projectHubAPI.mirrorClosePopOut(deviceId)}
                      >
                        Bring back here
                      </Button>
                    </div>
                  </div>
                )}

                {phase === 'starting' && (
                  <div className="mirror-overlay-msg">
                    <LoaderCircle size={20} className="spin" />
                    <span>Starting screen stream…</span>
                    <small>Screen stays ON on phone</small>
                  </div>
                )}

                {phase === 'idle' && (
                  <div className="mirror-overlay-msg mirror-overlay-msg--idle">
                    <button
                      type="button"
                      className="mirror-start-btn"
                      disabled={!isReady || starting}
                      onClick={handleStartMirror}
                    >
                      <Play size={16} />
                      <span>{isReady ? `Mirror ${selectedDevice.name}` : 'Authorize phone on device'}</span>
                    </button>
                    <small>Drop .apk to install · Physical screen stays ON</small>
                  </div>
                )}

                {phase === 'error' && (
                  <div className="mirror-overlay-msg mirror-overlay-msg--error">
                    <span>Stream disconnected</span>
                    <small>{session?.errorMessage || 'Device link interrupted'}</small>
                    <Button size="sm" variant="primary" icon={<Play size={11} />} onClick={handleStartMirror}>
                      Reconnect
                    </Button>
                  </div>
                )}

                {dragOver && (
                  <div className="mirror-drop-mask">
                    <Upload size={20} />
                    <span>Drop .apk to install</span>
                    <small>Other files push to /sdcard/Download</small>
                  </div>
                )}
              </div>
            </div>

            <DeviceMirrorRail
              disabled={!isReady || poppedElsewhere}
              isMirroring={mirroring && !poppedElsewhere}
              isRecording={isRecording}
              recordingSupported={recordingSupported}
              onPressKey={(k: AndroidKeyCode) => deviceId && void window.projectHubAPI.mirrorPressAndroidKey(deviceId, k)}
              onRotate={() => deviceId && void window.projectHubAPI.mirrorRotate(deviceId)}
              onExpandNotifications={() => deviceId && void window.projectHubAPI.mirrorExpandNotifications(deviceId)}
              onScreenshot={() => void handleScreenshot()}
              onToggleRecord={() => void handleToggleRecord()}
              onPullFile={() => setPullPromptOpen(true)}
            />
          </div>
        )}

        {/* HUD Pill */}
        {hudVisible && mirroring && hasFrame && !poppedElsewhere && (
          <div className="mirror-hud">
            <span>{effectiveFps} fps</span>
            <span className="mirror-hud__sep">·</span>
            <span>{displayW}×{displayH}</span>
            <span className="mirror-hud__sep">·</span>
            <span>{workerStats.codec.toUpperCase()}</span>
            {metrics && metrics.bitrateMbps > 0 && (
              <>
                <span className="mirror-hud__sep">·</span>
                <span>{metrics.bitrateMbps} Mb/s</span>
              </>
            )}
            <span className="mirror-hud__sep">·</span>
            <span>{workerStats.decodeLatencyMs || metrics?.decodeLatencyMs || 0} ms</span>
          </div>
        )}

        {/* Pull file prompt overlay inside stage */}
        {pullPromptOpen && (
          <form className="mirror-pull-form" onSubmit={handlePullSubmit}>
            <span className="mirror-pull-form__label">Pull device file path</span>
            <input
              className="input"
              value={pullRemotePath}
              onChange={e => setPullRemotePath(e.target.value)}
              placeholder="/sdcard/Download/example.txt"
              autoFocus
            />
            <Button size="sm" variant="primary" type="submit">
              Save As
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setPullPromptOpen(false)}>
              Cancel
            </Button>
          </form>
        )}
      </div>

      {/* Collapsible Logcat & Quick ADB Shell Drawer */}
      {drawerOpen && (
        <div className="mirror-drawer">
          <div className="mirror-drawer__head">
            <div className="mirror-drawer__tabs">
              <button
                type="button"
                className={drawerTab === 'logcat' ? 'is-on' : ''}
                onClick={() => setDrawerTab('logcat')}
              >
                Logcat
              </button>
              <button
                type="button"
                className={drawerTab === 'shell' ? 'is-on' : ''}
                onClick={() => setDrawerTab('shell')}
              >
                ADB Shell
              </button>
            </div>
            {drawerTab === 'logcat' && (
              <div className="mirror-drawer__filters">
                <select
                  className="mirror-drawer__select"
                  value={logcatFilter}
                  onChange={e => setLogcatFilter(e.target.value as LogcatPriority | 'ALL')}
                >
                  <option value="ALL">All levels</option>
                  <option value="E">Error</option>
                  <option value="W">Warn</option>
                  <option value="I">Info</option>
                  <option value="D">Debug</option>
                </select>
                <input
                  className="mirror-drawer__search"
                  placeholder="Filter tag or message…"
                  value={logcatSearch}
                  onChange={e => setLogcatSearch(e.target.value)}
                />
                {deviceId && (
                  <Button size="sm" variant="ghost" onClick={() => clearLogcat(deviceId)}>
                    Clear
                  </Button>
                )}
              </div>
            )}
          </div>

          {drawerTab === 'logcat' ? (
            <div className="mirror-drawer__body">
              {filteredLogcat.length === 0 ? (
                <div className="mirror-drawer__empty">Waiting for Android logcat output…</div>
              ) : (
                filteredLogcat.slice(-150).map(entry => (
                  <div key={entry.id} className={`mirror-log-row mirror-log-row--${entry.priority}`}>
                    <span className="mirror-log-row__lvl">{entry.priority}</span>
                    <span className="mirror-log-row__tag">{entry.tag}</span>
                    <span className="mirror-log-row__msg">{entry.message}</span>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="mirror-shell">
              <div className="mirror-drawer__body">
                {shellLines.length === 0 ? (
                  <div className="mirror-drawer__empty">Run a quick ADB shell command (e.g. `wm size` or `pm list packages -3`).</div>
                ) : (
                  shellLines.map((line, i) => (
                    <pre key={i} className="mirror-shell__line">
                      {line}
                    </pre>
                  ))
                )}
              </div>
              <form
                className="mirror-shell__input-row"
                onSubmit={e => {
                  e.preventDefault();
                  if (!deviceId || !shellInput.trim()) return;
                  const cmd = shellInput.trim();
                  setShellInput('');
                  void runDeviceShellCommand(deviceId, cmd);
                }}
              >
                <span className="mirror-shell__prompt">$</span>
                <input
                  className="mirror-shell__input"
                  placeholder={isReady ? 'Enter adb shell command and press Enter…' : 'Connect a ready device first'}
                  disabled={!isReady}
                  value={shellInput}
                  onChange={e => setShellInput(e.target.value)}
                />
              </form>
            </div>
          )}
        </div>
      )}

      <Dialog
        open={Boolean(shot)}
        onClose={closeShot}
        wide
        icon={<Camera size={16} />}
        title="Screenshot"
        description={shot ? `${selectedDevice?.name ?? 'Device'} · ${shot.widthPx}×${shot.heightPx}` : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={closeShot}>
              Close
            </Button>
            <Button variant="secondary" icon={<Download size={13} />} onClick={() => void saveShot()}>
              Save as…
            </Button>
            <Button
              variant="primary"
              icon={shotCopied ? <Check size={13} /> : <Copy size={13} />}
              onClick={() => void copyShot()}
            >
              {shotCopied ? 'Copied' : 'Copy to clipboard'}
            </Button>
          </>
        }
      >
        {shot && (
          <div className="mirror-shot">
            <img src={shot.url} alt="Device screenshot" draggable={false} />
          </div>
        )}
      </Dialog>
    </section>
  );
};
