import type { NeemoSimAPI } from '../preload/simulator';

declare global {
  interface Window {
    neemoSim: NeemoSimAPI;
  }
}

export {};
