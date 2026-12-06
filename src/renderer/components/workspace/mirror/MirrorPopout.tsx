import React, { useEffect } from 'react';
import { MonitorSmartphone } from 'lucide-react';
import { Toaster } from '../../layout/Toaster';
import { McpApprovalDialog } from '../../mcp/McpApprovalDialog';
import { McpConnectDialog } from '../../mcp/McpConnectDialog';
import { WindowControls } from '../../ui/WindowControls';
import { refreshDeviceDetails } from '../../../store/mirror';
import { useDevices } from '../../../store/devices';
import { DeviceMirrorPanel } from './DeviceMirrorPanel';

/**
 * The Device Mirror in its own window (opened with the pop-out button; the
 * window loads the app page with `?mirror=<serial>`). Closing it hands the
 * stream back to the app window's Devices tab.
 */
export const MirrorPopout: React.FC<{ deviceId: string }> = ({ deviceId }) => {
  const snap = useDevices();
  const devices = snap?.devices ?? [];
  const device = devices.find(d => d.serial === deviceId);

  useEffect(() => {
    void refreshDeviceDetails(deviceId);
  }, [deviceId]);

  useEffect(() => {
    document.title = device ? `${device.name} · Device Mirror` : 'Device Mirror';
  }, [device]);

  return (
    <div className="mirror-popout">
      <div className="mirror-popout__titlebar">
        <MonitorSmartphone size={14} />
        <span>{device?.name ?? 'Device Mirror'}</span>
      </div>
      <div className="mirror-popout__body">
        <DeviceMirrorPanel devices={devices} lockedDeviceId={deviceId} />
      </div>
      {/* An agent's approval prompt and the panel's MCP button must work in this window too. */}
      <McpConnectDialog />
      <McpApprovalDialog />
      <Toaster />
      <WindowControls />
    </div>
  );
};
