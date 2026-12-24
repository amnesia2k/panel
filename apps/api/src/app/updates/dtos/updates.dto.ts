import { IsString, Matches } from 'class-validator';
import { VERSION_PATTERN } from '../updates.constants';

/** POST /updates/apply */
export class ApplyUpdateDto {
  @IsString()
  @Matches(VERSION_PATTERN, { message: 'version is not a release version' })
  version!: string;
}
