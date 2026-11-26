import React, { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Github, LoaderCircle } from 'lucide-react';
import { useProjectHub } from '../../context/ProjectHubContext';
import { copyText } from '../../lib/format';
import { tunnelActions, useTunnelStatus } from '../../store/tunnel';
import { Button, Dialog } from '../ui';

/**
 * Shown whenever the bundled dev tunnel CLI waits for a GitHub device-code sign-in
 * (creating a public link while signed out, or "Sign in with GitHub" on the Sharing tab).
 * Closes on its own once the CLI reports the sign-in finished.
 */
export const TunnelSignInDialog: React.FC = () => {
  const status = useTunnelStatus();
  const { openExternal } = useProjectHub();
  const login = status.login;
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    setCopied(false);
    if (!login) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [login?.userCode]);

  if (!login) return null;

  const remaining = Math.max(0, 15 * 60 - Math.floor((now - login.startedAt) / 1000));
  const mm = Math.floor(remaining / 60);
  const ss = String(remaining % 60).padStart(2, '0');
  const provider = /microsoft/i.test(login.verificationUri) ? 'Microsoft' : 'GitHub';

  const copy = async () => {
    if (await copyText(login.userCode)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };

  const copyAndOpen = async () => {
    await copy();
    openExternal(login.verificationUri);
  };

  return (
    <Dialog
      open
      dismissible={false}
      onClose={() => tunnelActions.cancelSignIn()}
      icon={<Github size={20} />}
      title={`Sign in with ${provider} to create public links`}
      description={
        <>
          Neemo's dev tunnel needs your {provider} account once. Open{' '}
          <span className="mono">{login.verificationUri.replace(/^https?:\/\//, '')}</span> and enter this code:
        </>
      }
      footer={
        <>
          <span className="subtle" style={{ fontSize: 'var(--text-xs)', marginRight: 'auto' }}>
            {remaining > 0 ? `Code expires in ${mm}:${ss}` : 'Code expired — cancel and try again'}
          </span>
          <Button onClick={() => tunnelActions.cancelSignIn()}>Cancel</Button>
          <Button variant="primary" icon={<ExternalLink size={14} />} onClick={copyAndOpen}>
            Copy code &amp; open {provider}
          </Button>
        </>
      }
    >
      <div className="tunnel-code">
        <span className="tunnel-code__value selectable" data-testid="tunnel-device-code">
          {login.userCode}
        </span>
        <Button size="sm" icon={copied ? <Check size={14} /> : <Copy size={14} />} onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <div className="tunnel-code__wait subtle">
        <LoaderCircle size={14} className="spin" /> Waiting for you to approve the sign-in in the browser…
      </div>
    </Dialog>
  );
};
