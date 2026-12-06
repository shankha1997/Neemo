import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Play,
  Square,
  Globe,
  Home,
  Smartphone,
  Boxes,
  Cable,
  ScrollText,
  Settings,
  Bot,
  Plug,
  RefreshCw,
  FolderOpen,
  SunMoon,
  Activity,
  SquareTerminal,
  RotateCw,
  Send
} from 'lucide-react';
import { useProjectHub } from '../../context/ProjectHubContext';
import { FrameworkIcon } from '../../assets/FrameworkIcons';
import { frameworkLabel, matchesQuery, projectName, projectPort } from '../../lib/format';
import { setConnectModalOpen } from '../../store/mcp';
import { Kbd } from '../ui';

interface Command {
  id: string;
  group: string;
  title: string;
  description?: string;
  icon: React.ReactNode;
  keywords: string;
  hint?: string;
  run: () => void;
}

export const CommandPalette: React.FC = () => {
  const ctx = useProjectHub();
  const { paletteOpen, setPaletteOpen, projects } = ctx;
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (paletteOpen) {
      setQuery('');
      setActive(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [paletteOpen]);

  const commands = useMemo<Command[]>(() => {
    if (!paletteOpen) return [];
    const list: Command[] = [];
    const sorted = [...projects].sort((a, b) => {
      const live = (p: typeof a) => (p.status === 'running' ? 0 : 1);
      return live(a) - live(b) || (b.lastUsed || 0) - (a.lastUsed || 0) || projectName(a).localeCompare(projectName(b));
    });

    for (const p of sorted) {
      const name = projectName(p);
      const running = p.status === 'running' || p.status === 'starting';
      const kw = `${name} ${p.name} ${p.technology} ${p.framework} ${projectPort(p)} ${p.path}`;
      list.push({
        id: `open-${p.id}`,
        group: 'Projects',
        title: name,
        description: `${frameworkLabel(p)} · :${projectPort(p)}${running ? ' · running' : ''}`,
        icon: <FrameworkIcon framework={p.framework} size={16} />,
        keywords: kw,
        run: () => ctx.openProject(p.id)
      });
      if (running) {
        list.push({
          id: `browser-${p.id}`,
          group: 'Actions',
          title: `Open ${name} in Neemo browser`,
          icon: <Globe size={15} />,
          keywords: `open browser view ${kw}`,
          run: () => ctx.openInBrowser(p)
        });
        list.push({
          id: `network-${p.id}`,
          group: 'Actions',
          title: `Inspect network of ${name}`,
          icon: <Activity size={15} />,
          keywords: `network requests api inspect ${kw}`,
          run: () => ctx.openProject(p.id, 'network')
        });
        list.push({
          id: `restart-${p.id}`,
          group: 'Actions',
          title: `Restart ${name}`,
          icon: <RotateCw size={15} />,
          keywords: `restart reload ${kw}`,
          run: () => ctx.restartProject(p.id)
        });
        list.push({
          id: `stop-${p.id}`,
          group: 'Actions',
          title: `Stop ${name}`,
          icon: <Square size={14} />,
          keywords: `stop kill ${kw}`,
          run: () => ctx.stopProject(p.id)
        });
      } else {
        list.push({
          id: `start-${p.id}`,
          group: 'Actions',
          title: `Start ${name}`,
          icon: <Play size={15} />,
          keywords: `start run launch ${kw}`,
          run: () => ctx.startProject(p.id)
        });
      }
      list.push({
        id: `terminal-${p.id}`,
        group: 'Actions',
        title: `Open terminal in ${name}`,
        icon: <SquareTerminal size={15} />,
        keywords: `terminal shell cmd ${kw}`,
        run: () => ctx.openTerminal(p.path)
      });
    }

    const nav: Array<[string, string, React.ReactNode, () => void, string?]> = [
      ['Go to Home', 'overview home dashboard', <Home size={15} />, () => ctx.navigate({ name: 'overview' })],
      ['Go to Projects', 'projects list all', <Boxes size={15} />, () => ctx.navigate({ name: 'projects' })],
      ['Go to Devices', 'devices android phone emulator mirror adb', <Smartphone size={15} />, () => ctx.navigate({ name: 'devices' })],
      ['Go to Port inspector', 'ports listening process free kill forward share tunnel lan', <Cable size={15} />, () => ctx.navigate({ name: 'ports' })],
      ['Go to Output', 'logs output terminal console', <ScrollText size={15} />, () => ctx.navigate({ name: 'logs' })],
      ['Go to API Client', 'api client postman bruno curl request http rest send', <Send size={15} />, () => ctx.navigate({ name: 'api' })],
      ['Go to Resources', 'resources cpu memory ram disk usage performance graph', <Activity size={15} />, () => ctx.navigate({ name: 'resources' })],
      ['Go to AI Agents (MCP)', 'mcp ai agents antigravity claude cursor', <Bot size={15} />, () => ctx.navigate({ name: 'mcp' })],
      ['Connect AI Tool (MCP)', 'mcp connect claude cursor antigravity vscode', <Plug size={15} />, () => setConnectModalOpen(true)],
      ['Open Settings', 'settings preferences config', <Settings size={15} />, () => ctx.navigate({ name: 'settings' }), 'Ctrl ,'],
      ['Rescan projects folder', 'rescan scan refresh discover', <RefreshCw size={15} />, () => ctx.scanProjects()],
      ['Change projects folder', 'folder directory root workspace', <FolderOpen size={15} />, () => ctx.selectDirectory()],
      [
        'Toggle light / dark theme',
        'theme dark light appearance',
        <SunMoon size={15} />,
        () => ctx.saveSettings({ theme: ctx.resolvedTheme === 'dark' ? 'light' : 'dark' }, { silent: true })
      ]
    ];
    for (const [title, keywords, icon, run, hint] of nav) {
      list.push({ id: `nav-${title}`, group: 'Navigation', title, keywords: `${title} ${keywords}`, icon, run, hint });
    }
    return list;
  }, [paletteOpen, projects, ctx]);

  const results = useMemo(() => {
    const q = query.trim();
    const filtered = q ? commands.filter(c => matchesQuery(`${c.title} ${c.keywords}`, q)) : commands.filter(c => c.group !== 'Actions');
    return filtered.slice(0, 60);
  }, [commands, query]);

  useEffect(() => setActive(0), [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!paletteOpen) return null;

  const run = (c: Command | undefined) => {
    if (!c) return;
    setPaletteOpen(false);
    c.run();
  };

  let lastGroup = '';
  return (
    <div className="palette-backdrop" onMouseDown={e => e.target === e.currentTarget && setPaletteOpen(false)}>
      <div className="palette" role="dialog" aria-label="Command palette">
        <div className="palette__input">
          <Search size={17} className="subtle" />
          <input
            ref={inputRef}
            value={query}
            placeholder="Search projects, actions and pages…"
            spellCheck={false}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive(a => Math.min(results.length - 1, a + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive(a => Math.max(0, a - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                run(results[active]);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setPaletteOpen(false);
              }
            }}
          />
        </div>
        <div className="palette__list" ref={listRef}>
          {results.length === 0 && <div className="empty__text" style={{ padding: 24, textAlign: 'center', margin: '0 auto' }}>No matches for “{query}”</div>}
          {results.map((c, i) => {
            const header = c.group !== lastGroup ? <div className="palette__group">{c.group}</div> : null;
            lastGroup = c.group;
            return (
              <React.Fragment key={c.id}>
                {header}
                <button
                  type="button"
                  data-index={i}
                  className={`palette__item${i === active ? ' is-active' : ''}`}
                  onMouseMove={() => setActive(i)}
                  onClick={() => run(c)}
                >
                  <span className="palette__item-icon">{c.icon}</span>
                  <span className="grow">
                    <div className="truncate">{c.title}</div>
                    {c.description && <div className="palette__item-desc truncate">{c.description}</div>}
                  </span>
                  {c.hint && <span className="palette__item-hint">{c.hint}</span>}
                </button>
              </React.Fragment>
            );
          })}
        </div>
        <div className="palette__footer">
          <span>
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> navigate
          </span>
          <span>
            <Kbd>Enter</Kbd> run
          </span>
          <span>
            <Kbd>Esc</Kbd> close
          </span>
          <span className="spacer" />
          <span>Type a project name to see its actions</span>
        </div>
      </div>
    </div>
  );
};
