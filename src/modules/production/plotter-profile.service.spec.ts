/* eslint-disable @typescript-eslint/require-await -- async mocks mirror Prisma */
import { jest } from '@jest/globals';
import { createNegativeYPlotterProfile } from '../../../test/fixtures/plotter-profile.js';
import {
  COMPLETE_HARDWARE_CHECKLIST,
  PlotterProfileService,
} from './plotter-profile.service.js';
import { plotterProfileChecksum } from './plotter-profile.validation.js';

type AnyMock = jest.Mock<(...args: any[]) => any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const admin = { id: 'admin-id', role: 'ADMIN', isBlocked: false } as never;

function harness(configuration = createNegativeYPlotterProfile()) {
  const audit: AnyMock = jest.fn(async () => ({}));
  const update: AnyMock = jest.fn(async () => ({ id: 'profile-id' }));
  const transaction = {
    plotterProfile: {
      findUnique: jest.fn(async () => ({
        id: 'profile-id',
        plotterCode: 'HW_PLOTTER_1',
        version: 1,
        status: 'DRAFT',
        configuration,
        configurationChecksum: plotterProfileChecksum(configuration),
      })),
      findFirst: jest.fn(async () => null),
      create: jest.fn(async () => ({
        id: 'profile-id',
        plotterCode: 'HW_PLOTTER_1',
        version: 1,
      })),
      update,
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    adminAuditEvent: { create: audit },
  };
  const prisma = {
    plotterProfile: { findUnique: jest.fn(async () => null) },
    $transaction: jest.fn(async (callback: (tx: unknown) => unknown) =>
      callback(transaction),
    ),
  };
  return {
    service: new PlotterProfileService(prisma as never),
    audit,
    update,
  };
}

describe('PlotterProfileService', () => {
  it('audits draft creation, verification and retirement', async () => {
    const h = harness();
    await h.service.createDraft(admin, {
      plotterCode: 'HW_PLOTTER_1',
      firmwareName: 'Grbl',
      firmwareVersion: '1.1h',
      configuration: createNegativeYPlotterProfile(),
    });
    await h.service.verify(admin, 'profile-id', COMPLETE_HARDWARE_CHECKLIST);
    await h.service.retire(admin, 'profile-id');
    expect(
      h.audit.mock.calls.map(
        (call) => (call[0] as { data: { action: string } }).data.action,
      ),
    ).toEqual([
      'CREATE_PLOTTER_PROFILE',
      'VERIFY_PLOTTER_PROFILE',
      'RETIRE_PLOTTER_PROFILE',
    ]);
  });

  it('refuses to verify a template with a future calibration date', async () => {
    const placeholder = createNegativeYPlotterProfile();
    placeholder.calibration.measuredAt = '2099-01-01T00:00:00.000Z';
    const h = harness(placeholder);
    await expect(
      h.service.verify(admin, 'profile-id', COMPLETE_HARDWARE_CHECKLIST),
    ).rejects.toThrow('calibration.measuredAt');
    expect(h.update).not.toHaveBeenCalled();
  });

  it('refuses to verify unmeasured media placements', async () => {
    const placeholder = createNegativeYPlotterProfile();
    placeholder.supportedMediaPlacements[0]!.isVerified = false;
    const h = harness(placeholder);
    await expect(
      h.service.verify(admin, 'profile-id', COMPLETE_HARDWARE_CHECKLIST),
    ).rejects.toThrow('supportedMediaPlacements[0].isVerified');
  });

  it('requires every checklist item', async () => {
    const h = harness();
    await expect(
      h.service.verify(admin, 'profile-id', {
        ...COMPLETE_HARDWARE_CHECKLIST,
        abortProcedureTested: false,
      }),
    ).rejects.toThrow('Hardware acceptance checklist is required');
  });
});
