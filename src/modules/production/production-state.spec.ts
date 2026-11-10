import {
  canTransitionJob,
  canTransitionOperation,
  canTransitionRun,
} from './production-state.js';

describe('production state machines', () => {
  it('allows only explicit forward transitions', () => {
    expect(canTransitionJob('QUEUED', 'COMPILING')).toBe(true);
    expect(canTransitionJob('FINISHED', 'PRINTING')).toBe(false);
    expect(canTransitionRun('RUNNING', 'COMPLETED')).toBe(true);
    expect(canTransitionRun('FAILED', 'RUNNING')).toBe(false);
    expect(canTransitionOperation('READY', 'RUNNING')).toBe(true);
    expect(canTransitionOperation('COMPLETED', 'RUNNING')).toBe(false);
  });
});
