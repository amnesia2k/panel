import { IsIn } from 'class-validator';
import { DRIVER_PACK_NAMES, type DriverPackName } from '../domain/driver-packs';

/** :name of a driver pack. */
export class DriverPackParamDto {
  @IsIn(DRIVER_PACK_NAMES)
  name!: DriverPackName;
}
