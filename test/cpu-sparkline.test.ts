import { describe, expect, it } from 'vitest';
import { sparkPath } from '../src/renderer/components/projects/CpuSparkline';

describe('sparkPath', () => {
  it('needs two points', () => {
    expect(sparkPath([5])).toEqual({ line: '', area: '' });
  });
  it('right-aligns recent points and floors the scale at 10%', () => {
    const { line, area } = sparkPath([0, 2], 118, 23);
    // 60-point window: step 2, so two points sit at the right edge; 2% of a 11.5% top.
    expect(line).toBe('M116.0,23.0L118.0,19.0');
    expect(area).toBe('M116.0,23.0L118.0,19.0L118,23L116.0,23Z');
  });
  it('scales to the peak when above the floor', () => {
    const { line } = sparkPath([50, 100], 118, 23);
    expect(line.endsWith('L118.0,3.0')).toBe(true);
  });
});
