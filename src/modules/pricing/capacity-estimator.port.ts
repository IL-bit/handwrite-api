export interface CapacityEstimate {
  status: 'FEASIBLE' | 'REQUIRES_REVIEW' | 'INFEASIBLE' | 'UNAVAILABLE';
  requestedDeadline: string | null;
  earliestFeasibleCompletion: string | null;
  calculatedAt: string;
  sourceVersion: string;
  estimatedDurationSeconds: number | null;
  inputSnapshot: Record<string, unknown>;
}

export interface CapacityEstimatorPort {
  estimate(orderId: string, calculatedAt: Date): Promise<CapacityEstimate>;
}

export const CAPACITY_ESTIMATOR = Symbol('CAPACITY_ESTIMATOR');

export class UnavailableCapacityEstimator implements CapacityEstimatorPort {
  estimate(_orderId: string, calculatedAt: Date): Promise<CapacityEstimate> {
    return Promise.resolve({
      status: 'UNAVAILABLE',
      requestedDeadline: null,
      earliestFeasibleCompletion: null,
      calculatedAt: calculatedAt.toISOString(),
      sourceVersion: 'unavailable-v1',
      estimatedDurationSeconds: null,
      inputSnapshot: { reason: 'estimator-not-configured' },
    });
  }
}
