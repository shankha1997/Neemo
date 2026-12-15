import React, { useEffect, useRef, useState } from 'react';

export const AGENT_ACTIONS = ['click', 'type', 'scroll', 'navigate', 'eval', 'reload'] as const;
export type AgentAction = (typeof AGENT_ACTIONS)[number];

/** Pill text after the agent's name. */
const VERBS: Record<AgentAction, string> = {
  click: 'clicking',
  type: 'typing',
  scroll: 'scrolling',
  navigate: 'navigating',
  eval: 'running a script',
  reload: 'reloading'
};

export interface AgentPointer {
  /** Position in px inside the page area (page CSS px × zoom). */
  readonly x: number;
  readonly y: number;
  readonly action: AgentAction;
  /** The MCP client's name from its handshake (clientInfo.name), e.g. "claude-code". */
  readonly agent?: string;
  /** What the agent is doing, in a few words (agentActivityText() in main). */
  readonly message?: string;
  /** Glide time to (x, y), from main (it waits the same time before acting); 0 = stay put. */
  readonly durationMs: number;
  /** Changes on every move, so the same spot clicked twice still ripples. */
  readonly seq: number;
}

const IDLE_HIDE_MS = 2500;
/** Room the bubble needs to the right of / above the cursor before it flips to the other side. */
const BUBBLE_ROOM_X = 300;
const BUBBLE_ROOM_Y = 64;
/** Room the name pill needs below the cursor before it moves above the arrow. */
const LABEL_ROOM_BOTTOM = 44;

/** Display names for the clientInfo.name values the common AI tools send; anything else is shown as sent. */
const KNOWN_AGENTS: Record<string, string> = {
  'claude-code': 'Claude Code',
  'claude-ai': 'Claude',
  'cursor-vscode': 'Cursor',
  'visual studio code': 'VS Code Copilot',
  antigravity: 'Antigravity',
  grok: 'Grok'
};

export function agentDisplayName(name?: string): string {
  const raw = (name ?? '').trim();
  if (!raw || raw === 'Unknown MCP Client') return 'AI';
  return KNOWN_AGENTS[raw.toLowerCase()] ?? raw.slice(0, 32);
}

/**
 * The AI agent's cursor over the page: drawn by the simulator window on top of the <webview>,
 * never injected into the page, so page scripts and the DOM the agent inspects stay untouched.
 * A name pill sits below the arrow and a speech bubble above it says what the agent is doing.
 */
export function AgentCursor({ pointer }: { pointer: AgentPointer | null }) {
  const [visible, setVisible] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!pointer) return;
    setVisible(true);
    const t = window.setTimeout(() => setVisible(false), IDLE_HIDE_MS);
    return () => window.clearTimeout(t);
  }, [pointer]);

  if (!pointer) return null;
  const name = agentDisplayName(pointer.agent);
  const width = rootRef.current?.clientWidth ?? Infinity;
  const flipX = pointer.x > width - BUBBLE_ROOM_X;
  const flipY = pointer.y < BUBBLE_ROOM_Y;
  const flipB = pointer.y > (rootRef.current?.clientHeight ?? Infinity) - LABEL_ROOM_BOTTOM;
  return (
    <>
      <div ref={rootRef} className={`sim-agent${visible ? ' is-active' : ''}`} aria-hidden="true">
        <div
          className={`sim-agent-cursor${flipX ? ' flip-x' : ''}${flipY ? ' flip-y' : ''}${flipB ? ' flip-b' : ''}`}
          style={{ transform: `translate(${pointer.x}px, ${pointer.y}px)`, transitionDuration: `${pointer.durationMs}ms` }}
        >
          {/* Ripple on arrival for interactive pointer actions. */}
          {(pointer.action === 'click' || pointer.action === 'type' || pointer.action === 'scroll') && (
            <span key={pointer.seq} className="sim-agent-ripple" style={{ animationDelay: `${pointer.durationMs}ms` }} />
          )}
          <svg width="22" height="22" viewBox="0 0 24 24">
            <path d="M3 2.5 20.5 10l-7.6 2.3L10 20.5z" fill="var(--accent)" stroke="#fff" strokeWidth="1.6" strokeLinejoin="round" />
          </svg>
          <span className="sim-agent-label">{name} {VERBS[pointer.action]}</span>
          {pointer.message && (
            <span key={`b${pointer.seq}`} className="sim-agent-bubble">
              {pointer.message}
            </span>
          )}
        </div>
      </div>
      <span className="sim-agent-sr" role="status">
        {visible && pointer.message ? `${name}: ${pointer.message}` : ''}
      </span>
    </>
  );
}
