import { Type } from 'class-transformer';
import { IsIn, IsInt, IsString, Matches, Max, Min } from 'class-validator';

/** A container's ID or name; never starts with "-" or holds a "/". */
const CONTAINER_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
/** An image ID as Docker lists it. */
const IMAGE_PATTERN = /^(sha256:)?[a-f0-9]{12,64}$/;

export const CONTAINER_ACTIONS = ['start', 'stop', 'restart', 'remove'] as const;
export type ContainerAction = (typeof CONTAINER_ACTIONS)[number];

/** :id in /docker/containers/:id */
export class ContainerIdParamDto {
  @IsString()
  @Matches(CONTAINER_PATTERN, { message: 'id is not a container' })
  id!: string;
}

/** :id in /docker/images/:id */
export class ImageIdParamDto {
  @IsString()
  @Matches(IMAGE_PATTERN, { message: 'id is not an image ID' })
  id!: string;
}

/** GET /docker/containers/:id/logs?lines= */
export class ContainerLogsQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5000)
  lines: number = 300;
}

/** POST /docker/containers/:id/control */
export class ControlContainerDto {
  @IsIn(CONTAINER_ACTIONS)
  action!: ContainerAction;
}
