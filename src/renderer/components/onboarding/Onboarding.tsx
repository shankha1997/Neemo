import React from 'react';
import { Activity, FolderOpen, Rocket, Share2 } from 'lucide-react';
import { useProjectHub, useScanProgress } from '../../context/ProjectHubContext';
import { LogoMark } from '../../assets/Logo';
import { Button, Switch } from '../ui';
import { useStartup } from '../../store/startup';

export const Onboarding: React.FC<{ onSkip: () => void }> = ({ onSkip }) => {
  const { selectDirectory, isScanning } = useProjectHub();
  const scanProgress = useScanProgress();
  const startup = useStartup();

  return (
    <div className="onboarding">
      <div className="onboarding__card">
        <LogoMark size={72} className="onboarding__logo" />
        <div>
          <h1 className="onboarding__title">Welcome to Neemo</h1>
          <p className="onboarding__text" style={{ marginTop: 8 }}>
            Run all your dev servers from one place, open them in a browser with DevTools built in, and inspect every API call exactly as it
            was sent.
          </p>
        </div>

        <div className="onboarding__features">
          <div className="onboarding__feature">
            <Rocket size={17} />
            <strong>One-click start</strong>
            Angular, React, Next.js, Vue, .NET, Python and more — detected automatically.
          </div>
          <div className="onboarding__feature">
            <Activity size={17} />
            <strong>Exact network capture</strong>
            Real headers, cookies and bodies. Copy as cURL straight into Bruno.
          </div>
          <div className="onboarding__feature">
            <Share2 size={17} />
            <strong>Share instantly</strong>
            Open your app on a phone over Wi-Fi or through a public dev tunnel.
          </div>
        </div>

        {isScanning ? (
          <div className="col" style={{ width: '100%', gap: 10, alignItems: 'center' }}>
            <div className="progress-line">
              <div className="progress-line__bar" />
            </div>
            <span className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
              Looking for projects… {scanProgress ? `${scanProgress.discoveredCount} found` : ''}
            </span>
          </div>
        ) : (
          <div className="col" style={{ width: '100%', maxWidth: 360, gap: 10 }}>
            <Button variant="primary" size="lg" block icon={<FolderOpen size={17} />} onClick={() => selectDirectory()}>
              Choose your projects folder
            </Button>
            <button type="button" className="link-btn" style={{ alignSelf: 'center', color: 'var(--text-3)' }} onClick={onSkip}>
              Skip for now
            </button>
          </div>
        )}

        {startup.status?.supported && (
          <div className="onboarding__startup">
            <Switch
              size="sm"
              checked={startup.status.enabled}
              onChange={v => void startup.setEnabled(v)}
              label="Open Neemo when Windows starts"
              title="You can change this later in Settings"
            />
          </div>
        )}
      </div>
    </div>
  );
};
