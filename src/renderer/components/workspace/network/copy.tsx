import React from 'react';
import { Braces, ClipboardCopy, FileCode, Link2, SquareTerminal, Tag, Terminal } from 'lucide-react';
import { NetworkEntryDetails, NetworkRequestEntry } from '../../../../shared/types';
import {
  formatHeaderBlock,
  generateCurlBash,
  generateCurlCmd,
  generateFetchSnippet,
  generatePowerShell
} from '../../../../shared/curl-generator';
import { copyText } from '../../../lib/format';
import { MenuItem } from '../../ui';

export type CopyKind =
  | 'name'
  | 'url'
  | 'curl-bash'
  | 'curl-cmd'
  | 'powershell'
  | 'fetch'
  | 'fetch-node'
  | 'response'
  | 'request-body'
  | 'request-headers'
  | 'response-headers';

const LABELS: Record<CopyKind, string> = {
  name: 'name',
  url: 'URL',
  'curl-bash': 'cURL',
  'curl-cmd': 'cURL (cmd)',
  powershell: 'PowerShell command',
  fetch: 'fetch()',
  'fetch-node': 'fetch() for Node.js',
  response: 'Response body',
  'request-body': 'Request body',
  'request-headers': 'Request headers',
  'response-headers': 'Response headers'
};

export async function loadDetails(projectId: string, id: string): Promise<NetworkEntryDetails> {
  try {
    return await window.projectHubAPI.getNetworkDetails(projectId, id);
  } catch {
    return { id };
  }
}

/** Decode a base64 request body for text-based generators when possible. */
function bodyText(details: NetworkEntryDetails): string | undefined {
  if (details.requestBody === undefined) return undefined;
  if (!details.requestBodyBase64) return details.requestBody;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(details.requestBody), c => c.charCodeAt(0)));
  } catch {
    return details.requestBody;
  }
}

export async function buildCopyText(entry: NetworkRequestEntry, kind: CopyKind, details?: NetworkEntryDetails): Promise<string | null> {
  const needsDetails = kind !== 'name' && kind !== 'url' && kind !== 'request-headers' && kind !== 'response-headers';
  const d = needsDetails ? details ?? (await loadDetails(entry.projectId, entry.id)) : details ?? { id: entry.id };
  const withBody: NetworkRequestEntry = { ...entry, requestBody: bodyText(d) };
  switch (kind) {
    case 'name':
      return entry.name || entry.url;
    case 'url':
      return entry.url;
    case 'curl-bash':
      return generateCurlBash(withBody);
    case 'curl-cmd':
      return generateCurlCmd(withBody);
    case 'powershell':
      return generatePowerShell(withBody);
    case 'fetch':
      return generateFetchSnippet(withBody, 'browser');
    case 'fetch-node':
      return generateFetchSnippet(withBody, 'node');
    case 'request-body':
      return bodyText(d) ?? null;
    case 'response':
      if (d.responseBody === undefined) return null;
      if (d.responseBase64) return d.responseBody;
      return d.responseBody;
    case 'request-headers':
      return formatHeaderBlock(entry.headers);
    case 'response-headers':
      return formatHeaderBlock(entry.responseHeaders);
  }
}

export async function copyRequest(
  entry: NetworkRequestEntry,
  kind: CopyKind,
  notify: (text: string, type?: 'success' | 'error' | 'info') => void,
  details?: NetworkEntryDetails
): Promise<void> {
  const text = await buildCopyText(entry, kind, details);
  if (text === null) {
    notify(`${LABELS[kind]} is not available for this request`, 'info');
    return;
  }
  if (await copyText(text)) notify(`Copied ${LABELS[kind]}`, 'success');
  else notify('Could not access the clipboard', 'error');
}

export function copyMenuItems(
  entry: NetworkRequestEntry,
  notify: (text: string, type?: 'success' | 'error' | 'info') => void,
  details?: NetworkEntryDetails
): MenuItem[] {
  const run = (kind: CopyKind) => () => copyRequest(entry, kind, notify, details);
  const hasBody = !!entry.hasRequestBody;
  return [
    { type: 'label', label: 'Copy as' },
    {
      key: 'curl-bash',
      label: 'cURL',
      description: 'Paste into Bruno, Postman, Insomnia or Git Bash',
      icon: <Terminal size={15} />,
      onSelect: run('curl-bash')
    },
    { key: 'curl-cmd', label: 'cURL (Windows cmd)', icon: <SquareTerminal size={15} />, onSelect: run('curl-cmd') },
    { key: 'powershell', label: 'PowerShell (Invoke-WebRequest)', icon: <SquareTerminal size={15} />, onSelect: run('powershell') },
    { key: 'fetch', label: 'fetch()', icon: <FileCode size={15} />, onSelect: run('fetch') },
    { key: 'fetch-node', label: 'fetch() for Node.js', icon: <FileCode size={15} />, onSelect: run('fetch-node') },
    { type: 'separator' },
    { key: 'name', label: 'Copy name', icon: <Tag size={15} />, onSelect: run('name') },
    { key: 'url', label: 'Copy URL', icon: <Link2 size={15} />, onSelect: run('url') },
    { key: 'resp', label: 'Copy response body', icon: <Braces size={15} />, disabled: entry.type === 'socket', onSelect: run('response') },
    { key: 'req-body', label: 'Copy request body', icon: <Braces size={15} />, disabled: !hasBody, onSelect: run('request-body') },
    { key: 'req-h', label: 'Copy request headers', icon: <ClipboardCopy size={15} />, onSelect: run('request-headers') },
    { key: 'res-h', label: 'Copy response headers', icon: <ClipboardCopy size={15} />, disabled: !entry.responseHeaders, onSelect: run('response-headers') }
  ];
}
