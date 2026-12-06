import { describe, expect, it } from 'vitest';
import { computeProjectUsage, parseProcessLines, processTree } from '../src/main/services/resource-usage';

describe('resource usage', () => {
  // pid,ppid,cpu(100ns),workingSet,private,read,write
  const t0 = parseProcessLines('10,1,0,1000,500,0,0\n11,10,0,2000,800,100,50\n12,11,0,3000,900,0,0\n20,1,0,9999,1,0,0\n');
  const t1 = parseProcessLines('10,1,0,1000,500,0,0\n11,10,20000000,2500,800,2100,1050\n12,11,0,3000,900,0,0\n13,12,5000000,400,10,999,0\n20,1,0,9999,1,0,0\n');

  it('sums a project over its whole process tree', () => {
    const [usage] = Object.values(computeProjectUsage(null, t0, 2000, 4, { a: 10 }));
    expect(usage.processCount).toBe(3);
    expect(usage.memoryBytes).toBe(6000);
    expect(usage.privateBytes).toBe(2200);
    expect(usage.cpuPercent).toBe(0); // no baseline yet
  });

  it('computes CPU share and I/O rates from deltas, ignoring brand-new processes', () => {
    const prev = new Map(t0.map(p => [p.pid, p]));
    const { a } = computeProjectUsage(prev, t1, 2000, 4, { a: 10 });
    // 2 s of CPU (20,000,000 × 100 ns) over 2 s wall on 4 cores = 25 %
    expect(a.cpuPercent).toBeCloseTo(25);
    expect(a.readBps).toBe(1000);
    expect(a.writeBps).toBe(500);
    expect(a.processCount).toBe(4); // 13 is new: counted, but no rate yet
    expect(a.readTotal).toBe(2100 + 999);
  });

  it('skips projects whose root process is gone and survives parent cycles', () => {
    expect(computeProjectUsage(null, t0, 2000, 4, { gone: 99 })).toEqual({});
    expect(processTree(1, new Map([[1, [2]], [2, [1]]])).sort()).toEqual([1, 2]);
  });
});
