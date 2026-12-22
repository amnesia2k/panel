import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Min,
  ValidateBy,
  type ValidationOptions,
} from 'class-validator';
import { isRecipeInputs, type RecipeInputs } from '../domain/recipe-inputs';
import {
  JOB_ID_PATTERN,
  PLAN_HASH_PATTERN,
  RECIPE_ID_PATTERN,
} from '../setup.constants';

function IsRecipeInputs(options?: ValidationOptions) {
  return ValidateBy(
    {
      name: 'isRecipeInputs',
      validator: {
        validate: (value: unknown) => isRecipeInputs(value),
        defaultMessage: () =>
          'inputs must map input names to text, a list of options, a whole number or true/false',
      },
    },
    options,
  );
}

/** :id in /recipes/:id/... */
export class RecipeIdParamDto {
  @IsString()
  @Matches(RECIPE_ID_PATTERN, { message: 'id is not a recipe id' })
  id!: string;
}

/** :id in /jobs/:id */
export class JobIdParamDto {
  @IsString()
  @Matches(JOB_ID_PATTERN, { message: 'id is not a job id' })
  id!: string;
}

/** POST /recipes/:id/plan */
export class PlanRecipeDto {
  @IsRecipeInputs()
  inputs!: RecipeInputs;
}

/** POST /recipes/:id/apply */
export class ApplyRecipeDto {
  @IsRecipeInputs()
  inputs!: RecipeInputs;

  @IsString()
  @Matches(PLAN_HASH_PATTERN, { message: 'planHash is not a plan fingerprint' })
  planHash!: string;
}

/** GET /jobs/:id?after=12 */
export class JobOutputQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  after: number = 0;
}
