import React from 'react';
import { Home, Smartphone, Boxes, Cable, ScrollText, Settings, FolderOpen, ChevronRight, Bot, Plug, Send, Activity } from 'lucide-react';
import { useProjectHub, View } from '../../context/ProjectHubContext';
import { LogoMark } from '../../assets/Logo';
import { folderName, projectName, projectPort } from '../../lib/format';
import { setConnectModalOpen, useMcpState } from '../../store/mcp';

type NavName = 'overview' | 'projects' | 'devices' | 'ports' | 'logs' | 'api' | 'resources' | 'mcp' | 'settings';
type NavItem = {
  name: NavName;
  label: string;
  icon: React.ReactNode;
  count?: number;
  live?: boolean;
};

export const Sidebar: React.FC = () => {
  const { view, navigate, projects, settings, selectDirectory, openProject, portForwards } = useProjectHub();
  const mcp = useMcpState();

  const live = projects.filter(p => p.status === 'running' || p.status === 'starting' || p.status === 'stopping');
  const activeName: string = view.name === 'project' ? 'projects' : view.name;

  const groups: Array<{ title?: string; items: NavItem[] }> = [
    {
      items: [
        { name: 'overview', label: 'Home', icon: <Home size={17} /> },
        {
          name: 'projects',
          label: 'Projects',
          icon: <Boxes size={17} />,
          count: projects.length
        },
        { name: 'devices', label: 'Devices', icon: <Smartphone size={17} /> }
      ]
    },
    {
      title: 'Tools',
      items: [
        {
          name: 'ports',
          label: 'Port inspector',
          icon: <Cable size={17} />,
          count: portForwards.length || undefined,
          live: portForwards.length > 0
        },
        { name: 'logs', label: 'Output', icon: <ScrollText size={17} /> },
        { name: 'api', label: 'API Client', icon: <Send size={17} /> },
        { name: 'resources', label: 'Resources', icon: <Activity size={17} /> }
      ]
    },
    {
      title: 'Workspace',
      items: [
        {
          name: 'mcp',
          label: 'AI Agents',
          icon: <Bot size={17} />,
          count: mcp.records.length || undefined,
          live: Boolean(mcp.status?.running)
        },
        { name: 'settings', label: 'Settings', icon: <Settings size={17} /> }
      ]
    }
  ];

  return (
    <aside className="sidebar">
      <div className="sidebar__brand">
        <LogoMark />
        <span className="brand-name">Neemo</span>
      </div>

      <div className="sidebar__scroll">
        {groups.map((group, g) => {
          // Each group slides its own highlight (--nav-index steps are per group).
          const activeIndex = group.items.findIndex(item => item.name === activeName);
          return (
            <div key={g} className={group.title ? 'sidebar__section' : undefined}>
              {group.title && <div className="sidebar__section-title">{group.title}</div>}
              <nav
                className="nav"
                aria-label={group.title || 'Main'}
                style={
                  {
                    '--nav-index': Math.max(activeIndex, 0)
                  } as React.CSSProperties
                }
              >
                {activeIndex >= 0 && <span className="nav__indicator" aria-hidden="true" />}
                {group.items.map(item => (
                  <button
                    key={item.name}
                    type="button"
                    className={`nav__item${activeName === item.name ? ' is-active' : ''}`}
                    onClick={() => navigate({ name: item.name } as View)}
                    aria-current={activeName === item.name ? 'page' : undefined}
                  >
                    <span className="nav__icon">{item.icon}</span>
                    {item.label}
                    {item.count !== undefined && item.count > 0 && (
                      <span className={`nav__count${item.live ? ' nav__count--live' : ''}`}>{item.count}</span>
                    )}
                  </button>
                ))}
              </nav>
            </div>
          );
        })}

        <div className="sidebar__section">
          <div className="sidebar__section-title">
            <span>Running</span>
            {live.length > 0 && <span className="tnum">{live.length}</span>}
          </div>
          {live.length === 0 ? (
            <div className="run-empty">Nothing running yet</div>
          ) : (
            live.map(p => (
              <button
                key={p.id}
                type="button"
                className={`run-item${view.name === 'project' && view.projectId === p.id ? ' is-active' : ''}`}
                onClick={() => openProject(p.id)}
                title={`${projectName(p)} — ${p.status}`}
              >
                <span className={`dot dot--${p.status}`} />
                <span className="truncate">{projectName(p)}</span>
                <span className="run-item__port">:{projectPort(p)}</span>
              </button>
            ))
          )}
        </div>
      </div>

      <div className="sidebar__footer">
        <button
          type="button"
          className="mcp-pill"
          onClick={() => setConnectModalOpen(true)}
          title={mcp.status?.running ? `MCP server listening at ${mcp.status.url}` : 'Configure AI MCP connection'}
        >
          <span className={`dot dot--${mcp.status?.running ? 'running' : 'stopped'}`} />
          <span className="mcp-pill__label">{mcp.status?.running ? `MCP :${mcp.status.port}` : 'MCP Server'}</span>
          <Plug size={12} className="mcp-pill__icon" />
        </button>
        <button
          type="button"
          className="workspace-card"
          onClick={() => (settings?.activeRootDirectory ? navigate({ name: 'settings' }) : selectDirectory())}
          title={settings?.activeRootDirectory || 'Choose a projects folder'}
        >
          <span className="workspace-card__icon">
            <FolderOpen size={15} />
          </span>
          <span className="grow">
            <div className="workspace-card__name truncate">
              {settings?.activeRootDirectory ? folderName(settings.activeRootDirectory) : 'No folder selected'}
            </div>
            <div className="workspace-card__path truncate">{settings?.activeRootDirectory || 'Choose where your projects live'}</div>
          </span>
          <ChevronRight size={14} className="subtle" />
        </button>
      </div>
    </aside>
  );
};
