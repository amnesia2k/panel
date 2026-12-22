import { Inject, Injectable } from '@nestjs/common';
import type {
  Job,
  RecipeGetResult,
  RecipePlanResult,
  RecipeSummary,
} from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import type { RecipeInputs } from '../domain/recipe-inputs';

/**
 * Setup recipes. The helper owns the catalog, plans against the live
 * machine and runs the job; the API only passes the caller's ticket along,
 * so every role and re-auth check happens in the helper.
 */
@Injectable()
export class RecipesService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  async list(ticket: string): Promise<RecipeSummary[]> {
    const result = await this.call(() =>
      this.helper.call('recipe.list', {}, ticket),
    );
    return result.recipes;
  }

  /** The form, plus the inputs it was last applied with (if ever). */
  get(ticket: string, id: string): Promise<RecipeGetResult> {
    return this.call(() => this.helper.call('recipe.get', { id }, ticket));
  }

  /**
   * Rejected inputs come back in `inputErrors` with a 200, not as an
   * error: the form shows them next to their fields.
   */
  plan(
    ticket: string,
    id: string,
    inputs: RecipeInputs,
  ): Promise<RecipePlanResult> {
    return this.call(() =>
      this.helper.call('recipe.plan', { id, inputs }, ticket),
    );
  }

  /** Starts the job and returns at once; the job page follows it. */
  async apply(
    ticket: string,
    id: string,
    inputs: RecipeInputs,
    planHash: string,
  ): Promise<Job> {
    const result = await this.call(() =>
      this.helper.call('recipe.apply', { id, inputs, planHash }, ticket),
    );
    return result.job;
  }

  private async call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
