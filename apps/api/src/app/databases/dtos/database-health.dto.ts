import { IsIn, IsString, Matches } from 'class-validator';
import { ConnectionIdParamDto } from './databases.dto';

/** A session id as engines give them: a PostgreSQL pid or a MySQL thread id. */
const SESSION_ID = /^[0-9]{1,20}$/;

/** :id and :target for ending a query. */
export class EndQueryParamDto extends ConnectionIdParamDto {
  @IsString()
  @Matches(SESSION_ID, { message: 'target is a session id (digits)' })
  target!: string;
}

/** POST .../activity/:target/end */
export class EndQueryDto {
  @IsIn(['cancel', 'terminate'])
  mode!: 'cancel' | 'terminate';
}
