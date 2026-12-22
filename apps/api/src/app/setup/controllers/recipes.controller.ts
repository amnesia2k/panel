import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  ApplyRecipeDto,
  PlanRecipeDto,
  RecipeIdParamDto,
} from '../dtos/setup.dto';
import { RecipesService } from '../services/recipes.service';

/**
 * The setup catalog. Anyone logged in may see what is set up; planning and
 * applying need an admin, and applying needs a fresh password (the helper
 * answers 1006 otherwise).
 */
@Controller('recipes')
export class RecipesController {
  constructor(private readonly recipes: RecipesService) {}

  @Get()
  @ResponseMessage('Recipes retrieved')
  async list(@CurrentSession('helperTicket') ticket: string) {
    return { recipes: await this.recipes.list(ticket) };
  }

  @Get(':id')
  @ResponseMessage('Recipe retrieved')
  get(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: RecipeIdParamDto,
  ) {
    return this.recipes.get(ticket, params.id);
  }

  /** Read-only: nothing on the server changes. POST because it takes a form. */
  @Post(':id/plan')
  @MinRole('admin')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Plan created')
  plan(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: RecipeIdParamDto,
    @Body() dto: PlanRecipeDto,
  ) {
    return this.recipes.plan(ticket, params.id, dto.inputs);
  }

  @Post(':id/apply')
  @MinRole('admin')
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseMessage('Job started')
  async apply(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: RecipeIdParamDto,
    @Body() dto: ApplyRecipeDto,
  ) {
    return {
      job: await this.recipes.apply(
        ticket,
        params.id,
        dto.inputs,
        dto.planHash,
      ),
    };
  }
}
