import { Readable } from 'node:stream';
import { jest } from '@jest/globals';
import { UserRole } from '../../generated/prisma/enums.js';
import { createNegativeYPlotterProfile } from '../../../test/fixtures/plotter-profile.js';
import {
  COMPLETE_HARDWARE_CHECKLIST,
  HARDWARE_VERIFICATION_ITEMS,
} from '../production/plotter-profile.service.js';
import {
  parsePlotterProfileConfiguration,
  plotterProfileChecksum,
} from '../production/plotter-profile.validation.js';
import type { PlotterProfileConfiguration } from '../production/production.types.js';
import { sha256 } from '../compiler/compiler-configuration.js';
import { BotService, type BotResponse } from './bot.service.js';

const ADMIN_TG = 900_000_001;
const JOB_ID = 'job-1';
let sequence = 50_000;

function asyncFn<A extends unknown[], R>(fn: (...args: A) => R) {
  return jest.fn((...args: A) => Promise.resolve().then(() => fn(...args)));
}

function callback(data: string) {
  sequence += 1;
  return {
    update_id: sequence,
    callback_query: {
      id: `cb-${sequence}`,
      from: { id: ADMIN_TG, is_bot: false, first_name: 'A' },
      chat_instance: 'x',
      data,
      message: { message_id: 10, chat: { id: ADMIN_TG, type: 'private' } },
    },
  };
}

function documentMessage(caption: string, size = 2_000) {
  sequence += 1;
  return {
    update_id: sequence,
    message: {
      message_id: sequence,
      from: { id: ADMIN_TG, is_bot: false, first_name: 'A' },
      chat: { id: ADMIN_TG, type: 'private' },
      caption,
      document: {
        file_id: `file-${sequence}`,
        file_name: 'profile.json',
        mime_type: 'application/json',
        file_size: size,
      },
    },
  };
}

interface ProfileRow {
  id: string;
  plotterCode: string;
  version: number;
  status: 'DRAFT' | 'VERIFIED' | 'RETIRED';
  firmwareName: string;
  firmwareVersion: string;
  configuration: PlotterProfileConfiguration;
  configurationChecksum: string;
}

function harness() {
  const profiles: ProfileRow[] = [];
  const ncBody = Buffer.from('G21\nG90\nG1 Z5 F120\n');
  const artifacts: Array<Record<string, unknown>> = [];
  let uploadBody = '';
  const prisma = {
    processedTelegramUpdate: {
      create: asyncFn(() => ({})),
      updateMany: asyncFn(() => ({ count: 1 })),
    },
    botSession: {
      findFirst: asyncFn(() => null),
      findUnique: asyncFn(() => null),
      upsert: asyncFn(() => ({})),
      updateMany: asyncFn(() => ({ count: 1 })),
    },
    productionJob: {
      findUnique: asyncFn(() => ({
        id: JOB_ID,
        orderId: 'order-1',
        status: artifacts.length === 0 ? 'QUEUED' : 'READY_TO_PRINT',
        serviceClass: 'STANDARD',
        mediaAvailable: true,
        failureCode: null,
        failureReason: null,
        plotterProfileId: artifacts.length === 0 ? null : 'profile-1',
        plotterProfileVersion: artifacts.length === 0 ? null : 1,
        order: {
          publicId: 'HW-1001',
          mediaType: null,
          selectedMediaType: { code: 'A4' },
        },
        artifacts,
        runs: [],
        _count: { runs: 0 },
      })),
    },
    compilation: {
      findFirst: asyncFn(() => ({ id: 'compilation-1', status: 'COMPLETED' })),
    },
    plotterProfile: {
      findMany: asyncFn((args: { where: { status: string } }) =>
        profiles.filter((profile) => profile.status === args.where.status),
      ),
    },
    tool: {
      findMany: asyncFn(() => [{ id: 'tool-blue', code: 'BLUE' }]),
    },
  };
  const plotterProfiles = {
    list: asyncFn(() => profiles),
    get: asyncFn((_admin: unknown, id: string) => {
      const profile = profiles.find((candidate) => candidate.id === id)!;
      return {
        profile,
        configuration: parsePlotterProfileConfiguration(profile.configuration),
      };
    }),
    createDraft: asyncFn(
      (
        _admin: unknown,
        input: {
          plotterCode: string;
          firmwareName: string;
          firmwareVersion: string;
          configuration: PlotterProfileConfiguration;
        },
      ) => {
        const configuration = parsePlotterProfileConfiguration(
          input.configuration,
        );
        const row: ProfileRow = {
          id: `profile-${profiles.length + 1}`,
          plotterCode: input.plotterCode,
          version: profiles.length + 1,
          status: 'DRAFT',
          firmwareName: input.firmwareName,
          firmwareVersion: input.firmwareVersion,
          configuration,
          configurationChecksum: plotterProfileChecksum(configuration),
        };
        profiles.push(row);
        return row;
      },
    ),
    verify: asyncFn((_admin: unknown, id: string) => {
      const profile = profiles.find((candidate) => candidate.id === id)!;
      profile.status = 'VERIFIED';
      return profile;
    }),
    retire: asyncFn(() => undefined),
  };
  const telegramFiles = {
    download: asyncFn(() => Readable.from([Buffer.from(uploadBody)])),
  };
  const productionCompiler = {
    getArtifact: asyncFn(() => ({
      body: ncBody,
      mediaType: 'application/x-gcode',
      sha256: sha256(ncBody),
      filename: 'HW-1001-p001-01-blue.nc',
    })),
  };
  const users = {
    upsertTelegramUser: asyncFn(() => ({
      id: 'admin-user',
      telegramId: BigInt(ADMIN_TG),
      role: UserRole.ADMIN,
      isBlocked: false,
    })),
  };
  const adminGuard = { canActivate: asyncFn(() => true) };
  const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };
  const positional: unknown[] = [prisma, users, adminGuard, logger];
  while (positional.length < 33) positional.push(undefined);
  positional[6] = telegramFiles;
  positional[15] = productionCompiler;
  positional[32] = plotterProfiles;
  const service = new (
    BotService as unknown as new (...args: unknown[]) => BotService
  )(...positional);
  return {
    plotterProfiles,
    productionCompiler,
    artifacts,
    ncBody,
    setUpload: (body: unknown) => {
      uploadBody = typeof body === 'string' ? body : JSON.stringify(body);
    },
    run: async (update: unknown) =>
      (await service.process(update)) as BotResponse,
  };
}

function example() {
  const configuration = createNegativeYPlotterProfile();
  return {
    plotterCode: 'HW_PLOTTER_1',
    firmwareName: 'Grbl',
    firmwareVersion: '1.1h',
    configuration,
  };
}

describe('plotter profile management and NC screen in the bot', () => {
  it('explains on the job screen that a verified profile is missing', async () => {
    const h = harness();
    const screen = await h.run(callback(`p:v:${JOB_ID}`));
    expect(screen.text).toContain(
      'Нет проверенного профиля плоттера — NC создать нельзя',
    );
    const keyboard = JSON.stringify(screen.keyboard);
    expect(keyboard).toContain('admin:plotter');
    expect(keyboard).not.toContain('p:n:');
  });

  it('uploads a JSON draft, verifies it by checklist and unlocks the NC button', async () => {
    const h = harness();
    h.setUpload(example());
    const uploaded = await h.run(documentMessage('/plotter_profile'));
    expect(uploaded.text).toContain('Черновик профиля сохранён');
    expect(uploaded.text).toContain('Оси: X+ / Y−');
    expect(JSON.stringify(uploaded.keyboard)).toContain('pp:k:profile-1');

    const checklist = await h.run(callback('pp:k:profile-1'));
    for (const label of Object.values(HARDWARE_VERIFICATION_ITEMS)) {
      expect(checklist.text).toContain(label);
    }
    expect(JSON.stringify(checklist.keyboard)).toContain('pp:kc:profile-1');

    const verified = await h.run(callback('pp:kc:profile-1'));
    expect(verified.text).toContain('Профиль верифицирован');
    expect(h.plotterProfiles.verify).toHaveBeenCalledWith(
      expect.anything(),
      'profile-1',
      COMPLETE_HARDWARE_CHECKLIST,
    );

    const job = await h.run(callback(`p:v:${JOB_ID}`));
    expect(JSON.stringify(job.keyboard)).toContain(`p:n:${JOB_ID}:profile-1`);
    expect(job.text).toContain('Оси: X+ / Y−, ноль — верхний левый угол листа');
  });

  it('says when the verified profile does not support the order media', async () => {
    const h = harness();
    const unsupported = example();
    unsupported.configuration.supportedMediaPlacements[0]!.mediaTypeCode = 'A5';
    h.setUpload(unsupported);
    await h.run(documentMessage('/plotter_profile'));
    await h.run(callback('pp:kc:profile-1'));

    const job = await h.run(callback(`p:v:${JOB_ID}`));
    expect(job.text).toContain('не поддерживает носитель');
    expect(job.text).toContain('A4');
    expect(JSON.stringify(job.keyboard)).not.toContain('p:n:');
  });

  it('reports the invalid field of an uploaded profile', async () => {
    const h = harness();
    const invalid = example() as unknown as {
      configuration: { axisDirections: { y: number } };
    };
    invalid.configuration.axisDirections.y = 0;
    h.setUpload(invalid);
    const response = await h.run(documentMessage('/plotter_profile'));
    expect(response.text).toContain('Профиль не принят');
    expect(response.text).toContain('configuration.axisDirections.y');
    expect(h.plotterProfiles.createDraft).toHaveBeenCalledTimes(1);
  });

  it('rejects a file that is not JSON without creating a draft', async () => {
    const h = harness();
    h.setUpload('not json');
    const response = await h.run(documentMessage('/plotter_profile'));
    expect(response.text).toContain('Это не JSON');
    expect(h.plotterProfiles.createDraft).not.toHaveBeenCalled();
  });

  it('offers download buttons and sends the NC with its checksum', async () => {
    const h = harness();
    h.artifacts.push(
      {
        id: 'artifact-nc',
        kind: 'NC',
        pageNumber: 1,
        toolId: 'tool-blue',
        storageKey: 'x/page-001/01-blue.nc',
      },
      {
        id: 'artifact-manifest',
        kind: 'MANIFEST',
        pageNumber: null,
        toolId: null,
        storageKey: 'x/manifest.json',
      },
    );
    const job = await h.run(callback(`p:v:${JOB_ID}`));
    const keyboard = JSON.stringify(job.keyboard);
    expect(keyboard).toContain('⬇️ Страница 1 · blue.nc');
    expect(keyboard).toContain('p:d:artifact-nc');
    expect(keyboard).toContain('⬇️ manifest.json');
    expect(keyboard).toContain('p:d:artifact-manifest');

    const download = await h.run(callback('p:d:artifact-nc'));
    expect(download.document?.filename).toBe('HW-1001-p001-01-blue.nc');
    expect(download.document?.body).toEqual(h.ncBody);
    expect(download.text).toContain(`SHA-256: ${sha256(h.ncBody)}`);
  });
});
