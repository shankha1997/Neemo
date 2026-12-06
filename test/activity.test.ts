import { describe, expect, it } from 'vitest';
import { forwardEvent, statusEvent } from '../src/renderer/store/activity';
import type { PortForwardEntry, ProjectMetadata } from '../src/shared/types';

const project = (status: ProjectMetadata['status']) => ({ id: 'p1', status, allocatedPort: 3999, configuredPort: 3000 }) as ProjectMetadata;

describe('activity feed events', () => {
  it('turns status changes into events', () => {
    expect(statusEvent('starting', project('running'))?.text).toBe('started on :3999');
    expect(statusEvent('stopped', project('running'))?.kind).toBe('found');
    expect(statusEvent('running', project('error'))?.kind).toBe('crashed');
    expect(statusEvent('stopping', project('stopped'))?.kind).toBe('stopped');
  });

  it('ignores the first status seen, repeats and in-between states', () => {
    expect(statusEvent(undefined, project('running'))).toBeNull();
    expect(statusEvent('running', project('running'))).toBeNull();
    expect(statusEvent('stopped', project('starting'))).toBeNull();
    expect(statusEvent('error', project('stopped'))).toBeNull();
  });

  it('describes forwards', () => {
    const entry = { projectId: 'p1', mode: 'lan', isActive: true } as PortForwardEntry;
    expect(forwardEvent(entry).text).toBe('shared on your network');
    expect(forwardEvent({ ...entry, isActive: false }).kind).toBe('unshared');
  });
});
