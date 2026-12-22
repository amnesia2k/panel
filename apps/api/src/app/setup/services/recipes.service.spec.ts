import { HttpException, HttpStatus } from '@nestjs/common';
import type { Job } from '@panel/protocol';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { FakeHelper } from '../../auth/services/test-fakes';
import { JobsService } from './jobs.service';
import { RecipesService } from './recipes.service';

const JOB: Job = {
  id: '20261222-140501-a1b2c3',
  recipeId: 'timezone',
  title: 'Time zone',
  user: 'alice',
  inputs: { timezone: 'UTC' },
  state: 'running',
  steps: [],
  startedAt: '2026-12-22T14:05:01Z',
};

async function rejection(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected a rejection');
}

function codeOf(error: HttpException): unknown {
  return (error.getResponse() as { code: ErrorCodes }).code;
}

describe('RecipesService', () => {
  it('passes the caller ticket to every helper call', async () => {
    const helper = new FakeHelper()
      .on('recipe.list', () => ({ recipes: [] }))
      .on('recipe.apply', () => ({ job: JOB }));
    const service = new RecipesService(helper);

    await service.list('viewer-ticket');
    const job = await service.apply(
      'admin-ticket',
      'timezone',
      {},
      'f'.repeat(64),
    );

    expect(job).toBe(JOB);
    expect(helper.calls.map((c) => [c.method, c.ticket])).toEqual([
      ['recipe.list', 'viewer-ticket'],
      ['recipe.apply', 'admin-ticket'],
    ]);
  });

  it('asks for the password when the helper wants a fresh one', async () => {
    const helper = new FakeHelper().fail('recipe.apply', 'reauth_required');
    const error = await rejection(
      new RecipesService(helper).apply('t', 'timezone', {}, 'f'.repeat(64)),
    );
    expect(error.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(codeOf(error)).toBe(ErrorCodes.REAUTH_REQUIRED);
  });

  it('reports a changed server as a conflict with the helper message', async () => {
    const message =
      'The server changed since this plan was made. Review the new plan before applying it.';
    const helper = new FakeHelper().fail('recipe.apply', 'conflict', message);
    const error = await rejection(
      new RecipesService(helper).apply('t', 'timezone', {}, 'f'.repeat(64)),
    );
    expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(codeOf(error)).toBe(ErrorCodes.RESOURCE_CONFLICT);
    expect(error.message).toBe(message);
  });

  it('maps an unknown recipe to 404', async () => {
    const helper = new FakeHelper().fail(
      'recipe.get',
      'not_found',
      'There is no recipe with that id.',
    );
    const error = await rejection(new RecipesService(helper).get('t', 'nope'));
    expect(error.getStatus()).toBe(HttpStatus.NOT_FOUND);
    expect(codeOf(error)).toBe(ErrorCodes.RESOURCE_NOT_FOUND);
  });
});

describe('JobsService', () => {
  it('asks the helper only for lines after the given one', async () => {
    const helper = new FakeHelper().on('job.get', (p) => ({
      job: JOB,
      lines: [{ seq: p.after + 1, text: 'Setting up tzdata' }],
      next: p.after + 1,
    }));
    const result = await new JobsService(helper).get('t', JOB.id, 4);
    expect(helper.calls[0]?.params).toEqual({ id: JOB.id, after: 4 });
    expect(result.next).toBe(5);
  });

  it('starts an undo with the caller ticket and returns the new job', async () => {
    const undo: Job = { ...JOB, id: '20261222-150000-d4e5f6', undoOf: JOB.id };
    const helper = new FakeHelper().on('job.undo', () => ({ job: undo }));
    const job = await new JobsService(helper).undo('t', JOB.id);
    expect(helper.calls[0]).toEqual({
      method: 'job.undo',
      params: { id: JOB.id },
      ticket: 't',
    });
    expect(job.undoOf).toBe(JOB.id);
  });

  it('reports an undo the helper refuses as a conflict', async () => {
    const message =
      'A later job changed this recipe again; undo that one first.';
    const helper = new FakeHelper().fail('job.undo', 'conflict', message);
    const error = await rejection(new JobsService(helper).undo('t', JOB.id));
    expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(error.message).toBe(message);
  });

  it('shows "helper offline" when the helper is down', async () => {
    const helper = new FakeHelper().fail('job.list', 'unreachable');
    const error = await rejection(new JobsService(helper).list('t'));
    expect(error.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
  });
});
