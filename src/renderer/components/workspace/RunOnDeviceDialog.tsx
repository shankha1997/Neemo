import React, { useState } from 'react';
import { Play, Smartphone } from 'lucide-react';
import { MobileDevice } from '../../../shared/types';
import { useHubActions, useProjectHub } from '../../context/ProjectHubContext';
import { closeDevicePicker, runProjectOnDevice, useDevicePicker, useDevices } from '../../store/devices';
import { projectName } from '../../lib/format';
import { Badge, Button, Dialog, EmptyState } from '../ui';
import { connectionLabel, DeviceIcon, stateLabel } from './DevicesTab';

/** Mounted once in App: lets the user pick which phone a mobile project runs on. */
export const RunOnDeviceDialog: React.FC = () => {
  const projectId = useDevicePicker();
  return projectId ? <Picker projectId={projectId} /> : null;
};

const Picker: React.FC<{ projectId: string }> = ({ projectId }) => {
  const { projects } = useProjectHub();
  const { startProject, toast, navigate } = useHubActions();
  const snap = useDevices(); // polls only while the picker is open
  const [busy, setBusy] = useState(false);
  const project = projects.find(p => p.id === projectId);
  if (!project) return null;

  const devices = snap?.devices ?? [];
  const reactNative = project.framework === 'react-native';
  const metroLive = project.status === 'running' || project.status === 'starting';

  const pick = async (device: MobileDevice) => {
    setBusy(true);
    closeDevicePicker();
    navigate({ name: 'devices', projectId: project.id }); // the build banner lives there
    await runProjectOnDevice(project, device.serial, startProject, toast);
  };

  return (
    <Dialog
      open
      onClose={closeDevicePicker}
      icon={<Smartphone size={18} />}
      title="Run on device"
      description={`Choose where ${projectName(project)} should run.`}
      footer={
        <>
          {reactNative && !metroLive && (
            <Button
              variant="ghost"
              icon={<Play size={13} />}
              onClick={() => {
                closeDevicePicker();
                void startProject(project.id);
              }}
            >
              Start Metro only
            </Button>
          )}
          <span className="grow" />
          <Button variant="secondary" onClick={closeDevicePicker}>
            Cancel
          </Button>
        </>
      }
    >
      {!snap ? (
        <div className="subtle">Looking for devices…</div>
      ) : snap.tools && !snap.tools.available ? (
        <div className="callout callout--danger">{snap.tools.error}</div>
      ) : devices.length === 0 ? (
        <EmptyState
          icon={<Smartphone size={22} />}
          title="No device connected"
          text="Plug in a phone with USB debugging on, pair one over Wi-Fi, or start an emulator."
          actions={
            <Button
              onClick={() => {
                closeDevicePicker();
                navigate({ name: 'devices', projectId: project.id });
              }}
            >
              Connect a device
            </Button>
          }
        />
      ) : (
        <div className="device-list">
          {devices.map(d => {
            const ready = d.state === 'device';
            return (
              <button
                key={d.serial}
                type="button"
                className="device-row device-row--pick"
                disabled={!ready || busy}
                onClick={() => pick(d)}
                data-testid="device-pick"
              >
                <span className={`device-row__icon${ready ? ' is-ready' : ''}`}>
                  <DeviceIcon device={d} />
                </span>
                <div className="device-row__main">
                  <div className="device-row__name truncate">{d.name}</div>
                  <div className="device-row__meta">
                    {d.androidVersion && <span>Android {d.androidVersion}</span>}
                    <span>{connectionLabel(d)}</span>
                    <span className="mono truncate">{d.serial}</span>
                  </div>
                </div>
                {ready ? (
                  <Play size={14} className="device-row__go" />
                ) : (
                  <Badge tone={d.state === 'unauthorized' ? 'warning' : 'neutral'}>{stateLabel(d.state)}</Badge>
                )}
              </button>
            );
          })}
        </div>
      )}
    </Dialog>
  );
};
