import { IsIn, IsString, Matches } from 'class-validator';
import { ConnectionIdParamDto } from './databases.dto';

/**
 * A session or query id as engines give them: a PostgreSQL pid, a MySQL
 * thread id (each adapter checks it is a number), a ClickHouse query_id.
 */
const SESSION_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

/** :id and :target for ending a query. */
export class EndQueryParamDto extends ConnectionIdParamDto {
  @IsString()
  @Matches(SESSION_ID, { message: 'target is a session or query id' })
  target!: string;
}

/** POST .../activity/:target/end */
export class EndQueryDto {
  @IsIn(['cancel', 'terminate'])
  mode!: 'cancel' | 'terminate';
}
